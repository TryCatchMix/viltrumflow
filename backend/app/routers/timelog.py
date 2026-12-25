"""Informe de tiempo: bloques de concentración, cronómetro y horas apuntadas a mano, por fechas, proyecto, etiqueta y tarea."""
import csv
import io
from collections import defaultdict
from datetime import date, datetime, time, timedelta, timezone
from typing import Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import Response
from pydantic import BaseModel, Field, field_validator
from sqlalchemy.orm import Session, selectinload

from ..database import get_db
from ..deps import get_current_user
from ..models import PomodoroSession, Project, Task, TimeEntry, User
from ..services import access
from ..services.expenses import local_today
from ..services.reminders import user_tz
from .tasks import _tags as clean_tags

router = APIRouter()

SOURCES = {"pomodoro": "Concentración", "timer": "Cronómetro", "manual": "A mano"}
MAX_DAYS = 366


class EntryIn(BaseModel):
    day: date
    seconds: int = Field(ge=60, le=86_400)
    title: str = Field("", max_length=200)
    task_id: Optional[int] = None  # con tarea, el nombre, el proyecto y las etiquetas son los suyos
    project_id: Optional[int] = None
    tags: List[str] = Field([], max_length=20)

    @field_validator("title")
    @classmethod
    def _title(cls, v):
        return " ".join(v.split())


# ---------- Lectura ----------
def _collect(db: Session, user: User, start: date, end: date) -> List[dict]:
    if not 0 <= (end - start).days < MAX_DAYS:
        raise HTTPException(400, "Elige un periodo de un año como máximo")
    tz = user_tz(user)
    roles = access.project_roles(db, user)
    projects: Dict[int, Project] = {p.id: p for p in db.query(Project).filter(Project.id.in_(roles.keys() or [-1]))}
    since, until = (datetime.combine(d, time.min, tzinfo=tz).astimezone(timezone.utc) for d in (start, end + timedelta(days=1)))
    sessions = db.query(PomodoroSession).filter(PomodoroSession.user_id == user.id, PomodoroSession.ended_at >= since, PomodoroSession.ended_at < until).all()
    entries = db.query(TimeEntry).filter(TimeEntry.user_id == user.id, TimeEntry.day >= start, TimeEntry.day <= end).all()
    ids = {x.task_id for x in [*sessions, *entries] if x.task_id}
    tasks = {}
    for t in db.query(Task).options(selectinload(Task.parent)).filter(Task.id.in_(ids or [-1])):
        pid = access.scope_project_id(t)
        if (pid in roles) if pid is not None else t.user_id == user.id:  # quien pierde el acceso conserva sus horas, no los datos nuevos
            tasks[t.id] = (t, pid)
    out = []

    def add(ref, source, day, seconds, task_id, title, project_id, tags):
        task, pid = tasks.get(task_id, (None, project_id))
        p = projects.get(pid)
        out.append({
            "id": ref, "source": source, "day": day, "seconds": seconds, "task_id": task.id if task else None,
            "title": task.title if task else title, "project_id": p.id if p else None, "project": p.name if p else None,
            "color": p.color if p else None, "tags": [x for x in ((task.parent or task).tags if task else tags).split(",") if x],
        })

    for s in sessions:
        ended = s.ended_at if s.ended_at.tzinfo else s.ended_at.replace(tzinfo=timezone.utc)
        add(None, "pomodoro", ended.astimezone(tz).date(), s.seconds, s.task_id, "Concentración sin tarea", None, "")
    for e in entries:
        add(e.id, e.source, e.day, e.seconds, e.task_id, e.title, e.project_id, e.tags)
    return sorted(out, key=lambda r: (r["day"], r["id"] or 0), reverse=True)


def _filtered(rows: List[dict], project_id: Optional[int], tag: Optional[str]) -> List[dict]:
    if project_id is not None:
        rows = [r for r in rows if r["project_id"] == (project_id or None)]  # 0: sin proyecto
    if tag:
        rows = [r for r in rows if tag.lower().lstrip("#") in r["tags"]]
    return rows


def _merged(rows: List[dict]) -> List[dict]:
    """Los bloques de concentración de una misma tarea y día salen en una sola línea."""
    out, seen = [], {}
    for r in rows:
        key = (r["day"], r["task_id"]) if r["source"] == "pomodoro" else None
        if key in seen:
            seen[key]["seconds"] += r["seconds"]
            continue
        r = dict(r)
        if key:
            seen[key] = r
        out.append(r)
    return out


@router.get("/report")
def report(start: date = Query(...), end: date = Query(...), project_id: Optional[int] = Query(None, ge=0), tag: Optional[str] = Query(None, max_length=60),
           user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    everything = _collect(db, user, start, end)
    rows = _filtered(everything, project_id, tag)
    days = defaultdict(lambda: dict.fromkeys(SOURCES, 0))
    by_project, by_tag, by_task = {}, defaultdict(int), {}
    for r in rows:
        days[r["day"]][r["source"]] += r["seconds"]
        p = by_project.setdefault(r["project_id"], {"id": r["project_id"], "name": r["project"] or "Sin proyecto", "color": r["color"], "seconds": 0})
        p["seconds"] += r["seconds"]
        for t in r["tags"]:
            by_tag[t] += r["seconds"]
        k = r["task_id"] or r["title"].lower()
        by_task.setdefault(k, {"id": r["task_id"], "title": r["title"], "project": r["project"], "seconds": 0})["seconds"] += r["seconds"]
    top = lambda xs: sorted(xs, key=lambda x: -x["seconds"])
    return {
        "start": start, "end": end, "seconds": sum(r["seconds"] for r in rows),
        "days": [{"day": d, **days[d]} for d in sorted(days)],
        "by_project": top(by_project.values()), "by_task": top(by_task.values())[:50],
        "by_tag": top([{"tag": t, "seconds": s} for t, s in by_tag.items()]),
        "entries": _merged(rows)[:1000],
        "tags": sorted({t for r in everything for t in r["tags"]}),  # para el filtro: todas las del periodo
    }


def _safe(text: str) -> str:
    """Una celda que empieza así la ejecutaría la hoja de cálculo como fórmula (el texto puede ser de otra persona)."""
    return "'" + text if text[:1] in ("=", "+", "-", "@", "\t", "\r") else text


@router.get("/report.csv")
def report_csv(start: date = Query(...), end: date = Query(...), project_id: Optional[int] = Query(None, ge=0), tag: Optional[str] = Query(None, max_length=60),
               user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """Con punto y coma, coma decimal y marca UTF-8: así lo abre directamente Excel en español."""
    buf = io.StringIO()
    w = csv.writer(buf, delimiter=";", lineterminator="\r\n")
    w.writerow(["Fecha", "Tarea", "Proyecto", "Etiquetas", "Origen", "Duración", "Horas"])
    for r in reversed(_merged(_filtered(_collect(db, user, start, end), project_id, tag))):
        minutes = round(r["seconds"] / 60)
        w.writerow([r["day"].isoformat(), _safe(r["title"]), _safe(r["project"] or ""), _safe(", ".join(r["tags"])), SOURCES[r["source"]],
                    f"{minutes // 60}:{minutes % 60:02d}", f"{r['seconds'] / 3600:.2f}".replace(".", ",")])
    return Response("\ufeff" + buf.getvalue(), media_type="text/csv; charset=utf-8",
                    headers={"Content-Disposition": f'attachment; filename="tiempo-{start}-{end}.csv"'})


# ---------- Apuntes ----------
def _own(db: Session, user: User, entry_id: int) -> TimeEntry:
    e = db.query(TimeEntry).filter(TimeEntry.id == entry_id, TimeEntry.user_id == user.id).first()
    if not e:
        raise HTTPException(404, "Ese apunte ya no existe")
    return e


def _editable(db: Session, user: User, task_id: Optional[int]) -> Optional[Task]:
    t = db.get(Task, task_id) if task_id else None
    return t if t and t.deleted_at is None and access.can_edit(db, user, t) else None


def _spend(task: Optional[Task], seconds: int) -> None:
    if task:
        task.time_spent_seconds = max(0, (task.time_spent_seconds or 0) + seconds)


def _fill(db: Session, user: User, e: TimeEntry, data: EntryIn) -> None:
    if data.day > local_today(user) + timedelta(days=1) or data.day.year < 2000:
        raise HTTPException(400, "La fecha no es válida")
    if data.task_id is not None:
        task = db.get(Task, data.task_id) if data.task_id == e.task_id else _editable(db, user, data.task_id)
        if not task:
            raise HTTPException(400, "Tarea no válida")
        e.task_id, e.title, e.project_id, e.tags = task.id, task.title, access.scope_project_id(task), ""
    else:
        if not data.title:
            raise HTTPException(400, "Escribe qué hiciste o elige una tarea")
        if data.project_id is not None and data.project_id != e.project_id and access.project_role(db, user, data.project_id) is None:
            raise HTTPException(400, "Proyecto no válido")
        e.task_id, e.title, e.project_id, e.tags = None, data.title, data.project_id, clean_tags(data.tags)
    e.day, e.seconds = data.day, data.seconds


@router.post("/entries", status_code=201)
def create_entry(data: EntryIn, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """Apunta tiempo a mano (una reunión, algo hecho lejos del ordenador). Con tarea, también suma a su total."""
    e = TimeEntry(user_id=user.id, source="manual")
    _fill(db, user, e, data)
    _spend(_editable(db, user, e.task_id), e.seconds)
    db.add(e)
    db.commit()
    return {"id": e.id}


@router.put("/entries/{entry_id}")
def update_entry(entry_id: int, data: EntryIn, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    e = _own(db, user, entry_id)
    _spend(_editable(db, user, e.task_id), -e.seconds)
    _fill(db, user, e, data)
    _spend(_editable(db, user, e.task_id), e.seconds)
    db.commit()
    return {"id": e.id}


@router.delete("/entries/{entry_id}", status_code=204)
def delete_entry(entry_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    e = _own(db, user, entry_id)
    _spend(_editable(db, user, e.task_id), -e.seconds)
    db.delete(e)
    db.commit()
