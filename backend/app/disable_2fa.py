"""Rescate para quien administra el servidor: python -m app.disable_2fa <usuario o email>"""
import sys

from sqlalchemy import func, or_

from .database import SessionLocal
from .models import User
from .services import two_factor


def main(ident: str) -> int:
    with SessionLocal() as db:
        ident = ident.strip().lower()
        user = db.query(User).filter(or_(func.lower(User.username) == ident, func.lower(User.email) == ident)).first()
        if not user:
            print(f"No hay ninguna cuenta «{ident}»")
            return 1
        two_factor.disable(db, user)
        db.commit()
        print(f"Verificación en dos pasos desactivada para {user.username}")
        return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1]) if len(sys.argv) == 2 else __doc__)
