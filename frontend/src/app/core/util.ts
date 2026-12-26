import { HttpErrorResponse } from '@angular/common/http';
import { TimeoutError } from 'rxjs';
import { Task } from './models';

const pad = (n: number) => String(n).padStart(2, '0');

/** YYYY-MM-DD en hora local. */
export function ymd(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
export const today = () => ymd(new Date());

export function addDays(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number);
  return ymd(new Date(y, m - 1, d + n));
}

/**
 * Día de calendario de una tarea. Las de día completo se guardan a medianoche UTC,
 * así que su fecha se lee tal cual; las que tienen hora se convierten a hora local.
 */
export function taskDay(t: Pick<Task, 'due_date' | 'all_day'>): string | null {
  if (!t.due_date) return null;
  return t.all_day ? t.due_date.slice(0, 10) : ymd(new Date(t.due_date));
}
export function taskTime(t: Pick<Task, 'due_date' | 'all_day'>): string {
  if (!t.due_date || t.all_day) return '';
  const d = new Date(t.due_date);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
/** Construye el due_date a enviar a la API. */
export function toDue(day: string, time: string): { due_date: string | null; all_day: boolean } {
  if (!day) return { due_date: null, all_day: true };
  if (!time) return { due_date: `${day}T00:00:00Z`, all_day: true };
  return { due_date: new Date(`${day}T${time}:00`).toISOString(), all_day: false };
}

const DAY_FMT = new Intl.DateTimeFormat('es', { day: 'numeric', month: 'short' });
const DAY_FMT_Y = new Intl.DateTimeFormat('es', { day: 'numeric', month: 'short', year: 'numeric' });

export function parseDay(day: string): Date {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y, m - 1, d);
}
export function formatDay(day: string): string {
  const t = today();
  if (day === t) return 'Hoy';
  if (day === addDays(t, 1)) return 'Mañana';
  if (day === addDays(t, -1)) return 'Ayer';
  const d = parseDay(day);
  return (d.getFullYear() === new Date().getFullYear() ? DAY_FMT : DAY_FMT_Y).format(d);
}
export function isOverdue(t: Task): boolean {
  if (!t.due_date || t.status === 'completed' || t.status === 'archived') return false;
  return t.all_day ? taskDay(t)! < today() : new Date(t.due_date).getTime() < Date.now();
}
/** Títulos de las tareas que faltan por terminar antes de esta. */
export function waitingFor(t: Pick<Task, 'blocked_by'>): string[] {
  return (t.blocked_by ?? []).filter(b => b.status !== 'completed' && b.status !== 'archived').map(b => b.title);
}
export function isBlocked(t: Pick<Task, 'blocked_by' | 'status'>): boolean {
  return t.status !== 'completed' && t.status !== 'archived' && waitingFor(t).length > 0;
}
/** «A», «A» y «B», «A», «B» y 2 más */
export function quoteList(titles: string[]): string {
  const q = titles.slice(0, 3).map(t => `«${t}»`), more = titles.length - q.length;
  if (more) return `${q.join(', ')} y ${more} más`;
  return q.length > 1 ? `${q.slice(0, -1).join(', ')} y ${q[q.length - 1]}` : q[0] ?? '';
}
/** La persona ha dicho que no en una confirmación: no es un fallo y no se avisa. */
export class Cancelled extends Error {}

export function relativeTime(iso: string): string {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return 'ahora';
  if (s < 3600) return `hace ${Math.floor(s / 60)} min`;
  if (s < 86400) return `hace ${Math.floor(s / 3600)} h`;
  if (s < 86400 * 30) return `hace ${Math.floor(s / 86400)} d`;
  return DAY_FMT_Y.format(new Date(iso));
}

/** Duración legible: «1 h 25 min», «40 min», «35 s». */
export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s} s`;
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  return h ? `${h} h${m ? ` ${m} min` : ''}` : `${m} min`;
}
/** Minutos a partir de lo escrito: «1:30», «1 h 30», «1h30m», «1,5 h», «45 min», «45». Sin unidad, son minutos (con decimales, horas). */
export function parseDuration(text: string): number | null {
  const s = text.trim().toLowerCase().replace(',', '.');
  let m = s.match(/^(\d{1,2}):([0-5]\d)$/);
  if (m) return Number(m[1]) * 60 + Number(m[2]);
  m = s.match(/^(\d+(?:\.\d+)?)\s*(?:h|hs|hora|horas)(?:\s*y)?\s*(?:(\d{1,2})\s*(?:m|min|minutos?)?|(media))?$/);
  if (m) return Math.round(Number(m[1]) * 60) + (m[3] ? 30 : Number(m[2] ?? 0));
  if (/^media hora$/.test(s)) return 30;
  m = s.match(/^(\d+)\s*(?:m|min|minutos?)?$/);
  if (m) return Number(m[1]);
  m = s.match(/^(\d+\.\d+)$/);
  return m ? Math.round(Number(m[1]) * 60) : null;
}
/** Segundos registrados en una tarea, contando el cronómetro si está en marcha. */
export function spentSeconds(t: { time_spent_seconds: number; timer_started_at?: string | null }, now = Date.now()): number {
  return t.time_spent_seconds + (t.timer_started_at ? Math.max(0, (now - new Date(t.timer_started_at).getTime()) / 1000) : 0);
}

/** ¿Falló por falta de red (y no por una respuesta del servidor)? */
export function isOffline(err: unknown): boolean {
  return (err instanceof HttpErrorResponse && (err.status === 0 || err.status === 504)) || err instanceof TimeoutError;
}

/** Mensaje legible a partir de un error de la API (FastAPI devuelve `detail` como texto o lista). */
export function errorMessage(err: unknown, fallback = 'Algo ha salido mal'): string {
  if (err instanceof HttpErrorResponse) {
    // 504: respuesta del service worker cuando no hay red ni copia guardada
    if (isOffline(err)) return navigator.onLine ? 'No se puede conectar con el servidor' : 'Sin conexión: este cambio no se ha guardado';
    const d = err.error?.detail;
    if (typeof d === 'string') return d;
    if (Array.isArray(d) && d.length) return String(d[0].msg ?? fallback).replace(/^Value error, /, '');
  }
  return fallback;
}
