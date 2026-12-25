"""Registro de tiempo con fecha: lo que suma el cronómetro de las tareas y lo que se apunta a mano."""
from datetime import date, datetime, timezone
from typing import Optional

from sqlalchemy.orm import Session

from ..models import Task, TimeEntry, User
from .reminders import user_tz


def _aware(dt: datetime) -> datetime:
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def _project(task: Task) -> Optional[int]:
    return task.parent.project_id if task.parent_task_id and task.parent else task.project_id


def add(db: Session, user_id: int, task: Task, day: date, seconds: int, source: str) -> TimeEntry:
    e = TimeEntry(user_id=user_id, task_id=task.id, project_id=_project(task), title=task.title, tags="", day=day, seconds=seconds, source=source)
    db.add(e)
    return e


def stop_timer(db: Session, actor: User, task: Task, now: datetime) -> None:
    """Para el cronómetro: suma al total de la tarea y al día en que se puso en marcha."""
    if not task.timer_started_at:
        return
    started = _aware(task.timer_started_at)
    seconds = max(0, int((now - started).total_seconds()))
    who = (db.get(User, task.timer_user_id) if task.timer_user_id else None) or actor
    task.time_spent_seconds = (task.time_spent_seconds or 0) + seconds
    task.timer_started_at = task.timer_user_id = None
    if not seconds:
        return
    day = started.astimezone(user_tz(who)).date()
    # Parar y seguir varias veces en un día cuenta como un solo apunte
    same = db.query(TimeEntry).filter(TimeEntry.user_id == who.id, TimeEntry.task_id == task.id, TimeEntry.day == day, TimeEntry.source == "timer").first()
    if same:
        same.seconds += seconds
    else:
        add(db, who.id, task, day, seconds, "timer")


def correct(db: Session, user: User, task: Task, total: int, today: date) -> None:
    """El total de la tarea se ha corregido a mano: la diferencia se añade hoy, o se quita de lo último apuntado."""
    delta = total - (task.time_spent_seconds or 0)
    if delta > 0:
        add(db, user.id, task, today, delta, "manual")
    elif delta < 0:
        left = -delta
        for e in db.query(TimeEntry).filter(TimeEntry.user_id == user.id, TimeEntry.task_id == task.id).order_by(TimeEntry.day.desc(), TimeEntry.id.desc()):
            taken = min(left, e.seconds)
            e.seconds -= taken
            left -= taken
            if not e.seconds:
                db.delete(e)
            if not left:
                break
