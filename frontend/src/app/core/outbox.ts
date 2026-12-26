import { Injectable, computed, signal } from '@angular/core';
import { DayPlanState, Expense, ExpenseInput, ExpenseMonth, HabitDayItem, ItemListDetail, ItemListSummary, Note, Status, Task, TaskInput } from './models';

export interface PendingTask { id: number; data: TaskInput; created_at: string; }
export interface PendingNote { id: number; title: string; content: string; folder: string; created_at: string; }
/** `uid` permite reenviar el gasto sin duplicarlo si la respuesta se perdió por el camino. */
export interface PendingExpense { id: number; data: ExpenseInput & { uid: string }; }
/** Elemento añadido a una lista sin conexión; se puede marcar antes de que llegue al servidor. */
export interface PendingItem { id: number; list: number; text: string; checked: boolean; }
/** Algo marcado o desmarcado sin conexión. De cada cosa solo se guarda el último estado, que es el que se envía. */
export type Mark =
  | { kind: 'task'; id: number; status: Status }
  | { kind: 'habit'; id: number; day: string; checked?: boolean; count?: number }
  | { kind: 'item'; id: number; list: number; checked: boolean };
export interface PendingMark { key: string; seq: number; at: string; mark: Mark; }
const KEY = 'vf-outbox';

export function markKey(m: Mark): string { return m.kind === 'habit' ? `habit:${m.id}:${m.day}` : `${m.kind}:${m.id}`; }
/** Mismo criterio que el servidor para saber si dos elementos de una lista son el mismo. */
export const itemKey = (text: string) => text.trim().replace(/\s+/g, ' ').toLowerCase();

/**
 * Lo hecho sin conexión: tareas, notas y gastos nuevos, cosas marcadas y elementos añadidos a listas. Se guarda en el dispositivo (lo nuevo, con un id
 * negativo provisional) y se muestra mezclado con lo del servidor hasta que se puede enviar.
 */
@Injectable({ providedIn: 'root' })
export class Outbox {
  readonly tasks = signal<PendingTask[]>([]);
  readonly notes = signal<PendingNote[]>([]);
  readonly marks = signal<PendingMark[]>([]);
  readonly items = signal<PendingItem[]>([]);
  readonly expenses = signal<PendingExpense[]>([]);
  readonly count = computed(() => this.tasks().length + this.notes().length + this.expenses().length + this.marks().length + this.items().length);
  private seq = 0;

  constructor() {
    try {
      const saved = JSON.parse(localStorage.getItem(KEY) || '{}');
      this.tasks.set(saved.tasks ?? []);
      this.notes.set(saved.notes ?? []);
      this.marks.set(saved.marks ?? []);
      this.items.set(saved.items ?? []);
      this.expenses.set(saved.expenses ?? []);
      this.seq = Math.max(0, ...this.marks().map(m => m.seq));
    } catch { /* almacenamiento ilegible: se empieza vacío */ }
  }

  private save() {
    try { localStorage.setItem(KEY, JSON.stringify({ tasks: this.tasks(), notes: this.notes(), marks: this.marks(), items: this.items(), expenses: this.expenses() })); } catch { /* sin espacio */ }
  }
  private nextId(): number {
    return Math.min(0, ...this.tasks().map(t => t.id), ...this.notes().map(n => n.id), ...this.items().map(i => i.id), ...this.expenses().map(e => e.id)) - 1;
  }

  addTask(data: TaskInput): PendingTask {
    const t = { id: this.nextId(), data, created_at: new Date().toISOString() };
    this.tasks.update(l => [t, ...l]);
    this.save();
    return t;
  }
  updateTask(id: number, data: TaskInput): PendingTask | undefined {
    this.tasks.update(l => l.map(t => (t.id === id ? { ...t, data: { ...t.data, ...data } } : t)));
    this.save();
    return this.tasks().find(t => t.id === id);
  }
  removeTask(id: number) { this.tasks.update(l => l.filter(t => t.id !== id)); this.save(); }

  addNote(title: string, content = '', folder = ''): PendingNote {
    const n = { id: this.nextId(), title, content, folder, created_at: new Date().toISOString() };
    this.notes.update(l => [n, ...l]);
    this.save();
    return n;
  }
  updateNote(id: number, data: Partial<Pick<PendingNote, 'title' | 'content' | 'folder'>>): PendingNote | undefined {
    this.notes.update(l => l.map(n => (n.id === id ? { ...n, ...data } : n)));
    this.save();
    return this.notes().find(n => n.id === id);
  }
  removeNote(id: number) { this.notes.update(l => l.filter(n => n.id !== id)); this.save(); }

  // ---- Gastos ----
  addExpense(data: PendingExpense['data']): Expense {
    const e = { id: this.nextId(), data };
    this.expenses.update(l => [e, ...l]);
    this.save();
    return asExpense(e);
  }
  updateExpense(id: number, data: Partial<ExpenseInput>): Expense | undefined {
    this.expenses.update(l => l.map(e => (e.id === id ? { ...e, data: { ...e.data, ...data } } : e)));
    this.save();
    const e = this.expenses().find(x => x.id === id);
    return e && asExpense(e);
  }
  removeExpense(id: number) { this.expenses.update(l => l.filter(e => e.id !== id)); this.save(); }
  overMonth(m: ExpenseMonth): ExpenseMonth {
    const mine = this.expenses().filter(e => e.data.day.startsWith(m.month)).map(asExpense);
    if (!mine.length) return m;
    const extra = mine.reduce((n, e) => n + e.amount_cents, 0);
    const byCategory = new Map(m.by_category.map(c => [c.category_id, c.total_cents]));
    for (const e of mine) byCategory.set(e.category_id, (byCategory.get(e.category_id) ?? 0) + e.amount_cents);
    return {
      ...m, total_cents: m.total_cents + extra, daily_cents: m.daily_cents + extra,
      expenses: [...mine, ...m.expenses].sort((a, b) => b.day.localeCompare(a.day)),
      by_category: [...byCategory].map(([category_id, total_cents]) => ({ category_id, total_cents })).sort((a, b) => b.total_cents - a.total_cents),
      history: m.history.map(h => (h.month === m.month ? { ...h, daily_cents: h.daily_cents + extra } : h)),
    };
  }

  // ---- Marcas ----
  mark(m: Mark, at = new Date().toISOString()) {
    const key = markKey(m);
    this.marks.update(l => [...l.filter(x => x.key !== key), { key, seq: ++this.seq, at, mark: m }]);
    this.save();
  }
  /** Quita una marca ya enviada. Con `seq`, solo si no se ha vuelto a cambiar mientras se enviaba. */
  unmark(key: string, seq?: number) {
    if (!this.marks().some(m => m.key === key && (seq === undefined || m.seq === seq))) return;
    this.marks.update(l => l.filter(m => !(m.key === key && (seq === undefined || m.seq === seq))));
    this.save();
  }

  // ---- Elementos de listas ----
  addItems(list: number, text: string) {
    for (const t of text.split(/[,\n;]/).map(x => x.trim().slice(0, 200)).filter(x => x)) {
      const same = this.items().find(i => i.list === list && itemKey(i.text) === itemKey(t));
      if (same) this.setItem(same.id, false);
      else this.items.update(l => [{ id: this.nextId(), list, text: t, checked: false }, ...l]);
    }
    this.save();
  }
  setItem(id: number, checked: boolean) { this.items.update(l => l.map(i => (i.id === id ? { ...i, checked } : i))); this.save(); }
  removeItems(ids: number[]) { this.items.update(l => l.filter(i => !ids.includes(i.id))); this.save(); }

  // ---- Lo pendiente, aplicado sobre lo que devuelve el servidor (o su copia guardada) ----
  private statuses = computed(() => new Map(this.marks().flatMap(({ mark: m, at }) => (m.kind === 'task' ? [[m.id, { status: m.status, at }] as const] : []))));

  overTask<T extends Task>(t: T): T {
    const st = this.statuses();
    if (!st.size) return t;
    const s = st.get(t.id);
    return {
      ...t, ...(s && { status: s.status, completed_at: s.status === 'completed' ? s.at : null }),
      subtasks: t.subtasks?.map(x => (st.has(x.id) ? { ...x, status: st.get(x.id)!.status } : x)),
      ...(t.blocked_by && { blocked_by: t.blocked_by.map(x => (st.has(x.id) ? { ...x, status: st.get(x.id)!.status } : x)) }),
    };
  }
  overPlan(p: DayPlanState): DayPlanState {
    const st = this.statuses();
    if (!st.size) return p;
    const apply = <T extends { id: number; status: Status }>(l: T[]) => l.map(x => (st.has(x.id) ? { ...x, status: st.get(x.id)!.status } : x));
    return { ...p, priorities: apply(p.priorities), due: apply(p.due), candidates: apply(p.candidates) };
  }
  overHabits(day: string, list: HabitDayItem[]): HabitDayItem[] {
    return list.map(h => {
      const m = this.marks().find(x => x.key === `habit:${h.id}:${day}`)?.mark;
      if (m?.kind !== 'habit') return h;
      const count = m.count ?? (m.checked ? h.target_count : 0);
      return { ...h, count, checked: count >= h.target_count };
    });
  }
  overList(l: ItemListDetail): ItemListDetail {
    const marks = new Map(this.marks().flatMap(({ mark: m }) => (m.kind === 'item' ? [[m.id, m.checked] as const] : [])));
    const mine = this.items().filter(i => i.list === l.id);
    const names = new Set(mine.map(i => itemKey(i.text)));
    const items = [
      ...mine.map(i => ({ id: i.id, text: i.text, checked: i.checked, times_used: 1 })),
      ...l.items.filter(i => i.id > 0 && !names.has(itemKey(i.text))).map(i => (marks.has(i.id) ? { ...i, checked: marks.get(i.id)! } : i)),
    ];
    return { ...l, items, suggestions: l.suggestions.filter(s => !names.has(itemKey(s.text))), total: items.length, pending: items.filter(i => !i.checked).length };
  }
  overSummaries(lists: ItemListSummary[]): ItemListSummary[] {
    return lists.map(l => {
      const added = this.items().filter(i => i.list === l.id);
      // Marcar siempre cambia el estado anterior: cada marca resta o suma uno a lo que queda
      const diff = this.marks().reduce((n, { mark: m }) => n + (m.kind === 'item' && m.list === l.id ? (m.checked ? -1 : 1) : 0), 0);
      const total = l.total + added.length;
      return { ...l, total, pending: Math.min(total, Math.max(0, l.pending + diff + added.filter(i => !i.checked).length)) };
    });
  }

  clear() { this.tasks.set([]); this.notes.set([]); this.marks.set([]); this.items.set([]); this.expenses.set([]); localStorage.removeItem(KEY); }
}

export function asExpense(p: PendingExpense): Expense {
  const { uid, ...d } = p.data;
  return { id: p.id, ...d, is_fixed: false, recurring_id: null, pending: true };
}

/** Forma de tarea completa para pintar una pendiente en las listas. */
export function asTask(p: PendingTask): Task {
  const d = p.data;
  return {
    id: p.id, title: d.title ?? '', description: d.description ?? null, status: d.status ?? 'todo', priority: d.priority ?? 'medium',
    due_date: d.due_date ?? null, all_day: d.all_day ?? true, completed_at: null, estimated_minutes: d.estimated_minutes ?? null,
    tags: d.tags ?? [], position: -1, project_id: d.project_id ?? null, parent_task_id: null, note_id: null, google_event_id: null,
    recurrence: d.recurrence ?? 'none', reminder_minutes: d.reminder_minutes ?? null, difficulty: d.difficulty ?? 2, time_spent_seconds: 0, user_id: 0, owner_name: '',
    assignee_id: d.assignee_id ?? null, assignee_name: null, can_edit: true, created_at: p.created_at, updated_at: p.created_at,
    start_date: d.start_date ?? null, subtasks: [], pending: true,
  };
}

export function asNote(p: PendingNote): Note {
  return {
    id: p.id, title: p.title, folder: p.folder, content: p.content, tags: [], is_pinned: false, is_daily: false,
    created_at: p.created_at, updated_at: p.created_at, backlinks: [], outgoing: [], pending: true,
  };
}
