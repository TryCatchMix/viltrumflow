"""Cumpleaños y contacto con personas: cálculos de fechas y texto de los avisos."""
import calendar
from datetime import date, timedelta
from typing import List, Optional

from sqlalchemy.orm import Session

from ..models import Contact, User
from .expenses import SHORT_MONTHS


def birthday_in(c: Contact, year: int) -> date:
    """Quien nació un 29 de febrero lo celebra el 28 los años que no son bisiestos."""
    return date(year, c.birth_month, min(c.birth_day, calendar.monthrange(year, c.birth_month)[1]))


def next_birthday(c: Contact, today: date) -> Optional[date]:
    if not c.birth_month or not c.birth_day:
        return None
    this_year = birthday_in(c, today.year)
    return this_year if this_year >= today else birthday_in(c, today.year + 1)


def age_on(c: Contact, day: date) -> Optional[int]:
    return day.year - c.birth_year if c.birth_year and day.year > c.birth_year else None


def talk_due_on(c: Contact) -> Optional[date]:
    start = c.last_talk_on or c.every_since
    return start + timedelta(days=c.every_days) if c.every_days and start else None


def talk_due(c: Contact, today: date) -> bool:
    due = talk_due_on(c)
    return bool(due and due <= today)


def birthdays_on(db: Session, user: User, day: date) -> List[str]:
    rows = db.query(Contact).filter(Contact.user_id == user.id, Contact.birth_month.isnot(None)).order_by(Contact.name)
    return [c.name for c in rows if next_birthday(c, day) == day]


def join(names: List[str], limit: int = 3) -> str:
    if len(names) > limit:
        return f"{', '.join(names[:limit])} y {len(names) - limit} más"
    return " y ".join(filter(None, [", ".join(names[:-1]), names[-1]]))


def ago(days: int) -> str:
    """«3 semanas», «2 meses», «1 año»"""
    for size, one, many in ((365, "año", "años"), (30, "mes", "meses"), (7, "semana", "semanas")):
        if days >= size:
            n = days // size
            return f"{n} {one if n == 1 else many}"
    return f"{days} {'día' if days == 1 else 'días'}"


def birthday_text(c: Contact, day: date, today: date) -> str:
    age = age_on(c, day)
    years = f"{age} {'año' if age == 1 else 'años'}" if age else ""
    n = (day - today).days
    if n == 0:
        return f"Hoy es el cumpleaños de {c.name}" + (f": cumple {years}" if years else "")
    when = "mañana" if n == 1 else f"en {n} días"
    text = f"{c.name} cumple {years or 'años'} {when} ({day.day} {SHORT_MONTHS[day.month - 1]})"
    ideas = [g.text for g in c.gifts if not g.given_on]
    return f"{text}. Ideas: {', '.join(ideas[:3])}" if ideas else text


def talk_text(due: List[Contact], today: date) -> str:
    if len(due) > 1:
        return f"Toca hablar con {join([c.name for c in due])}"
    c = due[0]
    if c.last_talk_on:
        return f"Hace {ago((today - c.last_talk_on).days)} que no hablas con {c.name}"
    return f"Toca hablar con {c.name}"
