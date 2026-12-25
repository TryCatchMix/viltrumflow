"""Dependencias entre tareas de un proyecto: qué bloquea a qué, y fechas que respetan ese orden."""
from datetime import date, timedelta, timezone
from typing import Dict, List, Optional

from fastapi import HTTPException
from sqlalchemy.orm import Session

from ..models import Status, Task

OPEN = (Status.TODO, Status.IN_PROGRESS, Status.REVIEW)
MAX_BLOCKERS = 50


def task_day(task: Task, tz) -> Optional[date]:
    """Día en que vence, para su dueño: las de día completo se guardan a medianoche UTC."""
    if not task.due_date:
        return None
    due = task.due_date if task.due_date.tzinfo else task.due_date.replace(tzinfo=timezone.utc)
    return due.date() if task.all_day else due.astimezone(tz).date()


def live(tasks: List[Task], project_id: Optional[int]) -> List[Task]:
    """Sin las de la papelera: si se restauran, la dependencia vuelve."""
    return [t for t in tasks if t.deleted_at is None and t.project_id == project_id]


def open_blockers(task: Task) -> List[Task]:
    return [b for b in live(task.blockers, task.project_id) if b.status in OPEN]


def freed_by(task: Task) -> List[Task]:
    """Tareas que esperaban a esta, recién completada, y ya no esperan a ninguna otra."""
    return [d for d in live(task.dependents, task.project_id) if d.status in OPEN and not open_blockers(d)]


def _depends_on(start: Task, target_id: int) -> bool:
    seen, todo = set(), [start]
    while todo:
        t = todo.pop()
        if t.id == target_id:
            return True
        if t.id not in seen:
            seen.add(t.id)
            todo += t.blockers
    return False


def set_blockers(db: Session, task: Task, ids: List[int]) -> None:
    ids = list(dict.fromkeys(ids))
    kept = [b for b in task.blockers if b.deleted_at is not None and b.id not in ids]
    if ids and task.parent_task_id is not None:
        raise HTTPException(400, "Una subtarea no puede depender de otras tareas")
    if ids and task.project_id is None:
        raise HTTPException(400, "Solo las tareas de un proyecto pueden depender de otras")
    rows: Dict[int, Task] = {t.id: t for t in db.query(Task).filter(Task.id.in_(ids or [-1]))}
    for i in ids:
        b = rows.get(i)
        if not b or b.deleted_at is not None or b.parent_task_id is not None or b.project_id != task.project_id:
            raise HTTPException(400, "Solo puede depender de tareas del mismo proyecto")
        if task.id is not None and _depends_on(b, task.id):
            raise HTTPException(400, f"No puede depender de «{b.title}»: esa tarea ya está esperando a esta" if b.id != task.id
                                else "Una tarea no puede depender de sí misma")
    task.blockers = kept + [rows[i] for i in ids]


def clear(task: Task) -> None:
    """Al cambiar de proyecto, los enlaces con las tareas del anterior dejan de tener sentido."""
    task.blockers, task.dependents = [], []


def reschedule(tasks: List[Task], tz) -> List[Task]:
    """
    Retrasa lo justo las tareas pendientes que empiezan antes de que acabe la que esperan, en cadena y conservando
    su duración. Nunca adelanta nada. Devuelve las que ha movido.
    """
    order, state = [], {}
    by_id = {t.id: t for t in tasks if t.status in OPEN}

    def blockers(t: Task):
        return [b for b in t.blockers if b.id in by_id]

    for root in by_id.values():  # en profundidad, sin recursión: una cadena puede ser larga
        todo = [(root, False)]
        while todo:
            t, done = todo.pop()
            if done:
                order.append(t)
            elif t.id not in state:
                state[t.id] = True
                todo.append((t, True))
                todo += [(b, False) for b in blockers(t)]
    moved = []
    for t in order:
        day = task_day(t, tz)
        ends = [d for d in (task_day(b, tz) for b in blockers(t)) if d]
        if not day or not ends:
            continue
        delta = (max(ends) - min(t.start_date or day, day)).days
        if delta > 0:
            shift(t, delta)
            moved.append(t)
    return moved


def shift(t: Task, days: int) -> None:
    t.due_date += timedelta(days=days)
    if t.start_date:
        t.start_date += timedelta(days=days)
    t.reminder_sent_at = t.reminder_emailed_at = t.snoozed_until = None
