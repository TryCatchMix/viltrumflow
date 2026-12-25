from datetime import datetime, timedelta, timezone

import pytest

from app.database import SessionLocal
from app.models import Habit, HabitCheck, Task, User
from app.security import create_token, password_version
from app.services import notify

from .conftest import make_user

T, H, ACT = "/api/v1/tasks", "/api/v1/habits", "/api/v1/push/action"


def notices(now=None, name="ana"):
    """Lo que enviaría el planificador, ya con sus botones."""
    with SessionLocal() as db:
        user = db.query(User).filter(User.username == name).one()
        found = notify.gather(db, user, now or datetime.now(timezone.utc))
        db.commit()
        return [notify._message(n, timezone.utc, user)["notification"] for n in found]


def press(client, notice_or_token, action, status=200):
    token = notice_or_token if isinstance(notice_or_token, str) else notice_or_token["data"]["token"]
    r = client.post(ACT, json={"token": token, "action": action})  # sin sesión: solo el permiso del aviso
    assert r.status_code == status, r.text
    return r.json()


@pytest.fixture()
def reminder(client, auth):
    due = datetime.now(timezone.utc) + timedelta(minutes=10)
    client.post(T, headers=auth, json={"title": "Llamar", "due_date": due.isoformat(), "all_day": False, "reminder_minutes": 30})
    [n] = notices()
    assert [a["title"] for a in n["actions"]] == ["Hecha", "Posponer 1 h"]
    assert n["data"]["onActionClick"]["default"]["url"].startswith("/tasks?task=")
    return n


def status(client, auth):
    return [t["status"] for t in client.get(T, headers=auth).json()]


def test_done_and_undo(client, auth, reminder):
    r = press(client, reminder, "done")
    assert r["body"] == "Hecha." and status(client, auth) == ["completed"]
    assert client.get("/api/v1/game/profile", headers=auth).json()["xp"] > 0
    assert "Ya habías respondido" in press(client, reminder, "snooze", 409)["detail"]  # un solo uso, también en otro dispositivo
    press(client, r["undo"], "undo")
    assert status(client, auth) == ["todo"]
    assert client.get("/api/v1/game/profile", headers=auth).json()["xp"] == 0
    press(client, r["undo"], "undo", 409)


def test_undo_removes_the_next_occurrence(client, auth):
    due = datetime.now(timezone.utc) + timedelta(minutes=5)
    client.post(T, headers=auth, json={"title": "Regar", "due_date": due.isoformat(), "all_day": False, "reminder_minutes": 30, "recurrence": "weekly"})
    [n] = notices()
    r = press(client, n, "done")
    assert "siguiente repetición" in r["body"] and len(status(client, auth)) == 2
    press(client, r["undo"], "undo")
    assert status(client, auth) == ["todo"]
    # y al completarla de nuevo se vuelve a crear
    task = client.get(T, headers=auth).json()[0]
    client.put(f"{T}/{task['id']}", headers=auth, json={"status": "completed"})
    assert sorted(status(client, auth)) == ["completed", "todo"]


def test_snooze(client, auth, reminder):
    now = datetime.now(timezone.utc)
    r = press(client, reminder, "snooze")
    assert "Te lo recuerdo a las" in r["body"]
    assert notices(now + timedelta(minutes=55)) == []
    [again] = notices(now + timedelta(minutes=61))
    assert again["title"] == "Recordatorio: Llamar"
    assert notices(now + timedelta(minutes=62)) == []
    # la fecha de la tarea no cambia
    assert client.get(T, headers=auth).json()[0]["due_date"][:16] == (now + timedelta(minutes=10)).isoformat()[:16]
    # deshacer, o completarla, anula el aviso pospuesto
    r = press(client, again, "snooze")
    press(client, r["undo"], "undo")
    assert notices(datetime.now(timezone.utc) + timedelta(minutes=61)) == []


def test_completing_or_moving_cancels_the_snooze(client, auth, reminder):
    press(client, reminder, "snooze")
    task = client.get(T, headers=auth).json()[0]
    client.put(f"{T}/{task['id']}", headers=auth, json={"status": "completed"})
    assert notices(datetime.now(timezone.utc) + timedelta(minutes=61)) == []


def test_habit(client, auth):
    now = datetime.now(timezone.utc)
    if now.hour >= 21:  # la rutina y su aviso pospuesto deben caer en el mismo día
        now = now.replace(hour=12)
    client.post(H, headers=auth, json={"title": "Agua", "target_count": 2, "unit": "vasos", "target_time": f"{now:%H:%M}", "remind": True})
    [n] = notices(now + timedelta(seconds=30))
    assert n["title"] == "Rutina pendiente" and n["actions"][0]["title"] == "Sumar 1"
    r = press(client, n, "step")
    assert r["title"] == "Agua" and r["body"] == "1 de 2 vasos."
    with SessionLocal() as db:
        assert db.query(HabitCheck).one().count == 1
        habit = db.query(Habit).one()
        habit.snoozed_until = now + timedelta(hours=1)
        db.commit()
    [n] = notices(now + timedelta(minutes=61))
    assert press(client, n, "step")["body"].startswith("Hecha. +")
    press(client, n, "step", 409)


def test_rejections(client, auth, reminder):
    press(client, reminder, "undo", 400)  # solo las acciones ofrecidas
    press(client, "no-es-un-token", "done", 401)
    # el permiso del aviso no abre la cuenta, ni el de la cuenta sirve aquí
    assert client.get(T, headers={"Authorization": f"Bearer {reminder['data']['token']}"}).status_code == 401
    press(client, auth["Authorization"].split()[1], "done", 401)
    # caducado, o emitido antes de cambiar la contraseña
    with SessionLocal() as db:
        user = db.query(User).one()
        old = notify.notice_token(user, "task", 1, ["done"], timedelta(seconds=-1))
    assert "ha caducado" in press(client, old, "done", 401)["detail"]
    client.post("/api/v1/auth/change-password", headers=auth, json={"current_password": "Secreta123", "new_password": "Distinta456"})
    press(client, reminder, "done", 401)


def test_cannot_touch_others_items(client, auth):
    make_user(client, "bea")
    task = client.post(T, headers=auth, json={"title": "Privada"}).json()
    with SessionLocal() as db:
        bea = db.query(User).filter(User.username == "bea").one()
        token = create_token(bea.id, "notice", timedelta(hours=1), pv=password_version(bea.hashed_password), jti="x", k="task", r=task["id"], a=["done"])
    press(client, token, "done", 404)
    with SessionLocal() as db:
        assert db.get(Task, task["id"]).status.value == "todo"


def test_poll_brings_the_same_notification(client, auth):
    due = datetime.now(timezone.utc) + timedelta(minutes=10)
    client.post(T, headers=auth, json={"title": "Llamar", "due_date": due.isoformat(), "all_day": False, "reminder_minutes": 30})
    [r] = client.post("/api/v1/reminders/poll", headers=auth).json()
    assert r["push"]["title"] == "Recordatorio: Llamar"
    press(client, r["push"], "done")
