"""
Verificación en dos pasos con una app de códigos (TOTP, RFC 6238) y códigos de recuperación.

El secreto se guarda cifrado con SECRET_KEY. Los códigos de recuperación, como huella que no depende de
ella: si esa clave cambia, los de la app dejan de valer pero con uno de recuperación se sigue entrando.
"""
import base64
import hashlib
import hmac
import secrets
import struct
import time
from datetime import datetime, timedelta, timezone
from typing import List, Optional
from urllib.parse import quote, urlencode

import segno
from fastapi import HTTPException
from sqlalchemy.orm import Session

from ..models import RecoveryCode, User
from ..security import decrypt, encrypt, spend_token
from . import ratelimit

STEP = 30
RECOVERY_CODES = 10
MAX_ATTEMPTS, WINDOW = 6, 15 * 60
ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789"  # sin los que se confunden: i, l, o, 0, 1


def new_secret() -> str:
    return base64.b32encode(secrets.token_bytes(20)).decode()


def code_at(secret: str, step: int) -> str:
    digest = hmac.new(base64.b32decode(secret), struct.pack(">Q", step), hashlib.sha1).digest()
    at = digest[-1] & 15
    return f"{(struct.unpack('>I', digest[at:at + 4])[0] & 0x7FFFFFFF) % 1_000_000:06d}"


def matching_step(secret: str, code: str) -> Optional[int]:
    """Intervalo al que corresponde el código. Admite uno de margen a cada lado por si el reloj va desajustado."""
    now = int(time.time()) // STEP
    return next((s for s in (now, now - 1, now + 1) if hmac.compare_digest(code_at(secret, s), code)), None)


def setup_data(user: User, secret: str) -> dict:
    uri = f"otpauth://totp/{quote('ViltrumFlow:' + user.username)}?" + urlencode({"secret": secret, "issuer": "ViltrumFlow"})
    qr = segno.make(uri, error="m").svg_data_uri(scale=4, border=3, dark="#000", light="#fff")
    return {"secret": secret, "uri": uri, "qr": qr}


def _hash(code: str) -> str:
    return hashlib.sha256(code.encode()).hexdigest()


def new_recovery_codes(db: Session, user: User) -> List[str]:
    """Sustituye los códigos de recuperación. Solo se ven ahora: en la base de datos queda su huella."""
    db.query(RecoveryCode).filter(RecoveryCode.user_id == user.id).delete()
    codes = ["".join(secrets.choice(ALPHABET) for _ in range(10)) for _ in range(RECOVERY_CODES)]
    db.add_all(RecoveryCode(user_id=user.id, code_hash=_hash(c)) for c in codes)
    return [f"{c[:5]}-{c[5:]}" for c in codes]


def _accepts(db: Session, user: User, code: str) -> bool:
    code = "".join(ch for ch in code.lower() if ch.isalnum())
    if len(code) == 6 and code.isascii() and code.isdigit():
        secret = decrypt(user.totp_secret)
        step = matching_step(secret, code) if secret else None
        # Cada código vale una sola vez: quien lo vea por encima del hombro no puede repetirlo
        return step is not None and spend_token(db, {
            "jti": f"totp:{user.id}:{step}", "exp": (datetime.now(timezone.utc) + timedelta(seconds=STEP * 4)).timestamp()})
    used = db.query(RecoveryCode).filter(RecoveryCode.user_id == user.id, RecoveryCode.code_hash == _hash(code)).delete()
    db.commit()
    return used == 1


def verify(db: Session, user: User, code: str, recovery: bool = True) -> None:
    """400 si el código no vale; 429 tras varios fallos seguidos, vengan de donde vengan."""
    key = f"2fa:{user.id}"
    ratelimit.check(key, MAX_ATTEMPTS, WINDOW)
    if (not recovery and len(code.replace(" ", "")) != 6) or not _accepts(db, user, code):
        ratelimit.hit(key)
        raise HTTPException(400, "El código no es correcto o ya se ha usado")
    ratelimit.clear(key)


def start(user: User) -> dict:
    secret = new_secret()
    user.totp_secret, user.totp_enabled = encrypt(secret), False
    return setup_data(user, secret)


def disable(db: Session, user: User) -> None:
    user.totp_secret, user.totp_enabled = None, False
    db.query(RecoveryCode).filter(RecoveryCode.user_id == user.id).delete()
