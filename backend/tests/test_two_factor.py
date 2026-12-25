import time

import pytest

from app import disable_2fa
from app.database import SessionLocal
from app.models import RecoveryCode, User
from app.services import two_factor
from tests.conftest import make_user

A = "/api/v1/auth"
PASS = "Secreta123"


@pytest.fixture
def clock(monkeypatch):
    """Reloj que solo avanza cuando la prueba lo dice."""
    now = [time.time()]
    monkeypatch.setattr(two_factor.time, "time", lambda: now[0])
    return now


def ok(r, code=200):
    assert r.status_code == code, r.text
    return r.json() if code != 204 else None


def code(secret, clock, offset=0):
    return two_factor.code_at(secret, int(clock[0]) // 30 + offset)


def enable(client, auth, clock):
    secret = ok(client.post(f"{A}/2fa/setup", headers=auth, json={"password": PASS}))["secret"]
    codes = ok(client.post(f"{A}/2fa/enable", headers=auth, json={"code": code(secret, clock)}))["recovery_codes"]
    clock[0] += 30
    return secret, codes


def first(client, name="ana"):
    return ok(client.post(f"{A}/login", data={"username": name, "password": PASS}))


def second(client, mfa, c):
    return client.post(f"{A}/login/2fa", json={"mfa_token": mfa, "code": c})


def test_codes_match_the_standard():
    """Vectores de la RFC 6238 (los seis últimos dígitos)."""
    secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"
    for t, expected in ((59, "287082"), (1111111109, "081804"), (1111111111, "050471"), (1234567890, "005924"), (2000000000, "279037"), (20000000000, "353130")):
        assert two_factor.code_at(secret, t // 30) == expected


def test_enable_and_sign_in(client, auth, clock):
    assert "access_token" in first(client)  # opcional: sin activarla, nada cambia
    assert client.post(f"{A}/2fa/setup", headers=auth, json={"password": "otra"}).status_code == 400
    s = ok(client.post(f"{A}/2fa/setup", headers=auth, json={"password": PASS}))
    assert s["qr"].startswith("data:image/svg+xml") and s["uri"].startswith("otpauth://totp/ViltrumFlow%3Aana?secret=" + s["secret"])
    assert "access_token" in first(client)  # sin confirmar aún no se pide
    assert client.post(f"{A}/2fa/enable", headers=auth, json={"code": code(s["secret"], clock, 5)}).status_code == 400
    used = code(s["secret"], clock)
    codes = ok(client.post(f"{A}/2fa/enable", headers=auth, json={"code": used}))["recovery_codes"]
    assert len(set(codes)) == 10 and ok(client.get(f"{A}/2fa", headers=auth)) == {"enabled": True, "recovery_left": 10}
    with SessionLocal() as db:
        u = db.query(User).one()
        assert s["secret"] not in u.totp_secret and not {c.code_hash for c in db.query(RecoveryCode)} & set(codes)
    assert client.post(f"{A}/2fa/setup", headers=auth, json={"password": PASS}).status_code == 409

    r = first(client)
    assert list(r) == ["mfa_token"]
    # El vale del primer paso no abre nada por sí mismo, ni un token de sesión sirve de vale
    assert client.get(f"{A}/me", headers={"Authorization": f"Bearer {r['mfa_token']}"}).status_code == 401
    assert client.post(f"{A}/refresh", json={"refresh_token": r["mfa_token"]}).status_code == 401
    assert second(client, auth["Authorization"][7:], code(s["secret"], clock, 1)).status_code == 401
    assert second(client, r["mfa_token"], used).status_code == 400  # ya usado al activarla
    clock[0] += 30
    now = code(s["secret"], clock)
    t = ok(second(client, r["mfa_token"], f"{now[:3]} {now[3:]}"))
    assert ok(client.get(f"{A}/me", headers={"Authorization": f"Bearer {t['access_token']}"}))["username"] == "ana"
    assert second(client, r["mfa_token"], now).status_code == 400


def test_recovery_codes_work_once_and_survive_a_key_change(client, auth, clock, monkeypatch):
    secret, codes = enable(client, auth, clock)
    ok(second(client, first(client)["mfa_token"], codes[0].upper()))
    assert second(client, first(client)["mfa_token"], codes[0]).status_code == 400
    assert ok(client.get(f"{A}/2fa", headers=auth))["recovery_left"] == 9
    fresh = ok(client.post(f"{A}/2fa/recovery-codes", headers=auth, json={"code": code(secret, clock)}))["recovery_codes"]
    assert second(client, first(client)["mfa_token"], codes[1]).status_code == 400

    monkeypatch.setattr("app.security.settings.SECRET_KEY", "otra-clave-del-servidor-de-mas-de-32-caracteres")
    clock[0] += 30
    mfa = first(client)["mfa_token"]
    assert second(client, mfa, code(secret, clock)).status_code == 400
    t = ok(second(client, mfa, fresh[0]))
    ok(client.post(f"{A}/2fa/disable", headers={"Authorization": f"Bearer {t['access_token']}"}, json={"code": fresh[1]}), 204)
    assert "access_token" in first(client)


def test_guessing_is_limited(client, auth, clock):
    secret, codes = enable(client, auth, clock)
    mfa = first(client)["mfa_token"]
    for _ in range(two_factor.MAX_ATTEMPTS):
        assert second(client, mfa, "000000" if code(secret, clock) != "000000" else "111111").status_code == 400
    assert second(client, first(client)["mfa_token"], code(secret, clock)).status_code == 429
    assert client.post(f"{A}/2fa/disable", headers=auth, json={"code": codes[0]}).status_code == 429


def test_password_change_voids_the_first_step(client, auth, clock):
    secret, _ = enable(client, auth, clock)
    mfa = first(client)["mfa_token"]
    ok(client.post(f"{A}/change-password", headers=auth, json={"current_password": PASS, "new_password": PASS + "4"}))
    assert second(client, mfa, code(secret, clock)).status_code == 401


def test_disable_and_rescue(client, auth, clock, capsys):
    secret, _ = enable(client, auth, clock)
    other = make_user(client, "bea")[0]
    assert ok(client.get(f"{A}/2fa", headers=other)) == {"enabled": False, "recovery_left": 0}
    assert client.post(f"{A}/2fa/disable", headers=other, json={"code": "123456"}).status_code == 409
    assert client.post(f"{A}/2fa/disable", headers=auth, json={"code": code(secret, clock, 9)}).status_code == 400
    ok(client.post(f"{A}/2fa/disable", headers=auth, json={"code": code(secret, clock)}), 204)
    assert "access_token" in first(client)
    clock[0] += 60
    enable(client, auth, clock)
    assert disable_2fa.main("ANA@example.com") == 0 and disable_2fa.main("nadie") == 1
    assert "access_token" in first(client)
    with SessionLocal() as db:
        assert db.query(RecoveryCode).count() == 0


def test_google_only_accounts_choose_a_password_first(client, auth, clock):
    with SessionLocal() as db:
        db.query(User).update({"password_set": False})
        db.commit()
    assert client.post(f"{A}/2fa/setup", headers=auth, json={"password": PASS}).status_code == 400
