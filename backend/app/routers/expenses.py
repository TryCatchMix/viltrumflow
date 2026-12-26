"""Gastos sueltos y fijos, categorías y resumen del mes. Solo los ve su dueño."""
import calendar
from collections import defaultdict
from datetime import date, timedelta
from typing import List, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import func
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ..database import get_db
from ..deps import get_current_user
from ..models import Expense, ExpenseCategory, RecurringExpense, User
from ..services import expenses as svc

router = APIRouter()

MAX_CENTS = 1_000_000_000
MAX_CATEGORIES = 40
HISTORY_MONTHS = 12
DEFAULTS = [("Supermercado", "🛒"), ("Comer fuera", "🍽️"), ("Casa", "🏠"), ("Transporte", "🚗"), ("Suscripciones", "📺"),
            ("Salud", "💊"), ("Ocio", "🎉"), ("Ropa", "👕"), ("Otros", "📦")]
Period = Literal["weekly", "monthly", "bimonthly", "quarterly", "semiannual", "yearly"]


def _clean(v: Optional[str]) -> Optional[str]:
    return " ".join(v.split()) if v is not None else None


class ExpenseIn(BaseModel):
    amount_cents: int = Field(ge=1, le=MAX_CENTS)
    note: str = Field("", max_length=200)
    category_id: Optional[int] = None
    day: Optional[date] = None
    uid: Optional[str] = Field(None, min_length=8, max_length=40)
    _note = field_validator("note")(_clean)


class ExpensePatch(BaseModel):
    amount_cents: Optional[int] = Field(None, ge=1, le=MAX_CENTS)
    note: Optional[str] = Field(None, max_length=200)
    category_id: Optional[int] = None
    day: Optional[date] = None
    _note = field_validator("note")(_clean)


class RecurringIn(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    amount_cents: int = Field(ge=1, le=MAX_CENTS)
    category_id: Optional[int] = None
    period: Period = "monthly"
    next_on: date
    ends_on: Optional[date] = None
    remind_days: Optional[int] = Field(2, ge=1, le=30)

    @field_validator("name")
    @classmethod
    def _name(cls, v):
        v = _clean(v)
        if not v:
            raise ValueError("Escribe un nombre")
        return v


class RecurringPatch(BaseModel):
    name: Optional[str] = Field(None, min_length=1, max_length=100)
    amount_cents: Optional[int] = Field(None, ge=1, le=MAX_CENTS)
    category_id: Optional[int] = None
    period: Optional[Period] = None
    next_on: Optional[date] = None
    ends_on: Optional[date] = None
    remind_days: Optional[int] = Field(None, ge=1, le=30)
    is_paused: Optional[bool] = None


class CategoryIn(BaseModel):
    name: str = Field(min_length=1, max_length=40)
    emoji: str = Field("", max_length=16)

    @field_validator("name")
    @classmethod
    def _name(cls, v):
        v = _clean(v)
        if not v:
            raise ValueError("Escribe un nombre")
        return v


# ---------- Auxiliares ----------
def _categories(db: Session, user: User) -> List[ExpenseCategory]:
    def load():
        return db.query(ExpenseCategory).filter(ExpenseCategory.user_id == user.id).order_by(ExpenseCategory.id).all()
    rows = load()
    if not rows:  # primera vez que entra: se le dan unas de partida
        db.add_all([ExpenseCategory(user_id=user.id, name=n, emoji=e) for n, e in DEFAULTS])
        try:
            db.commit()
        except IntegrityError:  # otra petición a la vez ya las creó
            db.rollback()
        rows = load()
    return rows


def _check_category(db: Session, user: User, category_id: Optional[int]) -> None:
    if category_id is not None and not db.query(ExpenseCategory.id).filter(
            ExpenseCategory.id == category_id, ExpenseCategory.user_id == user.id).first():
        raise HTTPException(400, "Esa categoría ya no existe")


def _check_day(user: User, day: date) -> date:
    # Un día de margen: el dispositivo puede ir por delante de la zona horaria guardada en la cuenta
    if day > svc.local_today(user) + timedelta(days=1):
        raise HTTPException(400, "Para un gasto futuro que se repite, añádelo en «Gastos fijos»")
    if day.year < 2000:
        raise HTTPException(400, "La fecha no es válida")
    return day


def _own(db: Session, user: User, model, ref: int, missing: str):
    row = db.query(model).filter(model.id == ref, model.user_id == user.id).first()
    if not row:
        raise HTTPException(404, missing)
    return row


def _expense(e: Expense) -> dict:
    return {"id": e.id, "day": e.day.isoformat(), "amount_cents": e.amount_cents, "note": e.note, "category_id": e.category_id,
            "is_fixed": e.is_fixed, "recurring_id": e.recurring_id}


def _recurring(r: RecurringExpense) -> dict:
    return {
        "id": r.id, "name": r.name, "amount_cents": r.amount_cents, "category_id": r.category_id, "period": r.period,
        "next_on": r.next_on.isoformat(), "ends_on": r.ends_on.isoformat() if r.ends_on else None, "is_paused": r.is_paused,
        "remind_days": r.remind_days, "finished": svc.finished(r), "monthly_cents": svc.monthly_cents(r),
    }


def _category(c: ExpenseCategory) -> dict:
    return {"id": c.id, "name": c.name, "emoji": c.emoji}


def _month_end(first: date) -> date:
    return first.replace(day=calendar.monthrange(first.year, first.month)[1])


def _back(first: date, months: int) -> date:
    m = first.year * 12 + first.month - 1 - months
    return date(m // 12, m % 12 + 1, 1)


# ---------- Resumen del mes ----------
@router.get("")
def overview(month: Optional[str] = Query(None, pattern=r"^20\d\d-(0[1-9]|1[0-2])$"), user: User = Depends(get_current_user),
             db: Session = Depends(get_db)):
    today = svc.local_today(user)
    svc.settle(db, user, today)
    this_month = today.replace(day=1)
    first = date.fromisoformat(f"{month}-01") if month else this_month
    if first > this_month:
        first = this_month
    current, last = first == this_month, _month_end(first)

    # Con el mes a medias se compara con el anterior hasta el mismo día; si no, siempre parecería que se gasta menos
    prev = _back(first, 1)
    prev_until = min(_month_end(prev), prev.replace(day=min(today.day, _month_end(prev).day))) if current else _month_end(prev)

    window = first if first < _back(this_month, HISTORY_MONTHS - 1) else this_month  # último mes del gráfico
    since = min(_back(window, HISTORY_MONTHS - 1), prev)
    by_month = defaultdict(lambda: {"fixed_cents": 0, "daily_cents": 0})
    previous = 0
    for day, cents, fixed in db.query(Expense.day, Expense.amount_cents, Expense.is_fixed).filter(
            Expense.user_id == user.id, Expense.day >= since, Expense.day <= max(_month_end(window), today + timedelta(days=1))):
        by_month[day.replace(day=1)]["fixed_cents" if fixed else "daily_cents"] += cents
        if prev <= day <= prev_until:
            previous += cents

    rows = db.query(Expense).filter(Expense.user_id == user.id, Expense.day >= first, Expense.day <= last)\
        .order_by(Expense.day.desc(), Expense.id.desc()).all()
    per_category = defaultdict(int)
    for e in rows:
        per_category[e.category_id] += e.amount_cents
    categories = _categories(db, user)

    pending = []
    if current:
        for r in db.query(RecurringExpense).filter(RecurringExpense.user_id == user.id):
            pending += [{"recurring_id": r.id, "name": r.name, "day": d.isoformat(), "amount_cents": r.amount_cents,
                         "category_id": r.category_id} for d in svc.upcoming(r, last)]
        pending.sort(key=lambda p: (p["day"], p["name"]))

    # Lo apuntado antes sirve para completar el siguiente: mismo concepto, misma categoría
    known, seen = [], set()
    for note, category_id in db.query(Expense.note, Expense.category_id).filter(
            Expense.user_id == user.id, Expense.is_fixed.is_(False), Expense.note != "").order_by(Expense.id.desc()).limit(400):
        if note.lower() not in seen:
            seen.add(note.lower())
            known.append({"note": note, "category_id": category_id})
    first_day = db.query(func.min(Expense.day)).filter(Expense.user_id == user.id).scalar()

    fixed = sum(e.amount_cents for e in rows if e.is_fixed)
    total = sum(e.amount_cents for e in rows)
    return {
        "month": first.isoformat()[:7], "today": today.isoformat(), "is_current": current,
        "first_month": (first_day or today).isoformat()[:7],
        "total_cents": total, "fixed_cents": fixed, "daily_cents": total - fixed,
        "previous_cents": previous, "previous_until": prev_until.isoformat(),
        "upcoming_cents": sum(p["amount_cents"] for p in pending), "upcoming": pending,
        "by_category": sorted(({"category_id": k, "total_cents": v} for k, v in per_category.items()), key=lambda c: -c["total_cents"]),
        "history": [{"month": m.isoformat()[:7], **by_month[m]} for m in (_back(window, i) for i in range(HISTORY_MONTHS - 1, -1, -1))],
        "categories": [_category(c) for c in categories], "known": known[:80],
        "expenses": [_expense(e) for e in rows],
    }


@router.post("", status_code=201)
def create(data: ExpenseIn, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    def sent():
        return db.query(Expense).filter(Expense.user_id == user.id, Expense.uid == data.uid).first() if data.uid else None
    if existing := sent():
        return _expense(existing)
    _check_category(db, user, data.category_id)
    e = Expense(user_id=user.id, day=_check_day(user, data.day or svc.local_today(user)), amount_cents=data.amount_cents,
                note=data.note, category_id=data.category_id, uid=data.uid)
    db.add(e)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        if existing := sent():
            return _expense(existing)
        raise
    return _expense(e)


# ---------- Gastos fijos ----------
@router.get("/recurring")
def recurring(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    svc.settle(db, user)
    rows = db.query(RecurringExpense).filter(RecurringExpense.user_id == user.id).order_by(RecurringExpense.next_on, RecurringExpense.name).all()
    rows.sort(key=lambda r: (svc.finished(r), r.is_paused))
    active = [r for r in rows if not r.is_paused and not svc.finished(r)]
    per_year = {"weekly": 52, **{p: 12 // m for p, m in svc.MONTHS.items()}}
    return {
        "items": [_recurring(r) for r in rows],
        "monthly_cents": sum(svc.monthly_cents(r) for r in active),
        "yearly_cents": sum(r.amount_cents * per_year[r.period] for r in active),
    }


def _schedule(r: RecurringExpense, anchor: date, today: date) -> None:
    """Fija el calendario de cobros. Los de este mes que ya hayan pasado se anotan; los de meses anteriores, no."""
    r.anchor_on = anchor
    r.next_on = svc.first_from(anchor, r.period, max(anchor, today.replace(day=1)))


def _check_dates(user: User, next_on: date, ends_on: Optional[date]) -> None:
    today = svc.local_today(user)
    if not (today - timedelta(days=3660) <= next_on <= today + timedelta(days=3660)):
        raise HTTPException(400, "La fecha del cobro no es válida")
    if ends_on and ends_on < next_on:
        raise HTTPException(400, "La fecha del último cobro no puede ser anterior a la del próximo")


@router.post("/recurring", status_code=201)
def create_recurring(data: RecurringIn, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    _check_category(db, user, data.category_id)
    _check_dates(user, data.next_on, data.ends_on)
    r = RecurringExpense(user_id=user.id, **data.model_dump(exclude={"next_on"}))
    _schedule(r, data.next_on, svc.local_today(user))
    db.add(r)
    db.commit()
    svc.settle(db, user)
    return _recurring(r)


@router.put("/recurring/{recurring_id}")
def update_recurring(recurring_id: int, data: RecurringPatch, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """Los cambios valen para los próximos cobros; los ya anotados se quedan como estaban."""
    svc.settle(db, user)
    r = _own(db, user, RecurringExpense, recurring_id, "Ese gasto fijo ya no existe")
    values = data.model_dump(exclude_unset=True)
    today = svc.local_today(user)
    if "category_id" in values:
        _check_category(db, user, values["category_id"])
    next_on, period = values.pop("next_on", None), values.pop("period", None)
    if "ends_on" in values or next_on:
        _check_dates(user, next_on or r.next_on, values.get("ends_on", r.ends_on))
    resumed = r.is_paused and values.get("is_paused") is False
    for k, v in values.items():
        if v is None and k not in ("category_id", "ends_on", "remind_days"):
            continue
        setattr(r, k, " ".join(v.split()) or r.name if k == "name" else v)
    if (next_on and next_on != r.next_on) or (period and period != r.period):
        r.period = period or r.period
        _schedule(r, next_on or r.next_on, today)
    if resumed and r.next_on < today:  # lo que habría vencido durante la pausa no se cobró
        r.next_on = svc.first_from(r.anchor_on, r.period, today)
    db.commit()
    svc.settle(db, user)
    return _recurring(r)


@router.delete("/recurring/{recurring_id}", status_code=204)
def delete_recurring(recurring_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """Deja de anotarse. Los cobros ya anotados se conservan."""
    db.delete(_own(db, user, RecurringExpense, recurring_id, "Ese gasto fijo ya no existe"))
    db.commit()


# ---------- Categorías ----------
def _check_name(db: Session, user: User, name: str, but: Optional[int] = None) -> None:
    if any(c.name.lower() == name.lower() and c.id != but for c in _categories(db, user)):
        raise HTTPException(409, "Ya tienes una categoría con ese nombre")


@router.post("/categories", status_code=201)
def create_category(data: CategoryIn, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    _check_name(db, user, data.name)
    if len(_categories(db, user)) >= MAX_CATEGORIES:
        raise HTTPException(400, f"Puedes tener {MAX_CATEGORIES} categorías como máximo")
    c = ExpenseCategory(user_id=user.id, name=data.name, emoji=data.emoji.strip())
    db.add(c)
    db.commit()
    return _category(c)


@router.put("/categories/{category_id}")
def update_category(category_id: int, data: CategoryIn, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    c = _own(db, user, ExpenseCategory, category_id, "Esa categoría ya no existe")
    _check_name(db, user, data.name, c.id)
    c.name, c.emoji = data.name, data.emoji.strip()
    db.commit()
    return _category(c)


@router.delete("/categories/{category_id}", status_code=204)
def delete_category(category_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """Sus gastos no se borran: quedan sin categoría."""
    c = _own(db, user, ExpenseCategory, category_id, "Esa categoría ya no existe")
    if db.query(ExpenseCategory.id).filter(ExpenseCategory.user_id == user.id).count() == 1:
        raise HTTPException(400, "Tiene que quedar al menos una categoría")
    db.delete(c)
    db.commit()


# ---------- Un gasto (al final: su ruta casaría con las anteriores) ----------
@router.put("/{expense_id}")
def update(expense_id: int, data: ExpensePatch, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    e = _own(db, user, Expense, expense_id, "Ese gasto ya no existe")
    values = data.model_dump(exclude_unset=True)
    if "category_id" in values:
        _check_category(db, user, values["category_id"])
    if values.get("day"):
        _check_day(user, values["day"])
    for k, v in values.items():
        if v is not None or k == "category_id":
            setattr(e, k, v)
    db.commit()
    return _expense(e)


@router.delete("/{expense_id}", status_code=204)
def delete(expense_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    db.delete(_own(db, user, Expense, expense_id, "Ese gasto ya no existe"))
    db.commit()
