from datetime import date, datetime, timezone

import pytest

from app.database import SessionLocal
from app.models import RecurringExpense, User
from app.services import expenses as svc
from app.services import notify
from tests.conftest import make_user

E = "/api/v1/expenses"


@pytest.fixture()
def clock(monkeypatch):
    """Fija el día local para que las pruebas no dependan de cuándo se ejecuten."""
    state = {"today": date(2026, 3, 10)}
    monkeypatch.setattr(svc, "local_today", lambda user: state["today"])
    return lambda y, m, d: state.update(today=date(y, m, d))


def get(client, auth, month=None):
    r = client.get(E, headers=auth, params={"month": month} if month else None)
    assert r.status_code == 200, r.text
    return r.json()


def cat(o, name):
    return next(c["id"] for c in o["categories"] if c["name"] == name)


def test_log_edit_and_month_summary(client, auth, clock):
    o = get(client, auth)
    assert o["total_cents"] == 0 and o["month"] == "2026-03" and len(o["categories"]) == 9 and len(o["history"]) == 12
    food, out = cat(o, "Supermercado"), cat(o, "Comer fuera")

    a = client.post(E, headers=auth, json={"amount_cents": 1250, "note": "  Café   con Bea ", "category_id": out})
    assert a.status_code == 201 and a.json()["note"] == "Café con Bea" and a.json()["day"] == "2026-03-10"
    client.post(E, headers=auth, json={"amount_cents": 4000, "note": "Compra", "category_id": food, "day": "2026-03-01"})
    client.post(E, headers=auth, json={"amount_cents": 3000, "note": "Compra", "category_id": food, "day": "2026-02-10"})
    client.post(E, headers=auth, json={"amount_cents": 9900, "note": "Zapatos", "day": "2026-02-11"})

    o = get(client, auth)
    assert o["total_cents"] == 5250 and o["daily_cents"] == 5250 and o["fixed_cents"] == 0
    assert o["previous_cents"] == 3000 and o["previous_until"] == "2026-02-10"  # mismo tramo del mes anterior
    assert o["by_category"] == [{"category_id": food, "total_cents": 4000}, {"category_id": out, "total_cents": 1250}]
    assert [e["note"] for e in o["expenses"]] == ["Café con Bea", "Compra"]
    assert {"note": "Compra", "category_id": food} in o["known"] and len(o["known"]) == 3
    assert o["history"][-1] == {"month": "2026-03", "fixed_cents": 0, "daily_cents": 5250} and o["history"][-2]["daily_cents"] == 12900
    feb = get(client, auth, "2026-02")
    assert feb["total_cents"] == 12900 and not feb["is_current"] and feb["first_month"] == "2026-02"
    assert get(client, auth, "2026-09")["month"] == "2026-03"  # no hay meses futuros
    old = get(client, auth, "2024-01")
    assert old["history"][-1]["month"] == "2024-01" and old["total_cents"] == 0

    r = client.put(f"{E}/{a.json()['id']}", headers=auth, json={"amount_cents": 1500, "category_id": None})
    assert r.json()["amount_cents"] == 1500 and r.json()["category_id"] is None and r.json()["note"] == "Café con Bea"
    assert client.delete(f"{E}/{a.json()['id']}", headers=auth).status_code == 204
    assert get(client, auth)["total_cents"] == 4000


def test_rejects_bad_expenses(client, auth, clock):
    for bad in ({"amount_cents": 0}, {"amount_cents": -5}, {"amount_cents": 10**10}, {"amount_cents": 100, "note": "x" * 201}):
        assert client.post(E, headers=auth, json=bad).status_code == 422
    for bad in ({"day": "2026-03-20"}, {"day": "1999-01-01"}, {"category_id": 9999}):
        assert client.post(E, headers=auth, json={"amount_cents": 100, **bad}).status_code == 400
    assert client.get(E, headers=auth, params={"month": "2026-13"}).status_code == 422
    assert client.get(E).status_code == 401


def test_resending_an_offline_expense_does_not_duplicate_it(client, auth, clock):
    body = {"amount_cents": 500, "note": "Pan", "uid": "abcd-1234"}
    first = client.post(E, headers=auth, json=body).json()
    assert client.post(E, headers=auth, json=body).json() == first
    assert get(client, auth)["total_cents"] == 500
    bea, _ = make_user(client, "bea")
    assert client.post(E, headers=bea, json=body).json()["id"] != first["id"]


def test_occurrences():
    a = date(2026, 1, 31)
    assert [svc.occurrence(a, "monthly", n) for n in range(4)] == [a, date(2026, 2, 28), date(2026, 3, 31), date(2026, 4, 30)]
    assert svc.first_from(a, "monthly", date(2026, 3, 1)) == date(2026, 3, 31)
    assert svc.first_from(a, "yearly", date(2027, 2, 1)) == date(2028, 1, 31)
    assert svc.first_from(date(2024, 2, 29), "yearly", date(2025, 1, 1)) == date(2025, 2, 28)
    assert svc.first_from(date(2026, 3, 2), "weekly", date(2026, 3, 10)) == date(2026, 3, 16)
    assert svc.first_from(a, "quarterly", a) == a and svc.first_from(a, "monthly", date(2020, 1, 1)) == a
    assert svc.money(123456789, "EUR") == "1.234.567,89 €" and svc.money(80000, "USD") == "800 $" and svc.money(5, "XYZ") == "0,05 XYZ"


def test_recurring_charges_are_logged_when_their_day_comes(client, auth, clock):
    home = cat(get(client, auth), "Casa")
    # El cobro de este mes ya pasó: se anota; los de meses anteriores, no
    r = client.post(f"{E}/recurring", headers=auth, json={"name": "Alquiler", "amount_cents": 80000, "category_id": home, "next_on": "2026-01-01"})
    assert r.status_code == 201 and r.json()["next_on"] == "2026-04-01"
    client.post(f"{E}/recurring", headers=auth, json={"name": "Gimnasio", "amount_cents": 3000, "next_on": "2026-03-31"})
    o = get(client, auth)
    assert o["fixed_cents"] == 80000 and o["expenses"][0]["is_fixed"] and o["expenses"][0]["category_id"] == home
    assert o["upcoming_cents"] == 3000 and [(p["name"], p["day"]) for p in o["upcoming"]] == [("Gimnasio", "2026-03-31")]
    assert get(client, auth, "2026-01")["total_cents"] == 0
    assert o["known"] == []  # los fijos no se sugieren al apuntar uno suelto

    # Dos meses sin entrar: están todos los cobros, cada uno en su día y una sola vez
    clock(2026, 5, 31)
    get(client, auth), get(client, auth)
    assert [(e["note"], e["day"]) for m in ("2026-03", "2026-04", "2026-05") for e in get(client, auth, m)["expenses"]] == [
        ("Gimnasio", "2026-03-31"), ("Alquiler", "2026-03-01"), ("Gimnasio", "2026-04-30"), ("Alquiler", "2026-04-01"),
        ("Gimnasio", "2026-05-31"), ("Alquiler", "2026-05-01")]

    # Un cobro borrado o corregido (recibo variable) no vuelve a su valor
    may = get(client, auth)["expenses"]
    client.delete(f"{E}/{may[0]['id']}", headers=auth)
    client.put(f"{E}/{may[1]['id']}", headers=auth, json={"amount_cents": 82000})
    assert get(client, auth)["total_cents"] == 82000


def test_recurring_edit_pause_end_and_delete(client, auth, clock):
    make = lambda **k: client.post(f"{E}/recurring", headers=auth, json={"amount_cents": 1200, "next_on": "2026-03-15", **k}).json()
    tv, ins, ten = make(name="Tele"), make(name="Seguro", period="yearly", amount_cents=36000), make(name="Diez", period="weekly", amount_cents=1000)
    s = client.get(f"{E}/recurring", headers=auth).json()
    assert s["monthly_cents"] == 1200 + 3000 + 4333 and s["yearly_cents"] == 14400 + 36000 + 52000
    R = f"{E}/recurring"
    client.put(f"{R}/{ten['id']}", headers=auth, json={"is_paused": True})
    client.put(f"{R}/{ins['id']}", headers=auth, json={"ends_on": "2026-03-20"})
    clock(2026, 4, 1)
    o = get(client, auth, "2026-03")
    assert {e["note"] for e in o["expenses"]} == {"Tele", "Seguro"}  # el pausado no
    items = client.get(R, headers=auth).json()["items"]
    assert [(i["name"], i["finished"], i["is_paused"]) for i in items] == [("Tele", False, False), ("Diez", False, True), ("Seguro", True, False)]
    assert client.get(R, headers=auth).json()["monthly_cents"] == 1200

    # Sube el precio: los cobros ya anotados no cambian
    client.put(f"{R}/{tv['id']}", headers=auth, json={"amount_cents": 1500, "next_on": "2026-04-20"})
    assert get(client, auth, "2026-03")["expenses"][-1]["amount_cents"] in (1200, 36000)
    # Al reanudar no se cobra lo de la pausa
    r = client.put(f"{R}/{ten['id']}", headers=auth, json={"is_paused": False}).json()
    assert r["next_on"] == "2026-04-05"
    clock(2026, 4, 20)
    assert sorted((e["note"], e["day"], e["amount_cents"]) for e in get(client, auth)["expenses"]) == [
        ("Diez", "2026-04-05", 1000), ("Diez", "2026-04-12", 1000), ("Diez", "2026-04-19", 1000), ("Tele", "2026-04-20", 1500)]

    assert client.delete(f"{R}/{tv['id']}", headers=auth).status_code == 204
    o = get(client, auth)
    assert next(e for e in o["expenses"] if e["note"] == "Tele")["is_fixed"] and o["fixed_cents"] == 4500  # se conserva lo cobrado
    assert client.post(R, headers=auth, json={"name": " ", "amount_cents": 1, "next_on": "2026-04-20"}).status_code == 422
    assert client.post(R, headers=auth, json={"name": "a", "amount_cents": 1, "next_on": "2026-04-20", "ends_on": "2026-04-01"}).status_code == 400
    assert client.post(R, headers=auth, json={"name": "a", "amount_cents": 1, "next_on": "2099-04-20"}).status_code == 400


def test_categories_and_privacy(client, clock):
    ana, bea = make_user(client, "ana")[0], make_user(client, "bea")[0]
    o = get(client, ana)
    c = client.post(f"{E}/categories", headers=ana, json={"name": "Mascota", "emoji": "🐶"}).json()
    assert client.post(f"{E}/categories", headers=ana, json={"name": "mascota"}).status_code == 409
    assert client.put(f"{E}/categories/{c['id']}", headers=ana, json={"name": "Ocio"}).status_code == 409
    assert client.put(f"{E}/categories/{c['id']}", headers=ana, json={"name": "Perro", "emoji": "🐕"}).json()["name"] == "Perro"
    e = client.post(E, headers=ana, json={"amount_cents": 700, "category_id": c["id"]}).json()
    r = client.post(f"{E}/recurring", headers=ana, json={"name": "Pienso", "amount_cents": 1, "next_on": "2026-03-20", "category_id": c["id"]}).json()

    assert get(client, bea)["total_cents"] == 0
    assert client.post(E, headers=bea, json={"amount_cents": 700, "category_id": c["id"]}).status_code == 400
    for path in (f"{e['id']}", f"recurring/{r['id']}", f"categories/{c['id']}"):
        assert client.put(f"{E}/{path}", headers=bea, json={"name": "x"}).status_code == 404
        assert client.delete(f"{E}/{path}", headers=bea).status_code == 404

    assert client.delete(f"{E}/categories/{c['id']}", headers=ana).status_code == 204
    o = get(client, ana)
    assert o["total_cents"] == 700 and o["expenses"][0]["category_id"] is None
    for x in o["categories"][1:]:
        assert client.delete(f"{E}/categories/{x['id']}", headers=ana).status_code == 204
    assert client.delete(f"{E}/categories/{o['categories'][0]['id']}", headers=ana).status_code == 400


def test_budget_and_currency_in_the_profile(client, auth):
    me = "/api/v1/auth/me"
    assert client.get(me, headers=auth).json()["currency"] == "EUR"
    r = client.put(me, headers=auth, json={"currency": "MXN", "monthly_budget_cents": 90000}).json()
    assert r["currency"] == "MXN" and r["monthly_budget_cents"] == 90000
    assert client.put(me, headers=auth, json={"monthly_budget_cents": None}).json()["monthly_budget_cents"] is None
    assert client.put(me, headers=auth, json={"currency": "euro"}).status_code == 422
    assert client.put(me, headers=auth, json={"monthly_budget_cents": 0}).status_code == 422


def test_notice_before_a_charge(client, auth, clock):
    R = f"{E}/recurring"
    add = lambda name, cents, day, **k: client.post(R, headers=auth, json={"name": name, "amount_cents": cents, "next_on": day, **k})
    add("Netflix", 1299, "2026-03-12")
    add("Sin aviso", 100, "2026-03-11", remind_days=None)
    add("Lejano", 100, "2026-03-25")

    def notices(*when):
        with SessionLocal() as db:
            user = db.query(User).one()
            out = [n for n in notify.gather(db, user, datetime(*when, tzinfo=timezone.utc)) if n["kind"] == "expense"]
            db.commit()
            return out

    assert notices(2026, 3, 10, 8, 59) == []
    n = notices(2026, 3, 10, 9, 0)
    assert [x["title"] for x in n] == ["Netflix: 12,99 €, en 2 días (12 mar)"]
    assert notify._message(n[0], timezone.utc)["notification"]["title"] == "Próximo cobro"
    assert notices(2026, 3, 10, 9, 1) == []  # una vez por cobro
    with SessionLocal() as db:  # si ningún dispositivo lo recibió, vuelve a tocar
        notify._unmark(db, n)
    assert len(notices(2026, 3, 11, 9, 0)) == 1

    # El cobro del mes siguiente avisa aunque no se haya abierto la pantalla de gastos; varios van en un solo aviso
    clock(2026, 4, 1)
    add("Luz", 5000, "2026-04-12"), add("Agua", 2000, "2026-04-11")
    n = notices(2026, 4, 10, 9, 0)
    assert [x["title"] for x in n] == ["3 cobros por 82,99 €: Agua, Netflix, Luz. El primero, mañana"]
    client.put(f"{R}/{n[0]['refs'][0]}", headers=auth, json={"is_paused": True})
    with SessionLocal() as db:
        notify._unmark(db, n)
        assert db.query(RecurringExpense).filter(RecurringExpense.reminded_for.isnot(None)).count() == 0
    assert notices(2026, 4, 10, 9, 5)[0]["title"].startswith("2 cobros por 62,99 €: Netflix, Luz")
