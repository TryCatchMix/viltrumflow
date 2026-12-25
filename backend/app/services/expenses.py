"""Gastos fijos: calendario de cobros, anotación automática y texto de los avisos."""
import calendar
from datetime import date, datetime, timedelta, timezone
from typing import List, Optional

from sqlalchemy.orm import Session

from ..models import Expense, RecurringExpense, User
from .reminders import user_tz

MONTHS = {"monthly": 1, "bimonthly": 2, "quarterly": 3, "semiannual": 6, "yearly": 12}
SYMBOLS = {"EUR": "€", "USD": "$", "GBP": "£", "MXN": "$", "ARS": "$", "COP": "$", "CLP": "$", "PEN": "S/", "UYU": "$", "CHF": "CHF"}
SHORT_MONTHS = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sept", "oct", "nov", "dic"]


def local_today(user: User) -> date:
    return datetime.now(timezone.utc).astimezone(user_tz(user)).date()


def money(cents: int, currency: str) -> str:
    whole, dec = divmod(cents, 100)
    text = f"{whole:,}".replace(",", ".") + (f",{dec:02d}" if dec else "")
    return f"{text} {SYMBOLS.get(currency, currency)}"


def occurrence(anchor: date, period: str, n: int) -> date:
    """Cobro número `n` desde el de referencia. El 31 pasa al último día en los meses cortos y vuelve al 31 después."""
    if period == "weekly":
        return anchor + timedelta(days=7 * n)
    m = anchor.month - 1 + MONTHS[period] * n
    year, month = anchor.year + m // 12, m % 12 + 1
    return date(year, month, min(anchor.day, calendar.monthrange(year, month)[1]))


def first_from(anchor: date, period: str, day: date) -> date:
    """Primer cobro en `day` o después."""
    n = max(0, (day - anchor).days // (7 if period == "weekly" else 31 * MONTHS[period]) - 1)
    while occurrence(anchor, period, n) < day:
        n += 1
    return occurrence(anchor, period, n)


def finished(r: RecurringExpense) -> bool:
    return bool(r.ends_on and r.next_on > r.ends_on)


def monthly_cents(r: RecurringExpense) -> int:
    """Lo que supone al mes de media, para poder comparar un recibo anual con uno mensual."""
    return round(r.amount_cents * 52 / 12) if r.period == "weekly" else round(r.amount_cents / MONTHS[r.period])


def upcoming(r: RecurringExpense, until: date) -> List[date]:
    """Cobros aún sin anotar hasta `until` incluido."""
    out: List[date] = []
    d = r.next_on
    while not r.is_paused and d <= until and not (r.ends_on and d > r.ends_on):
        out.append(d)
        d = first_from(r.anchor_on, r.period, d + timedelta(days=1))
    return out


def settle(db: Session, user: User, today: Optional[date] = None) -> int:
    """Anota como gasto cada cobro fijo cuyo día ya ha llegado."""
    today = today or local_today(user)
    due = RecurringExpense.user_id == user.id, RecurringExpense.is_paused.is_(False), RecurringExpense.next_on <= today
    if not db.query(RecurringExpense.id).filter(*due).first():
        return 0
    posted = 0
    # La fila se bloquea para que dos peticiones a la vez no anoten el mismo cobro dos veces
    for r in db.query(RecurringExpense).filter(*due).order_by(RecurringExpense.id).with_for_update().populate_existing():
        for day in upcoming(r, today):
            if not db.query(Expense.id).filter(Expense.recurring_id == r.id, Expense.day == day).first():
                db.add(Expense(user_id=user.id, day=day, amount_cents=r.amount_cents, category_id=r.category_id, note=r.name,
                               is_fixed=True, recurring_id=r.id))
                posted += 1
        r.next_on = first_from(r.anchor_on, r.period, today + timedelta(days=1))
    db.commit()
    return posted


# ---------- Avisos ----------
def to_remind(db: Session, user: User, today: date) -> List[RecurringExpense]:
    rows = db.query(RecurringExpense).filter(
        RecurringExpense.user_id == user.id, RecurringExpense.is_paused.is_(False), RecurringExpense.remind_days.isnot(None),
        RecurringExpense.next_on > today,
    ).order_by(RecurringExpense.next_on, RecurringExpense.id).all()
    return [r for r in rows if not finished(r) and r.reminded_for != r.next_on and (r.next_on - today).days <= r.remind_days]


def _when(day: date, today: date) -> str:
    n = (day - today).days
    return "mañana" if n == 1 else f"en {n} días ({day.day} {SHORT_MONTHS[day.month - 1]})"


def reminder_text(due: List[RecurringExpense], user: User, today: date) -> str:
    if len(due) == 1:
        return f"{due[0].name}: {money(due[0].amount_cents, user.currency)}, {_when(due[0].next_on, today)}"
    names = ", ".join(r.name for r in due[:3]) + (f" y {len(due) - 3} más" if len(due) > 3 else "")
    total = money(sum(r.amount_cents for r in due), user.currency)
    return f"{len(due)} cobros por {total}: {names}. El primero, {_when(due[0].next_on, today)}"
