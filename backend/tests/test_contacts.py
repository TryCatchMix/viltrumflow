from datetime import date, datetime, timedelta, timezone

import pytest

from app.database import SessionLocal
from app.models import Contact, User
from app.routers import contacts as router
from app.services import contacts as svc
from app.services import notify
from tests.conftest import make_user

C = "/api/v1/contacts"


@pytest.fixture()
def clock(monkeypatch):
    state = {"today": date(2026, 3, 10)}
    monkeypatch.setattr(router, "local_today", lambda user: state["today"])
    return lambda y, m, d: state.update(today=date(y, m, d))


def add(client, auth, name, **k):
    r = client.post(C, headers=auth, json={"name": name, **k})
    assert r.status_code == 201, r.text
    return r.json()


def test_birthdays_and_ages(client, auth, clock):
    bea = add(client, auth, "  Bea   Ruiz ", birthday={"day": 14, "month": 3, "year": 1996}, phone="600 111 222", email="bea@example.com")
    assert bea["name"] == "Bea Ruiz" and bea["next_birthday"] == "2026-03-14" and bea["days_left"] == 4 and bea["turns"] == 30
    leap = add(client, auth, "Luis", birthday={"day": 29, "month": 2})
    assert leap["next_birthday"] == "2027-02-28" and leap["turns"] is None and leap["remind_days"] == 7
    baby = add(client, auth, "Bebé", birthday={"day": 1, "month": 12, "year": 2026})
    assert baby["turns"] is None  # aún no ha nacido: no cumple «0 años»
    assert add(client, auth, "Sin fecha")["next_birthday"] is None

    r = client.get(f"{C}/birthdays", headers=auth, params={"start": "2027-02-01", "end": "2028-02-05"}).json()
    assert [(b["name"], b["day"], b["turns"]) for b in r] == [("Luis", "2027-02-28", None), ("Bea Ruiz", "2027-03-14", 31), ("Bebé", "2027-12-01", 1)]
    assert client.get(f"{C}/birthdays", headers=auth, params={"start": "2028-02-29", "end": "2028-02-29"}).json()[0]["name"] == "Luis"
    assert client.get(f"{C}/birthdays", headers=auth, params={"start": "2026-01-01", "end": "2030-01-01"}).status_code == 400
    for bad in ({"day": 31, "month": 4}, {"day": 29, "month": 2, "year": 2023}, {"day": 0, "month": 1}):
        assert client.post(C, headers=auth, json={"name": "x", "birthday": bad}).status_code == 422
    assert client.post(C, headers=auth, json={"name": "   "}).status_code == 422


def test_edit_gifts_and_talks(client, auth, clock):
    b = add(client, auth, "Bea", every_days=30, notes="Le gusta el té")
    url = f"{C}/{b['id']}"
    assert b["talk_due_on"] == "2026-04-09" and not b["talk_due"] and b["last_talk_on"] is None
    r = client.put(url, headers=auth, json={"phone": " 600 ", "birthday": {"day": 1, "month": 5}}).json()
    assert r["phone"] == "600" and r["birthday"] == {"day": 1, "month": 5, "year": None} and r["notes"] == "Le gusta el té"
    assert client.put(url, headers=auth, json={"birthday": None}).json()["birthday"] is None

    g = client.post(f"{url}/gifts", headers=auth, json={"text": "Tetera"}).json()["gifts"][0]
    client.post(f"{url}/gifts", headers=auth, json={"text": "Libro"})
    r = client.put(f"{C}/gifts/{g['id']}", headers=auth, json={"given": True}).json()
    assert r["ideas"] == 1 and r["gifts"][0] == {"id": g["id"], "text": "Tetera", "given_on": "2026-03-10"}
    assert len(client.delete(f"{C}/gifts/{g['id']}", headers=auth).json()["gifts"]) == 1

    clock(2026, 4, 9)
    assert client.get(C, headers=auth).json()[0]["talk_due"]
    r = client.post(f"{url}/talks", headers=auth, json={"note": "Cambia de trabajo"}).json()
    assert r["last_talk_on"] == "2026-04-09" and not r["talk_due"] and r["talk_due_on"] == "2026-05-09"
    r = client.post(f"{url}/talks", headers=auth, json={"day": "2026-03-20"}).json()  # apuntar una anterior no adelanta el aviso
    assert r["last_talk_on"] == "2026-04-09" and [t["day"] for t in r["talks"]] == ["2026-04-09", "2026-03-20"]
    r = client.post(f"{url}/talks", headers=auth, json={"note": "Llamada"}).json()
    assert len(r["talks"]) == 2 and r["talks"][0]["note"] == "Cambia de trabajo; Llamada"
    r = client.delete(f"{C}/talks/{r['talks'][0]['id']}", headers=auth).json()
    assert r["last_talk_on"] == "2026-03-20"
    assert client.post(f"{url}/talks", headers=auth, json={"day": "2026-05-01"}).status_code == 400
    assert client.delete(url, headers=auth).status_code == 204 and client.get(C, headers=auth).json() == []


def test_import_completes_without_overwriting(client, auth, clock):
    add(client, auth, "Bea", phone="600")
    people = [{"name": "bea", "phone": "999", "email": "bea@example.com", "birthday": {"day": 2, "month": 6, "year": 1990}},
              {"name": "Luis", "phone": "700"}, {"name": "luis", "email": "luis@example.com"}, {"name": "Luis"}]
    assert client.post(f"{C}/import", headers=auth, json={"contacts": people}).json() == {"created": 1, "updated": 2, "skipped": 1}
    rows = {c["name"]: c for c in client.get(C, headers=auth).json()}
    assert set(rows) == {"Bea", "Luis"}
    assert rows["Bea"]["phone"] == "600" and rows["Bea"]["email"] == "bea@example.com" and rows["Bea"]["birthday"]["year"] == 1990
    assert rows["Luis"]["phone"] == "700" and rows["Luis"]["email"] == "luis@example.com"
    assert client.post(f"{C}/import", headers=auth, json={"contacts": []}).status_code == 422


def test_contacts_are_private(client, clock):
    ana, bea = make_user(client, "ana")[0], make_user(client, "bea")[0]
    c = add(client, ana, "Mamá", birthday={"day": 11, "month": 3})
    url = f"{C}/{c['id']}"
    g = client.post(f"{url}/gifts", headers=ana, json={"text": "Flores"}).json()["gifts"][0]["id"]
    t = client.post(f"{url}/talks", headers=ana, json={}).json()["talks"][0]["id"]
    assert client.get(C, headers=bea).json() == []
    assert client.get(f"{C}/birthdays", headers=bea, params={"start": "2026-03-01", "end": "2026-03-31"}).json() == []
    for method, path, body in (("GET", url, None), ("PUT", url, {"name": "x"}), ("DELETE", url, None), ("POST", f"{url}/gifts", {"text": "x"}),
                               ("POST", f"{url}/talks", {}), ("PUT", f"{C}/gifts/{g}", {"given": True}), ("DELETE", f"{C}/gifts/{g}", None),
                               ("DELETE", f"{C}/talks/{t}", None)):
        assert client.request(method, path, headers=bea, json=body).status_code == 404, path
    s = lambda who: [r["title"] for r in client.get("/api/v1/search", headers=who, params={"q": "mam"}).json()]
    assert s(ana) == ["Mamá"] and s(bea) == []


def test_notices(client, auth, clock):
    b = add(client, auth, "Bea", birthday={"day": 14, "month": 3, "year": 1996}, remind_days=3)
    client.post(f"{C}/{b['id']}/gifts", headers=auth, json={"text": "Tetera"})
    add(client, auth, "Callado", birthday={"day": 12, "month": 3}, remind_days=None)
    add(client, auth, "Luis", every_days=60)

    def notices(*when):
        with SessionLocal() as db:
            out = notify.gather(db, db.query(User).one(), datetime(*when, tzinfo=timezone.utc))
            db.commit()
            return out

    assert notices(2026, 3, 10, 12) == [] and notices(2026, 3, 11, 8, 59) == []
    n = notices(2026, 3, 11, 9)
    assert [(x["kind"], x["title"]) for x in n] == [("birthday", "Bea cumple 30 años en 3 días (14 mar). Ideas: Tetera")]
    assert notify._message(n[0], timezone.utc)["notification"]["data"]["onActionClick"]["default"]["url"] == f"/contacts/{b['id']}"
    assert notices(2026, 3, 12, 9) == []
    day_of = notices(2026, 3, 14, 9)
    assert [x["title"] for x in day_of] == ["Hoy es el cumpleaños de Bea: cumple 30 años"] and notices(2026, 3, 14, 10) == []
    with SessionLocal() as db:  # no llegó a ningún dispositivo: vuelve a estar pendiente
        notify._unmark(db, day_of)
    assert len(notices(2026, 3, 14, 11)) == 1
    with SessionLocal() as db:
        s = notify.morning_summary(db, db.query(User).one(), date(2026, 3, 14))
        assert "Cumple años Bea 🎂." in s["body"]

    # Toca hablar: una vez, y otra a la semana si sigue pendiente
    assert [x["title"] for x in notices(2026, 5, 9, 9)] == ["Toca hablar con Luis"]
    assert notices(2026, 5, 15, 9) == [] and len(notices(2026, 5, 16, 9)) == 1
    with SessionLocal() as db:
        db.query(Contact).filter(Contact.name == "Luis").update({"last_talk_on": date(2026, 5, 16), "talk_reminded_on": None})
        db.query(Contact).filter(Contact.name == "Bea").update({"every_days": 7, "every_since": date(2026, 7, 10)})
        db.commit()
    assert [x["title"] for x in notices(2026, 7, 16, 9)] == ["Hace 2 meses que no hablas con Luis"]
    n = notices(2026, 7, 30, 9)
    assert [x["title"] for x in n] == ["Toca hablar con Bea y Luis"]
    assert client.post("/api/v1/reminders/poll", headers=auth).status_code == 200


def test_texts():
    assert [svc.ago(d) for d in (1, 6, 7, 29, 30, 75, 365, 800)] == ["1 día", "6 días", "1 semana", "4 semanas", "1 mes", "2 meses", "1 año", "2 años"]
    assert svc.join(["Ana"]) == "Ana" and svc.join(["Ana", "Bea", "Luis"]) == "Ana, Bea y Luis" and svc.join(list("abcde")) == "a, b, c y 2 más"
