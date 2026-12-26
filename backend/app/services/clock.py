from datetime import datetime, timedelta, timezone
from typing import Optional

OFFLINE_WINDOW = timedelta(days=30)


def marked_at(at: Optional[datetime]) -> datetime:
    """
    Cuándo se marcó algo. Lo marcado sin conexión llega después con su hora real; una hora futura
    (reloj del móvil adelantado) o demasiado antigua no es fiable y se usa la actual.
    """
    now = datetime.now(timezone.utc)
    if at is None:
        return now
    at = at.astimezone(timezone.utc) if at.tzinfo else at.replace(tzinfo=timezone.utc)
    return at if now - OFFLINE_WINDOW <= at <= now else now
