from datetime import datetime, timezone

from app.database import SessionLocal
from app.models import Task, task_dependencies
from tests.conftest import make_user

T, P = "/api/v1/tasks", "/api/v1/projects"


def ok(r, code=200):
    assert r.status_code == code, r.text
    return r.json() if code != 204 else None


def project(client, auth, name="Obra"):
    return ok(client.post(P, headers=auth, json={"name": name}), 201)["id"]


def task(client, auth, title, pid=None, day=None, **k):
    return ok(client.post(T, headers=auth, json={"title": title, "project_id": pid, "due_date": f"{day}T00:00:00Z" if day else None, **k}), 201)


def links():
    with SessionLocal() as db:
        return db.query(task_dependencies).count()


def test_blocked_task_asks_but_can_be_completed(client, auth):
    pid = project(client, auth)
    a, b = task(client, auth, "Permiso", pid), task(client, auth, "Planos", pid)
    c = task(client, auth, "Pintar", pid, blocked_by=[a["id"], b["id"]])
    assert [x["title"] for x in c["blocked_by"]] == ["Permiso", "Planos"]
    assert [x["title"] for x in ok(client.get(f"{T}/{a['id']}", headers=auth))["blocks"]] == ["Pintar"]

    r = client.put(f"{T}/{c['id']}", headers=auth, json={"status": "completed", "check_blocked": True})
    assert r.status_code == 409 and r.json()["detail"]["blockers"] == ["Permiso", "Planos"]
    r = client.patch(f"{T}/{c['id']}/move", headers=auth, json={"status": "completed", "position": 0, "check_blocked": True})
    assert r.status_code == 409
    assert ok(client.get(f"{T}/{c['id']}", headers=auth))["status"] == "todo"
    # Otros cambios no preguntan, y sin la comprobación se completa
    assert ok(client.put(f"{T}/{c['id']}", headers=auth, json={"title": "Pintar todo", "check_blocked": True}))["title"] == "Pintar todo"
    assert ok(client.put(f"{T}/{c['id']}", headers=auth, json={"status": "completed"}))["status"] == "completed"
    ok(client.put(f"{T}/{c['id']}", headers=auth, json={"status": "completed", "check_blocked": True}))  # ya lo estaba
    ok(client.put(f"{T}/{c['id']}", headers=auth, json={"status": "todo"}))

    # Al acabar la última que faltaba, avisa de que ya se puede empezar
    assert ok(client.put(f"{T}/{a['id']}", headers=auth, json={"status": "completed"}))["unblocked"] == []
    r = ok(client.patch(f"{T}/{b['id']}/move", headers=auth, json={"status": "completed", "position": 0}))
    assert r["unblocked"] == ["Pintar todo"]
    assert "unblocked" in r and ok(client.put(f"{T}/{c['id']}", headers=auth, json={"status": "completed", "check_blocked": True}))["status"] == "completed"
    ok(client.put(f"{T}/{a['id']}", headers=auth, json={"status": "archived"}))  # archivada tampoco bloquea


def test_rules(client, auth):
    pid, other = project(client, auth), project(client, auth, "Otro")
    a, b, c = (task(client, auth, x, pid) for x in "ABC")
    put = lambda t, ids: client.put(f"{T}/{t['id']}", headers=auth, json={"blocked_by": ids})
    ok(put(b, [a["id"]]))
    ok(put(c, [b["id"], b["id"]]))
    r = put(a, [c["id"]])
    assert r.status_code == 400 and "ya está esperando" in r.json()["detail"]
    assert put(a, [a["id"]]).status_code == 400
    foreign, loose = task(client, auth, "X", other), task(client, auth, "Suelta")
    sub = ok(client.post(T, headers=auth, json={"title": "sub", "parent_task_id": a["id"]}), 201)
    for bad in (foreign["id"], loose["id"], sub["id"], 99999):
        assert put(c, [bad]).status_code == 400
    assert put(loose, [a["id"]]).status_code == 400 and put(sub, [b["id"]]).status_code == 400
    assert [x["title"] for x in ok(client.get(f"{T}/{c['id']}", headers=auth))["blocked_by"]] == ["B"]  # nada a medias

    # Papelera: deja de bloquear, y al restaurarla vuelve aunque se haya editado mientras tanto
    ok(client.delete(f"{T}/{b['id']}", headers=auth), 204)
    assert ok(client.get(f"{T}/{c['id']}", headers=auth))["blocked_by"] == []
    ok(client.put(f"{T}/{c['id']}", headers=auth, json={"status": "completed", "check_blocked": True}))
    ok(put(c, [a["id"]]))
    ok(client.post(f"/api/v1/trash/task/{b['id']}/restore", headers=auth))
    assert {x["title"] for x in ok(client.get(f"{T}/{c['id']}", headers=auth))["blocked_by"]} == {"A", "B"}

    # Cambiar de proyecto o borrar algo del todo quita los enlaces
    assert links() == 3
    ok(client.put(f"{T}/{b['id']}", headers=auth, json={"project_id": other}))
    assert links() == 1
    ok(client.delete(f"{T}/{a['id']}", headers=auth), 204)
    ok(client.delete(f"/api/v1/trash/task/{a['id']}", headers=auth), 204)
    assert links() == 0
    ok(put(b, [foreign["id"]]))
    ok(client.delete(f"{P}/{other}", headers=auth), 204)
    assert links() == 0 and ok(client.get(f"{T}/{b['id']}", headers=auth))["project_id"] is None


def test_start_dates(client, auth):
    t = task(client, auth, "Viaje", day="2027-03-10", start_date="2027-03-06")
    url = f"{T}/{t['id']}"
    assert t["start_date"] == "2027-03-06"
    r = ok(client.put(url, headers=auth, json={"due_date": "2027-03-12T00:00:00Z"}))
    assert r["start_date"] == "2027-03-08"  # conserva la duración
    assert client.put(url, headers=auth, json={"start_date": "2027-03-13"}).status_code == 400
    r = ok(client.put(url, headers=auth, json={"start_date": "2027-03-01", "due_date": "2027-03-02T00:00:00Z"}))
    assert (r["start_date"], r["due_date"][:10]) == ("2027-03-01", "2027-03-02")
    assert ok(client.put(url, headers=auth, json={"start_date": "2027-03-02"}))["start_date"] is None
    ok(client.put(url, headers=auth, json={"start_date": "2027-03-01"}))
    assert ok(client.put(url, headers=auth, json={"due_date": None}))["start_date"] is None
    assert task(client, auth, "Sin fecha", start_date="2027-03-01")["start_date"] is None

    w = task(client, auth, "Semanal", day="2999-03-10", start_date="2999-03-08", recurrence="weekly")
    ok(client.put(f"{T}/{w['id']}", headers=auth, json={"status": "completed"}))
    nxt = [x for x in ok(client.get(T, headers=auth)) if x["title"] == "Semanal" and x["status"] == "todo"][0]
    assert (nxt["start_date"], nxt["due_date"][:10]) == ("2999-03-15", "2999-03-17")


def test_reschedule_moves_only_what_is_needed(client, auth):
    pid = project(client, auth)
    a = task(client, auth, "A", pid, "2027-03-10")
    b = task(client, auth, "B", pid, "2027-03-09", start_date="2027-03-07", blocked_by=[a["id"]])
    c = task(client, auth, "C", pid, "2027-03-11", blocked_by=[b["id"]])
    task(client, auth, "D", pid, "2027-04-01", blocked_by=[c["id"]])
    task(client, auth, "Sin fecha", pid, blocked_by=[a["id"]])
    done = task(client, auth, "Hecha", pid, "2027-05-01", status="completed")
    task(client, auth, "E", pid, "2027-03-01", blocked_by=[done["id"]])
    with SessionLocal() as db:
        db.query(Task).filter(Task.id == b["id"]).update({"reminder_sent_at": datetime.now(timezone.utc)})
        db.commit()
    assert ok(client.post(f"{P}/{pid}/reschedule", headers=auth)) == {"moved": ["B", "C"]}
    rows = {t["title"]: (t["start_date"], (t["due_date"] or "")[:10]) for t in ok(client.get(T, headers=auth, params={"project_id": pid}))}
    assert rows["B"] == ("2027-03-10", "2027-03-12") and rows["C"] == (None, "2027-03-12")
    assert rows["D"][1] == "2027-04-01" and rows["E"][1] == "2027-03-01"
    with SessionLocal() as db:
        assert db.get(Task, b["id"]).reminder_sent_at is None
    assert ok(client.post(f"{P}/{pid}/reschedule", headers=auth)) == {"moved": []}


def test_shared_project_permissions(client):
    ana, bea, eva = (make_user(client, n)[0] for n in ("ana", "bea", "eva"))
    pid = project(client, ana)
    ok(client.post(f"{P}/{pid}/members", headers=ana, json={"identifier": "bea", "role": "viewer"}), 201)
    a = task(client, ana, "A", pid)
    b = task(client, ana, "B", pid, blocked_by=[a["id"]])
    assert ok(client.get(f"{T}/{b['id']}", headers=bea))["blocked_by"][0]["title"] == "A"
    assert client.put(f"{T}/{b['id']}", headers=bea, json={"blocked_by": []}).status_code == 403
    assert client.post(f"{P}/{pid}/reschedule", headers=bea).status_code == 403
    assert client.post(f"{P}/{pid}/reschedule", headers=eva).status_code == 404
    mine = project(client, eva, "Mío")
    assert client.post(T, headers=eva, json={"title": "x", "project_id": mine, "blocked_by": [a["id"]]}).status_code == 400
