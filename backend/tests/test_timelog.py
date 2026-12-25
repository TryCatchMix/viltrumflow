from datetime import date, datetime, timedelta, timezone

import pytest

from app.database import SessionLocal
from app.models import PomodoroSession, Task, TimeEntry, User
from app.routers import tasks as tasks_router
from app.routers import timelog as router
from tests.conftest import make_user

T, R, E = "/api/v1/tasks", "/api/v1/time/report", "/api/v1/time/entries"
WEEK = {"start": "2026-03-09", "end": "2026-03-15"}


@pytest.fixture(autouse=True)
def today(monkeypatch):
    for mod in (router, tasks_router):
        monkeypatch.setattr(mod, "local_today", lambda user: date(2026, 3, 12))


def ok(r, code=200):
    assert r.status_code == code, r.text
    return r.json() if code != 204 else None


def task(client, auth, title, **k):
    return ok(client.post(T, headers=auth, json={"title": title, **k}), 201)["id"]


def spent(client, auth, t):
    return ok(client.get(f"{T}/{t}", headers=auth))["time_spent_seconds"]


def report(client, auth, **k):
    return ok(client.get(R, headers=auth, params={**WEEK, **k}))


def pomodoro(user, when, seconds, task_id=None):
    with SessionLocal() as db:
        db.add(PomodoroSession(user_id=user, task_id=task_id, seconds=seconds, ended_at=when))
        db.commit()


def test_report_groups_and_filters(client, auth):
    p = ok(client.post("/api/v1/projects", headers=auth, json={"name": "Web", "color": "#2a78d6"}), 201)["id"]
    a = task(client, auth, "Maquetar", project_id=p, tags=["diseño", "web"])
    uid = ok(client.get("/api/v1/auth/me", headers=auth))["id"]
    pomodoro(uid, datetime(2026, 3, 9, 10, tzinfo=timezone.utc), 1500, a)
    pomodoro(uid, datetime(2026, 3, 9, 11, tzinfo=timezone.utc), 1500, a)
    pomodoro(uid, datetime(2026, 3, 16, 0, 0, tzinfo=timezone.utc), 1500)  # ya es la semana siguiente
    ok(client.post(E, headers=auth, json={"day": "2026-03-10", "seconds": 5400, "title": " Reunión  con cliente ", "project_id": p, "tags": ["#Web"]}), 201)
    ok(client.post(E, headers=auth, json={"day": "2026-03-10", "seconds": 1800, "title": "Papeleo"}), 201)

    r = report(client, auth)
    assert r["seconds"] == 3000 + 5400 + 1800
    assert r["days"] == [{"day": "2026-03-09", "pomodoro": 3000, "timer": 0, "manual": 0}, {"day": "2026-03-10", "pomodoro": 0, "timer": 0, "manual": 7200}]
    assert [(x["name"], x["seconds"]) for x in r["by_project"]] == [("Web", 8400), ("Sin proyecto", 1800)]
    assert r["by_tag"] == [{"tag": "web", "seconds": 8400}, {"tag": "diseño", "seconds": 3000}]
    assert [(x["title"], x["seconds"]) for x in r["by_task"]] == [("Reunión con cliente", 5400), ("Maquetar", 3000), ("Papeleo", 1800)]
    assert [(e["title"], e["seconds"], e["source"]) for e in r["entries"]] == [("Papeleo", 1800, "manual"), ("Reunión con cliente", 5400, "manual"), ("Maquetar", 3000, "pomodoro")]
    assert report(client, auth, project_id=p)["seconds"] == 8400 and report(client, auth, project_id=0)["seconds"] == 1800
    r = report(client, auth, tag="diseño")
    assert r["seconds"] == 3000 and r["tags"] == ["diseño", "web"]
    for bad in ({"start": "2026-03-10", "end": "2026-03-09"}, {"start": "2024-01-01", "end": "2026-01-01"}):
        assert client.get(R, headers=auth, params=bad).status_code == 400


def test_days_follow_the_users_time_zone(client, auth):
    ok(client.put("/api/v1/auth/me", headers=auth, json={"timezone": "America/Mexico_City"}))
    uid = ok(client.get("/api/v1/auth/me", headers=auth))["id"]
    pomodoro(uid, datetime(2026, 3, 16, 3, tzinfo=timezone.utc), 600)  # allí aún es domingo 15
    assert report(client, auth)["days"][0]["day"] == "2026-03-15"


def test_manual_entries_keep_the_task_total(client, auth):
    a, b = task(client, auth, "A"), task(client, auth, "B")
    e = ok(client.post(E, headers=auth, json={"day": "2026-03-11", "seconds": 3600, "task_id": a}), 201)["id"]
    assert spent(client, auth, a) == 3600
    ok(client.put(f"{E}/{e}", headers=auth, json={"day": "2026-03-10", "seconds": 1800, "task_id": a}))
    assert spent(client, auth, a) == 1800
    ok(client.put(f"{E}/{e}", headers=auth, json={"day": "2026-03-10", "seconds": 1800, "task_id": b}))
    assert (spent(client, auth, a), spent(client, auth, b)) == (0, 1800)
    ok(client.delete(f"{E}/{e}", headers=auth), 204)
    assert spent(client, auth, b) == 0 and report(client, auth)["seconds"] == 0
    for bad, code in (({"seconds": 3600}, 400), ({"seconds": 3600, "title": "x", "day": "2026-03-20"}, 400), ({"seconds": 10, "title": "x"}, 422),
                      ({"seconds": 90000, "title": "x"}, 422), ({"seconds": 60, "task_id": 999}, 400), ({"seconds": 60, "title": "x", "project_id": 999}, 400)):
        assert client.post(E, headers=auth, json={"day": "2026-03-11", **bad}).status_code == code, bad


def test_correcting_the_total_changes_the_report(client, auth):
    a = task(client, auth, "A")
    ok(client.post(E, headers=auth, json={"day": "2026-03-10", "seconds": 3600, "task_id": a}), 201)
    ok(client.put(f"{T}/{a}", headers=auth, json={"time_spent_seconds": 5400}))
    assert [(e["day"], e["seconds"]) for e in report(client, auth)["entries"]] == [("2026-03-12", 1800), ("2026-03-10", 3600)]
    ok(client.put(f"{T}/{a}", headers=auth, json={"time_spent_seconds": 3000}))
    assert [(e["day"], e["seconds"]) for e in report(client, auth)["entries"]] == [("2026-03-10", 3000)]
    ok(client.put(f"{T}/{a}", headers=auth, json={"title": "A2", "time_spent_seconds": 3000}))
    ok(client.put(f"{T}/{a}", headers=auth, json={"time_spent_seconds": 0}))
    assert report(client, auth)["entries"] == []


def started(task_id, **ago):
    with SessionLocal() as db:
        at = datetime.now(timezone.utc) - timedelta(**ago)
        db.query(Task).filter(Task.id == task_id).update({"timer_started_at": at})
        db.commit()
        return at.date().isoformat()


def test_timer_is_logged_on_its_day(client, auth):
    a, b = task(client, auth, "A"), task(client, auth, "B")
    ok(client.post(f"{T}/{a}/timer/start", headers=auth))
    day = started(a, hours=1)
    ok(client.post(f"{T}/{b}/timer/start", headers=auth))  # arrancar otra para la primera
    started(b, minutes=30)
    ok(client.put(f"{T}/{b}", headers=auth, json={"status": "completed"}))
    ok(client.post(f"{T}/{a}/timer/start", headers=auth))
    started(a, minutes=10)
    ok(client.post(f"{T}/{a}/timer/stop", headers=auth))
    with SessionLocal() as db:
        rows = db.query(TimeEntry).order_by(TimeEntry.id).all()
        total = {}
        for e in rows:
            assert e.source == "timer"
            total[e.title] = total.get(e.title, 0) + e.seconds
        assert 4200 <= total["A"] <= 4210 and 1800 <= total["B"] <= 1805
        assert rows[0].day.isoformat() == day
        assert db.get(Task, a).time_spent_seconds == total["A"] and db.get(Task, a).timer_user_id is None
    ok(client.post(f"{T}/{a}/timer/start", headers=auth))
    started(a, minutes=5)
    ok(client.delete(f"{T}/{a}", headers=auth), 204)  # a la papelera con el cronómetro en marcha
    with SessionLocal() as db:
        assert db.get(Task, a).timer_started_at is None


def test_shared_projects(client):
    ana, bea = make_user(client, "ana")[0], make_user(client, "bea")[0]
    p = ok(client.post("/api/v1/projects", headers=ana, json={"name": "Común"}), 201)["id"]
    ok(client.post(f"/api/v1/projects/{p}/members", headers=ana, json={"identifier": "bea", "role": "editor"}), 201)
    t = task(client, ana, "Informe", project_id=p)
    ok(client.post(f"{T}/{t}/timer/start", headers=bea))
    started(t, hours=1)
    ok(client.post(f"{T}/{t}/timer/stop", headers=ana))  # lo para otra persona: las horas son de quien lo puso en marcha
    with SessionLocal() as db:
        e = db.query(TimeEntry).one()
        assert db.get(User, e.user_id).username == "bea"
        e.day = date(2026, 3, 10)
        db.commit()
        ref = e.id
    assert report(client, ana)["seconds"] == 0 and report(client, bea)["by_project"][0]["name"] == "Común"
    assert client.put(f"{E}/{ref}", headers=ana, json={"day": "2026-03-10", "seconds": 60, "title": "x"}).status_code == 404
    assert client.delete(f"{E}/{ref}", headers=ana).status_code == 404

    # Sin acceso ya, Bea conserva sus horas, pero no ve lo que cambie después
    bea_id = ok(client.get("/api/v1/auth/me", headers=bea))["id"]
    ok(client.delete(f"/api/v1/projects/{p}/members/{bea_id}", headers=ana), 204)
    ok(client.put(f"{T}/{t}", headers=ana, json={"title": "Secreto", "tags": ["privada"]}))
    r = report(client, bea)
    assert [(x["title"], x["project"], x["tags"]) for x in r["entries"]] == [("Informe", None, [])] and r["seconds"] >= 3600
    before = spent(client, ana, t)
    ok(client.delete(f"{E}/{ref}", headers=bea), 204)
    assert spent(client, ana, t) == before
    assert client.post(E, headers=bea, json={"day": "2026-03-10", "seconds": 60, "task_id": t}).status_code == 400


def test_deleted_task_and_csv(client, auth):
    a = task(client, auth, "=SUM(A1)", tags=["uno", "dos"])
    ok(client.post(E, headers=auth, json={"day": "2026-03-10", "seconds": 5400, "task_id": a}), 201)
    ok(client.post(E, headers=auth, json={"day": "2026-03-11", "seconds": 600, "title": 'Llamar a "Pepe"; urgente'}), 201)
    r = client.get(f"{R}.csv", headers=auth, params=WEEK)
    assert r.headers["content-type"].startswith("text/csv") and "tiempo-2026-03-09-2026-03-15.csv" in r.headers["content-disposition"]
    lines = r.content.decode("utf-8-sig").split("\r\n")
    assert lines[0] == "Fecha;Tarea;Proyecto;Etiquetas;Origen;Duración;Horas"
    assert lines[1] == "2026-03-10;'=SUM(A1);;uno, dos;A mano;1:30;1,50"
    assert lines[2] == '2026-03-11;"Llamar a ""Pepe""; urgente";;;A mano;0:10;0,17'
    ok(client.delete(f"{T}/{a}", headers=auth), 204)
    ok(client.delete(f"/api/v1/trash/task/{a}", headers=auth), 204)
    assert [e["title"] for e in report(client, auth)["entries"]] == ['Llamar a "Pepe"; urgente', "=SUM(A1)"]
    assert client.get(f"{R}.csv", params=WEEK).status_code == 401
