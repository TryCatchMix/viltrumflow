"""Personas cercanas: cumpleaños, ideas de regalo, notas y cada cuánto hablar. Solo las ve su dueño."""
import calendar
from datetime import date, timedelta
from typing import List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field, field_validator, model_validator
from sqlalchemy.orm import Session, selectinload

from ..database import get_db
from ..deps import get_current_user
from ..models import Contact, ContactTalk, GiftIdea, User
from ..services import contacts as svc
from ..services.expenses import local_today

router = APIRouter()

MAX_CONTACTS = 5000
MAX_IMPORT = 2000
MAX_CHILDREN = 200


def _clean(v: Optional[str]) -> Optional[str]:
    return " ".join(v.split()) if v is not None else None


class Birthday(BaseModel):
    day: int = Field(ge=1, le=31)
    month: int = Field(ge=1, le=12)
    year: Optional[int] = Field(None, ge=1880, le=2200)

    @model_validator(mode="after")
    def _exists(self):
        if self.day > calendar.monthrange(self.year or 2000, self.month)[1]:  # sin año, el 29 de febrero vale
            raise ValueError("Esa fecha de cumpleaños no existe")
        return self


class ContactBase(BaseModel):
    phone: Optional[str] = Field(None, max_length=60)
    email: Optional[str] = Field(None, max_length=254)
    birthday: Optional[Birthday] = None
    _strip = field_validator("phone", "email")(_clean)


class ImportItem(ContactBase):
    name: str = Field(min_length=1, max_length=120)

    @field_validator("name")
    @classmethod
    def _name(cls, v):
        v = _clean(v)
        if not v:
            raise ValueError("Escribe un nombre")
        return v


class ContactIn(ImportItem):
    notes: Optional[str] = Field(None, max_length=10_000)
    remind_days: Optional[int] = Field(7, ge=0, le=60)
    every_days: Optional[int] = Field(None, ge=1, le=730)


class ContactPatch(ContactBase):
    name: Optional[str] = Field(None, min_length=1, max_length=120)
    notes: Optional[str] = Field(None, max_length=10_000)
    remind_days: Optional[int] = Field(None, ge=0, le=60)
    every_days: Optional[int] = Field(None, ge=1, le=730)


class ImportIn(BaseModel):
    contacts: List[ImportItem] = Field(min_length=1, max_length=MAX_IMPORT)


class GiftIn(BaseModel):
    text: str = Field(min_length=1, max_length=200)

    @field_validator("text")
    @classmethod
    def _text(cls, v):
        v = _clean(v)
        if not v:
            raise ValueError("Escribe la idea")
        return v


class GiftPatch(BaseModel):
    given: bool


class TalkIn(BaseModel):
    day: Optional[date] = None
    note: str = Field("", max_length=300)
    _strip = field_validator("note")(_clean)


# ---------- Auxiliares ----------
def _own(db: Session, user: User, contact_id: int) -> Contact:
    c = db.query(Contact).filter(Contact.id == contact_id, Contact.user_id == user.id).first()
    if not c:
        raise HTTPException(404, "Esa persona ya no está en tus contactos")
    return c


def _child(db: Session, user: User, model, ref: int):
    row = db.query(model).join(Contact, Contact.id == model.contact_id).filter(model.id == ref, Contact.user_id == user.id).first()
    if not row:
        raise HTTPException(404, "Ya no existe")
    return row


def _set_birthday(c: Contact, b: Optional[dict]) -> None:
    b = b or {}
    c.birth_day, c.birth_month, c.birth_year = b.get("day"), b.get("month"), b.get("year")
    c.early_reminded_for = c.reminded_for = None  # con la fecha corregida, los avisos vuelven a contar


def _summary(c: Contact, today: date) -> dict:
    day = svc.next_birthday(c, today)
    due = svc.talk_due_on(c)
    return {
        "id": c.id, "name": c.name, "phone": c.phone, "email": c.email,
        "birthday": {"day": c.birth_day, "month": c.birth_month, "year": c.birth_year} if day else None,
        "next_birthday": day.isoformat() if day else None, "days_left": (day - today).days if day else None,
        "turns": svc.age_on(c, day) if day else None, "remind_days": c.remind_days,
        "every_days": c.every_days, "last_talk_on": c.last_talk_on.isoformat() if c.last_talk_on else None,
        "talk_due_on": due.isoformat() if due else None, "talk_due": svc.talk_due(c, today),
        "ideas": sum(1 for g in c.gifts if not g.given_on),
    }


def _detail(c: Contact, today: date) -> dict:
    return {
        **_summary(c, today), "notes": c.notes,
        "gifts": [{"id": g.id, "text": g.text, "given_on": g.given_on.isoformat() if g.given_on else None} for g in c.gifts],
        "talks": [{"id": t.id, "day": t.day.isoformat(), "note": t.note} for t in c.talks],
    }


def _reload(db: Session, c: Contact, user: User) -> dict:
    db.commit()
    db.refresh(c)
    return _detail(c, local_today(user))


# ---------- Contactos ----------
@router.get("")
def contacts(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    today = local_today(user)
    rows = db.query(Contact).options(selectinload(Contact.gifts)).filter(Contact.user_id == user.id).all()
    return [_summary(c, today) for c in rows]


@router.post("", status_code=201)
def create(data: ContactIn, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    if db.query(Contact.id).filter(Contact.user_id == user.id).count() >= MAX_CONTACTS:
        raise HTTPException(400, f"Puedes tener {MAX_CONTACTS} contactos como máximo")
    c = Contact(user_id=user.id, name=data.name, phone=data.phone or "", email=data.email or "", notes=(data.notes or "").strip(),
                remind_days=data.remind_days, every_days=data.every_days, every_since=local_today(user) if data.every_days else None)
    _set_birthday(c, data.birthday.model_dump() if data.birthday else None)
    db.add(c)
    return _reload(db, c, user)


@router.get("/birthdays")
def birthdays(start: date = Query(...), end: date = Query(...), user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """Cumpleaños entre dos días (incluidos), para el calendario."""
    if not (0 <= (end - start).days <= 370):
        raise HTTPException(400, "El intervalo de fechas no es válido")
    out = []
    for c in db.query(Contact).filter(Contact.user_id == user.id, Contact.birth_month.isnot(None)):
        day = svc.next_birthday(c, start)
        while day and day <= end:
            out.append({"contact_id": c.id, "name": c.name, "day": day.isoformat(), "turns": svc.age_on(c, day)})
            day = svc.next_birthday(c, day + timedelta(days=1))
    return sorted(out, key=lambda b: (b["day"], b["name"]))


@router.post("/import")
def import_contacts(data: ImportIn, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """
    Añade las personas elegidas de un archivo de contactos (el archivo se lee en el navegador). A quien ya está con
    el mismo nombre solo se le completan los datos que le faltaban.
    """
    existing = {c.name.lower(): c for c in db.query(Contact).filter(Contact.user_id == user.id)}
    created = updated = 0
    for item in data.contacts:
        c = existing.get(item.name.lower())
        if not c:
            if len(existing) >= MAX_CONTACTS:
                raise HTTPException(400, f"Puedes tener {MAX_CONTACTS} contactos como máximo")
            c = Contact(user_id=user.id, name=item.name, phone=item.phone or "", email=item.email or "", notes="", remind_days=7)
            _set_birthday(c, item.birthday.model_dump() if item.birthday else None)
            db.add(c)
            existing[item.name.lower()] = c
            created += 1
            continue
        changed = False
        for field in ("phone", "email"):
            if not getattr(c, field) and getattr(item, field):
                setattr(c, field, getattr(item, field))
                changed = True
        if not c.birth_month and item.birthday:
            _set_birthday(c, item.birthday.model_dump())
            changed = True
        updated += changed
    db.commit()
    return {"created": created, "updated": updated, "skipped": len(data.contacts) - created - updated}


@router.get("/{contact_id}")
def contact(contact_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return _detail(_own(db, user, contact_id), local_today(user))


@router.put("/{contact_id}")
def update(contact_id: int, data: ContactPatch, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    c = _own(db, user, contact_id)
    values = data.model_dump(exclude_unset=True)
    if "birthday" in values:
        birthday = values.pop("birthday")
        if birthday != ({"day": c.birth_day, "month": c.birth_month, "year": c.birth_year} if c.birth_month else None):
            _set_birthday(c, birthday)
    if "every_days" in values and values["every_days"] != c.every_days:
        c.every_since, c.talk_reminded_on = local_today(user) if values["every_days"] else None, None
    for k, v in values.items():
        if k == "name":
            v = _clean(v) or c.name
        elif k in ("phone", "email", "notes"):
            v = (v or "").strip()
        setattr(c, k, v)
    return _reload(db, c, user)


@router.delete("/{contact_id}", status_code=204)
def delete(contact_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    db.delete(_own(db, user, contact_id))
    db.commit()


# ---------- Ideas de regalo ----------
@router.post("/{contact_id}/gifts", status_code=201)
def add_gift(contact_id: int, data: GiftIn, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    c = _own(db, user, contact_id)
    if len(c.gifts) >= MAX_CHILDREN:
        raise HTTPException(400, "Hay demasiadas ideas: borra alguna antes")
    c.gifts.append(GiftIdea(text=data.text))
    return _reload(db, c, user)


@router.put("/gifts/{gift_id}")
def update_gift(gift_id: int, data: GiftPatch, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    g = _child(db, user, GiftIdea, gift_id)
    g.given_on = local_today(user) if data.given else None
    return _reload(db, _own(db, user, g.contact_id), user)


@router.delete("/gifts/{gift_id}")
def delete_gift(gift_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    g = _child(db, user, GiftIdea, gift_id)
    c = _own(db, user, g.contact_id)
    c.gifts.remove(g)
    return _reload(db, c, user)


# ---------- Conversaciones ----------
def _last_talk(c: Contact) -> None:
    c.last_talk_on = max((t.day for t in c.talks), default=None)
    c.talk_reminded_on = None


@router.post("/{contact_id}/talks", status_code=201)
def add_talk(contact_id: int, data: TalkIn, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """Apunta que se ha hablado con la persona: el recordatorio vuelve a contar desde ese día."""
    c, today = _own(db, user, contact_id), local_today(user)
    day = data.day or today
    if day > today + timedelta(days=1) or day.year < 1990:
        raise HTTPException(400, "La fecha no es válida")
    same = next((t for t in c.talks if t.day == day), None)
    if same:  # otro toque el mismo día no crea otra entrada
        same.note = "; ".join(filter(None, [same.note, data.note]))[:300]
    else:
        c.talks.append(ContactTalk(day=day, note=data.note))
        if len(c.talks) > MAX_CHILDREN:
            c.talks.remove(min(c.talks, key=lambda t: t.day))
    _last_talk(c)
    return _reload(db, c, user)


@router.delete("/talks/{talk_id}")
def delete_talk(talk_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    t = _child(db, user, ContactTalk, talk_id)
    c = _own(db, user, t.contact_id)
    c.talks.remove(t)
    _last_talk(c)
    return _reload(db, c, user)
