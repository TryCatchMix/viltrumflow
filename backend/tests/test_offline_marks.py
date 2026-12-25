from datetime import datetime, timedelta, timezone

from tests.conftest import make_user


def _iso(dt):
    return dt.isoformat().replace("+00:00", "Z")


def test_task_completed_offline_keeps_its_real_time(client, auth):
    now = datetime.now(timezone.utc)
    task = client.post("/api/v1/tasks", json={"title": "Pagar"}, headers=auth).json()

    def complete(done_at):
        client.put(f"/api/v1/tasks/{task['id']}", json={"status": "todo"}, headers=auth)
        r = client.put(f"/api/v1/tasks/{task['id']}", json={"status": "completed", "done_at": done_at}, headers=auth)
        assert r.status_code == 200, r.text
        return datetime.fromisoformat(r.json()["completed_at"].replace("Z", "+00:00"))

    yesterday = now - timedelta(days=1)
    assert abs(complete(_iso(yesterday)) - yesterday) < timedelta(seconds=1)
    # Un reloj adelantado o una fecha disparatada no se creen
    assert complete(_iso(now + timedelta(days=2))) < now + timedelta(minutes=1)
    assert complete(_iso(now - timedelta(days=400))) > now - timedelta(minutes=1)


def test_resending_a_mark_changes_nothing(client, auth):
    """El móvil reenvía la marca si no le llegó la respuesta: ni otra repetición ni experiencia doble."""
    task = client.post("/api/v1/tasks", json={"title": "Regar", "recurrence": "weekly", "due_date": "2030-05-06T00:00:00Z"}, headers=auth).json()
    for _ in range(3):
        assert client.put(f"/api/v1/tasks/{task['id']}", json={"status": "completed"}, headers=auth).status_code == 200
    assert len(client.get("/api/v1/tasks", headers=auth).json()) == 2
    xp = client.get("/api/v1/game/profile", headers=auth).json()["xp"]
    client.put(f"/api/v1/tasks/{task['id']}", json={"status": "completed"}, headers=auth)
    assert client.get("/api/v1/game/profile", headers=auth).json()["xp"] == xp


def test_habit_marked_offline(client, auth):
    habit = client.post("/api/v1/habits", json={"title": "Leer"}, headers=auth).json()
    at = datetime.now(timezone.utc) - timedelta(seconds=90)
    day = at.date().isoformat()
    r = client.put(f"/api/v1/habits/{habit['id']}/check", json={"day": day, "checked": True, "at": _iso(at)}, headers=auth)
    assert r.status_code == 200, r.text
    checked_at = datetime.fromisoformat(r.json()["item"]["checked_at"].replace("Z", "+00:00"))
    assert abs(checked_at - at) < timedelta(seconds=1)


def test_marks_of_others_are_rejected(client, auth):
    other, _ = make_user(client, "bea")
    task = client.post("/api/v1/tasks", json={"title": "Privada"}, headers=auth).json()
    assert client.put(f"/api/v1/tasks/{task['id']}", json={"status": "completed"}, headers=other).status_code == 404
