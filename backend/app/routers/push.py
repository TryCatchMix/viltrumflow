from datetime import date, datetime, timedelta, timezone
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from ..database import get_db
from ..deps import get_current_user
from ..models import Habit, HabitCheck, PushSubscription, Status, Task, User
from ..security import decode_payload, spend_token, user_from_token
from ..services import access, notify
from ..services import google_calendar as gcal
from ..services.reminders import user_tz
from .habits import _set_count
from .tasks import set_status

router = APIRouter()

SNOOZE = timedelta(hours=1)
UNDO_VALID = timedelta(minutes=30)


class Keys(BaseModel):
    p256dh: str = Field(min_length=10, max_length=200)
    auth: str = Field(min_length=8, max_length=100)


class SubscriptionIn(BaseModel):
    endpoint: str = Field(min_length=10, max_length=1000, pattern=r"^https://")
    keys: Keys


class EndpointIn(BaseModel):
    endpoint: str = Field(max_length=1000)


@router.get("/key")
def public_key(_: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """Clave pública VAPID con la que el navegador crea la suscripción."""
    return {"public_key": notify.vapid_keys(db)[1]}


@router.post("/subscribe", status_code=204)
def subscribe(data: SubscriptionIn, request: Request, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """Registra este navegador. Si la suscripción era de otra cuenta (mismo navegador), pasa a esta."""
    s = db.query(PushSubscription).filter(PushSubscription.endpoint == data.endpoint).first()
    if not s:
        s = PushSubscription(endpoint=data.endpoint)
        db.add(s)
    s.user_id, s.p256dh, s.auth = user.id, data.keys.p256dh, data.keys.auth
    s.user_agent = (request.headers.get("user-agent") or "")[:300]
    db.commit()


@router.post("/unsubscribe", status_code=204)
def unsubscribe(data: EndpointIn, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    db.query(PushSubscription).filter(PushSubscription.endpoint == data.endpoint, PushSubscription.user_id == user.id).delete()
    db.commit()


@router.get("/devices")
def devices(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return {"count": db.query(PushSubscription).filter(PushSubscription.user_id == user.id).count()}


@router.post("/test")
def test(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    sent = notify.send(db, user.id, notify.payload("ViltrumFlow", "Las notificaciones funcionan también con la app cerrada.", "/settings", "vf-test"))
    return {"delivered": sent}


class ActionIn(BaseModel):
    token: str = Field(max_length=2000)
    action: Literal["done", "step", "snooze", "undo"]


class ActionOut(BaseModel):
    title: str
    body: str
    undo: Optional[str] = None  # permiso para deshacerlo desde la propia confirmación


@router.post("/action", response_model=ActionOut)
def notice_action(data: ActionIn, db: Session = Depends(get_db)):
    """
    Botones de una notificación. Los pulsa el service worker, que no tiene la sesión: el permiso va en el propio
    aviso y solo sirve para esa tarea o rutina, para las acciones ofrecidas y una vez.
    """
    try:
        user = user_from_token(db, data.token, "notice")
        p = decode_payload(data.token, "notice")
    except HTTPException:
        raise HTTPException(401, "Este aviso ha caducado. Abre ViltrumFlow para marcarlo")
    if data.action not in p["a"]:
        raise HTTPException(400, "Acción no válida")
    item = db.get(Habit if p["k"] == "habit" else Task, p["r"])
    if not item or (p["k"] == "habit" and item.user_id != user.id) or (
            p["k"] == "task" and (item.deleted_at is not None or not access.can_view(db, user, item))):
        raise HTTPException(404, "Ya no existe")
    title = item.title
    if not spend_token(db, p):
        raise HTTPException(409, "Ya habías respondido a este aviso")

    if data.action == "snooze":
        until = datetime.now(timezone.utc) + SNOOZE
        item.snoozed_until = until
        db.commit()
        return ActionOut(title=title, body=f"Te lo recuerdo a las {until.astimezone(user_tz(user)):%H:%M}.",
                         undo=notify.notice_token(user, p["k"], item.id, ["undo"], UNDO_VALID, u="snooze"))
    if data.action == "undo":
        _undo(db, user, p, item)
        return ActionOut(title=title, body="Deshecho.")
    if p["k"] == "habit":
        day = date.fromisoformat(p["d"])
        check = db.query(HabitCheck).filter(HabitCheck.habit_id == item.id, HabitCheck.day == day).first()
        before, target = check.count if check else 0, item.target_count or 1
        count = before + 1 if data.action == "step" else max(before, target)
        r = _set_count(db, user, item, day, count)
        body = f"{count} de {target} {item.unit}".rstrip() + "." if target > 1 and count < target else "Hecha."
        return ActionOut(title=title, body=body + (f" +{r.xp_gained} XP" if r.xp_gained else ""),
                         undo=notify.notice_token(user, "habit", item.id, ["undo"], UNDO_VALID, d=p["d"], u=before))
    if not access.can_edit(db, user, item):
        raise HTTPException(403, "Solo tienes permiso de lectura en este proyecto")
    if item.status == Status.COMPLETED:
        return ActionOut(title=title, body="Ya estaba hecha.")
    before = item.status.value
    nxt = set_status(db, user, item, Status.COMPLETED)
    return ActionOut(title=title, body="Hecha." + (" Se ha creado la siguiente repetición." if nxt else ""),
                     undo=notify.notice_token(user, "task", item.id, ["undo"], UNDO_VALID, u=before, n=nxt.id if nxt else None))


def _undo(db: Session, user: User, p: dict, item) -> None:
    if p["u"] == "snooze":
        item.snoozed_until = None
        db.commit()
    elif p["k"] == "habit":
        _set_count(db, user, item, date.fromisoformat(p["d"]), p["u"])
    elif access.can_edit(db, user, item) and item.status == Status.COMPLETED:
        nxt = db.get(Task, p["n"]) if p.get("n") else None
        if nxt and nxt.status == Status.TODO and nxt.deleted_at is None:  # la repetición recién creada sobra
            owner, event = nxt.owner, nxt.google_event_id
            db.delete(nxt)
            item.recurred = False
            db.commit()
            if event:
                gcal.auto_delete(db, owner, [event])
        set_status(db, user, item, Status(p["u"]))
