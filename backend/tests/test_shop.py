import re
from pathlib import Path

from app.database import SessionLocal
from app.models import CoinEntry, User
from app.services import shop
from tests.conftest import make_user

G = "/api/v1/game"


def ok(r, code=200):
    assert r.status_code == code, r.text
    return r.json()


def give(name, amount):
    with SessionLocal() as db:
        db.add(CoinEntry(user_id=db.query(User).filter(User.username == name).one().id, amount=amount, reason="mission"))
        db.commit()


def test_buy_wear_and_take_off(client, auth):
    s = ok(client.get(f"{G}/shop", headers=auth))
    assert s["wearing"] == {"skin": None, "emblem": None, "frame": None} and s["coins"] == 0 and not any(i["owned"] for i in s["items"])
    assert client.post(f"{G}/shop/emblem-luna/buy", headers=auth).status_code == 409  # sin monedas
    give("ana", 200)
    s = ok(client.post(f"{G}/shop/emblem-luna/buy", headers=auth))
    assert s["coins"] == 160 and s["wearing"]["emblem"] == "emblem-luna"  # se lo pone al comprarlo
    s = ok(client.post(f"{G}/shop/skin-oceano/buy", headers=auth))
    assert s["coins"] == 80 and [i["id"] for i in s["items"] if i["owned"]] == ["skin-oceano", "emblem-luna"]
    assert client.post(f"{G}/shop/skin-oceano/buy", headers=auth).status_code == 409
    assert client.post(f"{G}/shop/frame-oro/buy", headers=auth).status_code == 409
    assert client.post(f"{G}/shop/nada/buy", headers=auth).status_code == 404
    assert ok(client.get(f"{G}/wallet", headers=auth))["coins"] == 80
    h = ok(client.get(f"{G}/coins/history", headers=auth))
    assert (h[0]["reason"], h[0]["amount"], h[0]["detail"]) == ("shop", -80, "Océano")
    assert client.delete(f"{G}/coins/{h[0]['id']}", headers=auth).status_code == 404  # no se devuelve

    me = ok(client.get("/api/v1/auth/me", headers=auth))
    assert (me["skin"], me["emblem"], me["frame"]) == ("skin-oceano", "emblem-luna", None)
    assert ok(client.put(f"{G}/shop/wearing", headers=auth, json={"kind": "skin", "item": None}))["wearing"]["skin"] is None
    assert ok(client.put(f"{G}/shop/wearing", headers=auth, json={"kind": "skin", "item": "skin-oceano"}))["wearing"]["skin"] == "skin-oceano"
    for body, code in (({"kind": "frame", "item": "frame-oro"}, 409), ({"kind": "frame", "item": "skin-oceano"}, 404), ({"kind": "otro"}, 422)):
        assert client.put(f"{G}/shop/wearing", headers=auth, json=body).status_code == code
    # Tampoco por la puerta de atrás
    client.put("/api/v1/auth/me", headers=auth, json={"frame": "frame-aurora"})
    assert ok(client.get("/api/v1/auth/me", headers=auth))["frame"] is None


def test_shown_to_project_members(client):
    ana, bea = make_user(client, "ana")[0], make_user(client, "bea")[0]
    give("bea", 500)
    ok(client.post(f"{G}/shop/frame-plata/buy", headers=bea))
    assert not any(i["owned"] for i in ok(client.get(f"{G}/shop", headers=ana))["items"])
    p = ok(client.post("/api/v1/projects", headers=ana, json={"name": "Común"}), 201)["id"]
    ok(client.post(f"/api/v1/projects/{p}/members", headers=ana, json={"identifier": "bea", "role": "editor"}), 201)
    assert [(m["username"], m["frame"]) for m in ok(client.get(f"/api/v1/projects/{p}/members", headers=ana))] == [("ana", None), ("bea", "frame-plata")]


def test_every_item_has_a_look():
    """Un artículo sin dibujo en la interfaz se compraría a ciegas."""
    src = Path(__file__).parents[2] / "frontend" / "src"
    if not src.exists():  # la imagen de Docker del backend no lleva la interfaz
        return
    look = (src / "app/core/cosmetics.ts").read_text()
    css = (src / "styles.scss").read_text()
    for item, x in shop.CATALOG.items():
        assert item.startswith(x.kind + "-") and f"'{item}'" in look
        if x.kind == "skin":
            assert len(re.findall(rf'data-skin="{item}"', css)) == 2, item  # claro y oscuro
