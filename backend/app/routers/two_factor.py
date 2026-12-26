"""Verificación en dos pasos: segundo paso del acceso con contraseña y su configuración."""
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from .. import schemas
from ..database import get_db
from ..deps import get_current_user
from ..models import RecoveryCode, User
from ..security import create_token_pair, user_from_token, verify_password
from ..services import ratelimit, two_factor

router = APIRouter()


class Code(BaseModel):
    code: str = Field(min_length=6, max_length=20)


class LoginCode(Code):
    mfa_token: str = Field(max_length=2000)


class SetupIn(BaseModel):
    password: str = Field(max_length=200)


class SetupOut(BaseModel):
    secret: str
    uri: str
    qr: str


class RecoveryOut(BaseModel):
    recovery_codes: list[str]


class StatusOut(BaseModel):
    enabled: bool
    recovery_left: int


@router.post("/login/2fa", response_model=schemas.Token)
def second_step(data: LoginCode, db: Session = Depends(get_db)):
    try:
        user = user_from_token(db, data.mfa_token, "mfa")
    except HTTPException:
        raise HTTPException(401, "Ha pasado demasiado tiempo. Vuelve a escribir tu contraseña.")
    if user.totp_enabled:
        two_factor.verify(db, user, data.code)
    user.last_login = datetime.now(timezone.utc)
    db.commit()
    return create_token_pair(user.id, user.hashed_password)


def _enabled(user: User) -> None:
    if not user.totp_enabled:
        raise HTTPException(409, "La verificación en dos pasos no está activada")


@router.get("/2fa", response_model=StatusOut)
def status(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    left = db.query(RecoveryCode).filter(RecoveryCode.user_id == user.id).count() if user.totp_enabled else 0
    return {"enabled": user.totp_enabled, "recovery_left": left}


@router.post("/2fa/setup", response_model=SetupOut)
def setup(data: SetupIn, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """Clave nueva para la app de códigos. No se pide al entrar hasta confirmarla en /2fa/enable."""
    if user.totp_enabled:
        raise HTTPException(409, "La verificación en dos pasos ya está activada")
    if not user.password_set:
        raise HTTPException(400, "Elige antes una contraseña: al entrar con Google no se piden códigos")
    # Con la contraseña: quien encuentre la sesión abierta no puede dejar fuera a su dueño
    key = f"2fa-setup:{user.id}"
    ratelimit.check(key, two_factor.MAX_ATTEMPTS, two_factor.WINDOW)
    if not verify_password(data.password, user.hashed_password):
        ratelimit.hit(key)
        raise HTTPException(400, "La contraseña no es correcta")
    ratelimit.clear(key)
    out = two_factor.start(user)
    db.commit()
    return out


@router.post("/2fa/enable", response_model=RecoveryOut)
def enable(data: Code, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    if user.totp_enabled or not user.totp_secret:
        raise HTTPException(409, "Empieza de nuevo la activación")
    two_factor.verify(db, user, data.code, recovery=False)
    user.totp_enabled = True
    codes = two_factor.new_recovery_codes(db, user)
    db.commit()
    return {"recovery_codes": codes}


@router.post("/2fa/recovery-codes", response_model=RecoveryOut)
def renew_codes(data: Code, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    _enabled(user)
    two_factor.verify(db, user, data.code)
    codes = two_factor.new_recovery_codes(db, user)
    db.commit()
    return {"recovery_codes": codes}


@router.post("/2fa/disable", status_code=204)
def disable(data: Code, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    _enabled(user)
    two_factor.verify(db, user, data.code)
    two_factor.disable(db, user)
    db.commit()
