import { HttpClient, HttpErrorResponse, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable, Subject, defer, of, throwError, timer } from 'rxjs';
import { catchError, map, switchMap, tap, timeout } from 'rxjs/operators';
import { Mark, Outbox, asNote, asTask, markKey } from './outbox';
import { uid } from './money';
import { ToastService } from './toast.service';
import { Cancelled, isOffline, quoteList, waitingFor } from './util';
import { environment } from '../../environments/environment';
import {
  ItemKind, Shop, TimeEntryInput, TimeQuery, TimeReport, BirthdayEvent, Contact, ContactDetail, ContactImport, ContactInput, Expense, ExpenseCategory, ExpenseInput, ExpenseMonth, RecurringExpense, RecurringInput, CoinEntry, Missions, RewardItem, Wallet, GameHistory, GameProfile, Goal, GoalDetail, GoalLinkKind, GoalStatus, WeekGoal, MoodEntry, MoodInsights, MoodLog, ProjectTemplate, TemplateTask, DayPlanState, ItemListDetail, ItemListSummary, ReviewToday, WeeklyReview, Habit, HabitDayItem, HabitInput, HabitStats, PomodoroSettings, PomodoroStats,
  CalendarEvent, CalendarInfo, CalendarStatus, ChecklistItem, Mention, NoteVersion, Comment, Graph, ImportResult, Member, Note, NoteSummary, Overview, Project,
  Reminder, Role, SearchResult, TrashItem, Status, TagCount, Task, TaskInput,
} from './models';

const MARK_TIMEOUT_MS = 8000;
interface HabitResult { item: HabitDayItem | null; xp_gained: number; }
type Query = Record<string, string | number | boolean | null | undefined>;

function params(q?: Query): HttpParams {
  let p = new HttpParams();
  for (const [k, v] of Object.entries(q ?? {})) {
    if (v !== null && v !== undefined && v !== '') p = p.set(k, String(v));
  }
  return p;
}

@Injectable({ providedIn: 'root' })
export class ApiService {
  private http = inject(HttpClient);
  private outbox = inject(Outbox);
  private toast = inject(ToastService);
  readonly base = `${environment.apiUrl}/api/v1`;

  /** Se emite cuando cambian tareas o notas, para que las vistas abiertas se refresquen. */
  readonly tasksChanged = new Subject<void>();
  readonly notesChanged = new Subject<void>();
  /** La experiencia puede haber cambiado (rutina marcada); las tareas avisan por `tasksChanged`. */
  readonly xpChanged = new Subject<void>();
  readonly moodChanged = new Subject<void>();
  readonly expensesChanged = new Subject<void>();
  /** Se han enviado cosas marcadas sin conexión: las vistas abiertas deben volver a leer del servidor. */
  readonly synced = new Subject<void>();

  /**
   * Marcar algo funciona siempre. Sin red —o con tan mala cobertura que no hay respuesta— queda en el dispositivo
   * y se envía después; repetir el envío es inocuo porque se manda el estado final, no el cambio.
   */
  private mark<T>(m: Mark, request: Observable<T>, local: () => T): Observable<T> {
    return defer(() => {
      const at = new Date().toISOString();
      const keep = () => { this.outbox.mark(m, at); return of(local()); };
      if (!navigator.onLine) return keep();
      return request.pipe(
        timeout(MARK_TIMEOUT_MS),
        tap(() => this.outbox.unmark(markKey(m))),
        catchError(e => (isOffline(e) ? keep() : throwError(() => e))),
      );
    });
  }
  /** Envía una marca guardada, con la hora a la que se hizo. */
  sendMark(m: Mark, at: string): Observable<unknown> {
    const o: Observable<unknown> = m.kind === 'task' ? this.http.put(`${this.base}/tasks/${m.id}`, { status: m.status, done_at: at })
      : m.kind === 'item' ? this.http.patch(`${this.base}/lists/items/${m.id}`, { checked: m.checked })
      : m.count !== undefined ? this.http.put(`${this.base}/habits/${m.id}/count`, { day: m.day, count: m.count, at })
      : this.http.put(`${this.base}/habits/${m.id}/check`, { day: m.day, checked: m.checked, at });
    return o.pipe(timeout(MARK_TIMEOUT_MS * 2));
  }
  sendListItems(list: number, text: string) { return this.http.post<ItemListDetail>(`${this.base}/lists/${list}/items`, { text }).pipe(timeout(MARK_TIMEOUT_MS * 2)); }

  /** Lo que esperaba cada tarea la última vez que se leyeron: sin red no se le puede preguntar al servidor. */
  private waiting = new Map<number, string[]>();
  /** Antes de completar una tarea que espera a otras, pregunta. Se puede completar igualmente. */
  private completing(id: number, send: (check: boolean) => Observable<Task>): Observable<Task> {
    const ask = (titles: string[]) => confirm(`Esta tarea espera a ${quoteList(titles)}, que aún no ${titles.length > 1 ? 'están terminadas' : 'está terminada'}.\n\n¿Completarla de todas formas?`);
    const refuse = () => throwError(() => new Cancelled());
    return defer(() => {
      const known = navigator.onLine ? undefined : this.waiting.get(id);
      // El temporizador deja que la pantalla pinte la casilla marcada: así puede desmarcarla si se dice que no
      if (known?.length) return timer(0).pipe(switchMap(() => (ask(known) ? send(false) : refuse())));
      return send(true).pipe(catchError(e => {
        const d = e instanceof HttpErrorResponse && e.status === 409 ? e.error?.detail : null;
        if (d?.code !== 'blocked') return throwError(() => e);
        return ask(d.blockers) ? send(false) : refuse();
      }));
    }).pipe(tap(t => {
      this.waiting.delete(id);
      if (t.unblocked?.length) this.toast.success(`Ya puedes empezar ${quoteList(t.unblocked)}`);
    }));
  }

  private t = <T>(o: Observable<T>) => o.pipe(tap(() => this.tasksChanged.next()));
  private n = <T>(o: Observable<T>) => o.pipe(tap(() => this.notesChanged.next()));

  // Tareas
  /** Incluye, al principio, las tareas creadas sin conexión que aún no se han enviado. */
  tasks(q?: Query) {
    return this.http.get<Task[]>(`${this.base}/tasks`, { params: params(q) }).pipe(
      map(list => (q?.['note_id'] || q?.['assigned_to_me'] ? list : [...this.outbox.tasks().map(asTask), ...list])),
      map(list => list.map(t => this.outbox.overTask(t))),
      tap(list => { for (const t of list) { const w = waitingFor(t); if (w.length) this.waiting.set(t.id, w); else this.waiting.delete(t.id); } }),
    );
  }
  task(id: number) { return this.http.get<Task>(`${this.base}/tasks/${id}`).pipe(map(t => this.outbox.overTask(t))); }
  createTask(data: TaskInput) {
    // Sin conexión, la tarea se guarda en el dispositivo y se envía al reconectar (las subtareas necesitan a su padre)
    if (!navigator.onLine && !data.parent_task_id) return this.t(of(asTask(this.outbox.addTask(data))));
    return this.t(this.postTask(data));
  }
  /** Envío real al servidor, sin pasar por la cola. */
  postTask(data: TaskInput) { return this.http.post<Task>(`${this.base}/tasks`, data); }
  updateTask(id: number, data: TaskInput) {
    if (id < 0) return this.t(of(asTask(this.outbox.updateTask(id, data)!)));
    const put = (check: boolean) => this.http.put<Task>(`${this.base}/tasks/${id}`, check ? { ...data, check_blocked: true } : data);
    // Cambiar solo el estado se puede hacer sin red; editar el resto podría pisar cambios de otra persona
    if (data.status && Object.keys(data).length === 1) {
      const send = (check: boolean) => this.mark({ kind: 'task', id, status: data.status! }, put(check), () => ({ id, status: data.status } as Task));
      return this.t(data.status === 'completed' ? this.completing(id, send) : send(false));
    }
    return this.t(data.status === 'completed' ? this.completing(id, put) : put(false));
  }
  moveTask(id: number, status: Status, position: number) {
    if (id < 0) return of(asTask(this.outbox.updateTask(id, { status })!));
    const send = (check: boolean) => this.mark({ kind: 'task', id, status },
      this.http.patch<Task>(`${this.base}/tasks/${id}/move`, { status, position, ...(check && { check_blocked: true }) }), () => ({ id, status } as Task));
    return status === 'completed' ? this.completing(id, send) : send(false);
  }
  deleteTask(id: number) {
    if (id < 0) { this.outbox.removeTask(id); return this.t(of(undefined as void)); }
    return this.t(this.http.delete<void>(`${this.base}/tasks/${id}`));
  }
  comments(taskId: number) { if (taskId < 0) return of([] as Comment[]); return this.http.get<Comment[]>(`${this.base}/tasks/${taskId}/comments`); }
  addComment(taskId: number, content: string) { return this.http.post<Comment>(`${this.base}/tasks/${taskId}/comments`, { content }); }
  deleteComment(taskId: number, id: number) { return this.http.delete<void>(`${this.base}/tasks/${taskId}/comments/${id}`); }

  // Proyectos
  projects(includeArchived = false) { return this.http.get<Project[]>(`${this.base}/projects`, { params: params({ include_archived: includeArchived }) }); }
  createProject(data: Partial<Project>) { return this.http.post<Project>(`${this.base}/projects`, data); }
  updateProject(id: number, data: Partial<Project>) { return this.http.put<Project>(`${this.base}/projects/${id}`, data); }
  deleteProject(id: number) { return this.http.delete<void>(`${this.base}/projects/${id}`); }

  project(id: number) { return this.http.get<Project>(`${this.base}/projects/${id}`); }
  /** Retrasa lo justo las tareas que empiezan antes de que acabe la que esperan. */
  reschedule(projectId: number) { return this.t(this.http.post<{ moved: string[] }>(`${this.base}/projects/${projectId}/reschedule`, {})); }
  members(projectId: number) { return this.http.get<Member[]>(`${this.base}/projects/${projectId}/members`); }
  addMember(projectId: number, identifier: string, role: Role) { return this.http.post<Member[]>(`${this.base}/projects/${projectId}/members`, { identifier, role }); }
  updateMember(projectId: number, userId: number, role: Role) { return this.http.put<Member[]>(`${this.base}/projects/${projectId}/members/${userId}`, { role }); }
  removeMember(projectId: number, userId: number) { return this.t(this.http.delete<void>(`${this.base}/projects/${projectId}/members/${userId}`)); }

  // Papelera
  trash() { return this.http.get<TrashItem[]>(`${this.base}/trash`); }
  restore(kind: 'note' | 'task', id: number) {
    const o = this.http.post<{ message: string }>(`${this.base}/trash/${kind}/${id}/restore`, null);
    return kind === 'note' ? this.n(o) : this.t(o);
  }
  deleteForever(kind: 'note' | 'task', id: number) { return this.http.delete<void>(`${this.base}/trash/${kind}/${id}`); }
  emptyTrash() { return this.http.delete<void>(`${this.base}/trash`); }

  // Notas
  notes(q?: Query) {
    return this.http.get<NoteSummary[]>(`${this.base}/notes`, { params: params(q) }).pipe(
      map(list => (q?.['q'] || q?.['tag'] ? list : [...this.outbox.notes().map(asNote), ...list])),
    );
  }
  note(id: number): Observable<Note> {
    if (id < 0) {
      const p = this.outbox.notes().find(n => n.id === id);
      return p ? of(asNote(p)) : this.http.get<Note>(`${this.base}/notes/0`);  // ya sincronizada o inexistente → 404
    }
    return this.http.get<Note>(`${this.base}/notes/${id}`);
  }
  /** Lee la nota directamente del servidor, sin pasar por la copia guardada para uso sin conexión. */
  noteFresh(id: number) { return this.http.get<Note>(`${this.base}/notes/${id}`, { headers: { 'ngsw-bypass': 'true' } }); }
  /** Nota creada solo en el dispositivo, para cuando no hay conexión. */
  createLocalNote(title: string, folder = ''): Note { const n = asNote(this.outbox.addNote(title, '', folder)); this.notesChanged.next(); return n; }
  noteByTitle(title: string) { return this.http.get<Note>(`${this.base}/notes/by-title/${encodeURIComponent(title)}`); }
  createNote(data: { title: string; content?: string; folder?: string; template_id?: number; day?: string; time?: string }) { return this.n(this.http.post<Note>(`${this.base}/notes`, data)); }
  updateNote(id: number, data: Partial<Pick<Note, 'title' | 'content' | 'folder' | 'is_pinned'>> & { base_updated_at?: string }) {
    if (id < 0) {
      const { is_pinned, base_updated_at, ...local } = data;
      return this.n(of(asNote(this.outbox.updateNote(id, local)!)));
    }
    return this.n(this.http.put<Note>(`${this.base}/notes/${id}`, data));
  }
  deleteNote(id: number) {
    if (id < 0) { this.outbox.removeNote(id); return this.n(of(undefined as void)); }
    return this.n(this.http.delete<void>(`${this.base}/notes/${id}`));
  }
  dailyNote(day: string) { return this.n(this.http.post<Note>(`${this.base}/notes/daily`, null, { params: params({ day }) })); }
  graph(includeTags: boolean) { return this.http.get<Graph>(`${this.base}/notes/graph`, { params: params({ include_tags: includeTags }) }); }
  tags() { return this.http.get<TagCount[]>(`${this.base}/notes/tags`); }
  checklist() { return this.http.get<ChecklistItem[]>(`${this.base}/notes/checklist`); }
  toggleChecklist(noteId: number, line: number, checked: boolean) {
    return this.http.patch<Note>(`${this.base}/notes/${noteId}/checklist`, { line, checked });
  }

  exportNotes() { return this.http.get(`${this.base}/notes/export`, { responseType: 'blob' }); }
  importNotes(files: File[], overwrite: boolean) {
    const form = new FormData();
    for (const f of files) form.append('files', f, f.name);
    return this.n(this.http.post<ImportResult>(`${this.base}/notes/import`, form, { params: params({ overwrite }) }));
  }

  // Recordatorios
  pollReminders() { return this.http.post<Reminder[]>(`${this.base}/reminders/poll`, null); }
  notificationStatus() { return this.http.get<{ email_configured: boolean }>(`${this.base}/reminders/status`); }

  convertChecklist(noteId: number, line: number, extra: TaskInput = {}) {
    return this.t(this.n(this.http.post<Task>(`${this.base}/notes/${noteId}/checklist/convert`, { line, ...extra })));
  }

  versions(noteId: number) { return this.http.get<NoteVersion[]>(`${this.base}/notes/${noteId}/versions`); }
  version(noteId: number, id: number) { return this.http.get<NoteVersion>(`${this.base}/notes/${noteId}/versions/${id}`); }
  restoreVersion(noteId: number, id: number) { return this.n(this.http.post<Note>(`${this.base}/notes/${noteId}/versions/${id}/restore`, null)); }
  mentions(noteId: number) { return this.http.get<Mention[]>(`${this.base}/notes/${noteId}/mentions`); }
  linkMention(noteId: number, sourceId: number) { return this.n(this.http.post<Note>(`${this.base}/notes/${noteId}/mentions/${sourceId}/link`, null)); }
  startTimer(taskId: number) { return this.t(this.http.post<Task>(`${this.base}/tasks/${taskId}/timer/start`, null)); }
  stopTimer(taskId: number) { return this.t(this.http.post<Task>(`${this.base}/tasks/${taskId}/timer/stop`, null)); }

  // Rutinas
  habits(includeArchived = false) { return this.http.get<Habit[]>(`${this.base}/habits`, { params: params({ include_archived: includeArchived }) }); }
  habitsOfDay(day: string) { return this.http.get<HabitDayItem[]>(`${this.base}/habits/day`, { params: params({ day }) }).pipe(map(l => this.outbox.overHabits(day, l))); }
  createHabit(data: HabitInput) { return this.http.post<Habit>(`${this.base}/habits`, data); }
  updateHabit(id: number, data: HabitInput) { return this.http.put<Habit>(`${this.base}/habits/${id}`, data); }
  deleteHabit(id: number) { return this.http.delete<void>(`${this.base}/habits/${id}`); }
  /** `item` es null si se ha quedado en el dispositivo a la espera de red. */
  checkHabit(id: number, day: string, checked: boolean) {
    return this.mark<HabitResult>({ kind: 'habit', id, day, checked }, this.http.put<HabitResult>(`${this.base}/habits/${id}/check`, { day, checked }), () => ({ item: null, xp_gained: 0 }))
      .pipe(tap(() => this.xpChanged.next()));
  }
  habitCount(id: number, day: string, count: number) {
    return this.mark<HabitResult>({ kind: 'habit', id, day, count }, this.http.put<HabitResult>(`${this.base}/habits/${id}/count`, { day, count }), () => ({ item: null, xp_gained: 0 }))
      .pipe(tap(() => this.xpChanged.next()));
  }
  habitStats(days: number) { return this.http.get<HabitStats>(`${this.base}/habits/stats`, { params: params({ days }) }); }

  // Pomodoro
  pomodoroSettings() { return this.http.get<PomodoroSettings>(`${this.base}/pomodoro/settings`); }
  savePomodoroSettings(s: PomodoroSettings) { return this.http.put<PomodoroSettings>(`${this.base}/pomodoro/settings`, s); }
  logPomodoro(seconds: number, task_id: number | null) {
    return this.t(this.http.post<{ xp_gained: number; task_title?: string | null }>(`${this.base}/pomodoro/sessions`, { seconds, task_id }));
  }
  setPomodoroTimer(ends_at: string, phase: string) { return this.http.put<void>(`${this.base}/pomodoro/timer`, { ends_at, phase }); }
  clearPomodoroTimer() { return this.http.delete<void>(`${this.base}/pomodoro/timer`); }
  pomodoroStats(days: number) { return this.http.get<PomodoroStats>(`${this.base}/pomodoro/stats`, { params: params({ days }) }); }

  // Revisión semanal
  review(weekStart?: string) { return this.http.get<WeeklyReview>(`${this.base}/review`, { params: params({ week_start: weekStart }) }); }
  saveReview(week_start: string, goals: WeekGoal[], reflection: string) { return this.http.put(`${this.base}/review`, { week_start, goals, reflection }); }
  completeReview(week_start: string, goals: WeekGoal[], reflection: string) {
    return this.http.post<{ xp_gained: number }>(`${this.base}/review/complete`, { week_start, goals, reflection }).pipe(tap(() => this.xpChanged.next()));
  }
  reviewToday() { return this.http.get<ReviewToday>(`${this.base}/review/today`); }
  toggleGoal(week_start: string, index: number, done: boolean) { return this.http.put<void>(`${this.base}/review/goal`, { week_start, index, done }); }

  morningSummary() {
    return this.http.get<{ tasks: number; important: number; overdue: number; habits: number; planned: boolean; body: string; url: string }>(`${this.base}/reminders/morning`);
  }

  // Listas reutilizables
  lists() { return this.http.get<ItemListSummary[]>(`${this.base}/lists`).pipe(map(l => this.outbox.overSummaries(l))); }
  list(id: number) { return this.http.get<ItemListDetail>(`${this.base}/lists/${id}`).pipe(map(l => this.outbox.overList(l))); }
  createList(data: { name: string; emoji?: string; color?: string; items?: string[] }) { return this.http.post<ItemListDetail>(`${this.base}/lists`, data); }
  updateList(id: number, data: { name?: string; emoji?: string; color?: string }) { return this.http.put<ItemListDetail>(`${this.base}/lists/${id}`, data); }
  deleteList(id: number) { return this.http.delete<void>(`${this.base}/lists/${id}`); }
  addListItems(l: ItemListDetail, text: string): Observable<ItemListDetail> {
    const keep = () => { this.outbox.addItems(l.id, text); return of(this.outbox.overList(l)); };
    if (!navigator.onLine) return keep();
    return this.sendListItems(l.id, text).pipe(map(d => this.outbox.overList(d)), catchError(e => (isOffline(e) ? keep() : throwError(() => e))));
  }
  checkListItem(l: ItemListDetail, itemId: number, checked: boolean): Observable<ItemListDetail> {
    if (itemId < 0) { this.outbox.setItem(itemId, checked); return of(this.outbox.overList(l)); }
    return this.mark({ kind: 'item', id: itemId, list: l.id, checked }, this.http.patch<ItemListDetail>(`${this.base}/lists/items/${itemId}`, { checked }), () => l)
      .pipe(map(d => this.outbox.overList(d)));
  }
  forgetListItem(l: ItemListDetail, itemId: number): Observable<ItemListDetail> {
    if (itemId < 0) { this.outbox.removeItems([itemId]); return of(this.outbox.overList(l)); }
    return this.http.delete<ItemListDetail>(`${this.base}/lists/items/${itemId}`).pipe(map(d => this.outbox.overList(d)));
  }
  uncheckAll(id: number) { return this.http.post<ItemListDetail>(`${this.base}/lists/${id}/uncheck-all`, null); }
  clearChecked(id: number) { return this.http.post<ItemListDetail>(`${this.base}/lists/${id}/clear-checked`, null); }
  addListMember(id: number, identifier: string) { return this.http.post<ItemListDetail>(`${this.base}/lists/${id}/members`, { identifier }); }
  removeListMember(id: number, userId: number) { return this.http.delete<void>(`${this.base}/lists/${id}/members/${userId}`); }

  // Plan del día (ritual de inicio y cierre)
  dayPlan(day?: string) { return this.http.get<DayPlanState>(`${this.base}/day-plan`, { params: params({ day }) }).pipe(map(p => this.outbox.overPlan(p))); }
  saveDayPlan(day: string, data: { priorities: number[]; intention?: string | null }) {
    return this.http.put<DayPlanState>(`${this.base}/day-plan/${day}`, data);
  }
  closeDay(day: string, data: { reflection?: string | null; move_to_tomorrow: number[] }) {
    return this.t(this.http.post<DayPlanState>(`${this.base}/day-plan/${day}/close`, data));
  }

  // Plantillas de proyecto
  projectTemplates() { return this.http.get<{ mine: ProjectTemplate[]; examples: ProjectTemplate[] }>(`${this.base}/project-templates`); }
  createProjectTemplate(data: { name: string; description?: string | null; color: string; tasks: TemplateTask[] }) {
    return this.http.post<ProjectTemplate>(`${this.base}/project-templates`, data);
  }
  updateProjectTemplate(id: number, data: Partial<{ name: string; description: string | null; color: string; tasks: TemplateTask[] }>) {
    return this.http.put<ProjectTemplate>(`${this.base}/project-templates/${id}`, data);
  }
  deleteProjectTemplate(id: number) { return this.http.delete<void>(`${this.base}/project-templates/${id}`); }
  templateFromProject(projectId: number) { return this.http.post<ProjectTemplate>(`${this.base}/project-templates/from-project/${projectId}`, null); }
  applyProjectTemplate(data: { template_id?: number; example?: string; name?: string; start?: string; color?: string; goal_id?: number | null }) {
    return this.t(this.http.post<{ project: Project; tasks_created: number }>(`${this.base}/project-templates/apply`, data));
  }

  // Diario de ánimo y energía
  moodLog(days = 90) { return this.http.get<MoodLog>(`${this.base}/mood`, { params: params({ days }) }); }
  saveMood(day: string, data: { mood: number; energy: number; factors: string[]; note?: string | null }) {
    return this.http.put<MoodEntry>(`${this.base}/mood/${day}`, data).pipe(tap(() => this.moodChanged.next()));
  }
  deleteMood(day: string) { return this.http.delete<void>(`${this.base}/mood/${day}`).pipe(tap(() => this.moodChanged.next())); }
  moodInsights(days = 30) { return this.http.get<MoodInsights>(`${this.base}/mood/insights`, { params: params({ days }) }); }

  // Gastos
  private e = <T>(o: Observable<T>) => o.pipe(tap(() => this.expensesChanged.next()));
  expenses(month?: string) { return this.http.get<ExpenseMonth>(`${this.base}/expenses`, { params: params({ month }) }).pipe(map(m => this.outbox.overMonth(m))); }
  /** Solo lo apuntado en este dispositivo, sobre un mes vacío. */
  localExpenses(m: ExpenseMonth) { return this.outbox.overMonth(m); }
  /** Sin red, o sin respuesta, queda en el dispositivo y se envía después. */
  createExpense(input: ExpenseInput): Observable<Expense> {
    const data = { ...input, uid: uid() };
    const keep = () => of(this.outbox.addExpense(data));
    if (!navigator.onLine) return this.e(keep());
    return this.e(this.sendExpense(data).pipe(catchError(err => (isOffline(err) ? keep() : throwError(() => err)))));
  }
  sendExpense(data: ExpenseInput & { uid: string }) { return this.http.post<Expense>(`${this.base}/expenses`, data).pipe(timeout(MARK_TIMEOUT_MS)); }
  updateExpense(id: number, data: Partial<ExpenseInput>): Observable<Expense> {
    if (id < 0) return this.e(of(this.outbox.updateExpense(id, data)!));
    return this.e(this.http.put<Expense>(`${this.base}/expenses/${id}`, data));
  }
  deleteExpense(id: number) {
    if (id < 0) { this.outbox.removeExpense(id); return this.e(of(undefined as void)); }
    return this.e(this.http.delete<void>(`${this.base}/expenses/${id}`));
  }
  recurringExpenses() { return this.http.get<{ items: RecurringExpense[]; monthly_cents: number; yearly_cents: number }>(`${this.base}/expenses/recurring`); }
  createRecurring(data: RecurringInput) { return this.e(this.http.post<RecurringExpense>(`${this.base}/expenses/recurring`, data)); }
  updateRecurring(id: number, data: RecurringInput) { return this.e(this.http.put<RecurringExpense>(`${this.base}/expenses/recurring/${id}`, data)); }
  deleteRecurring(id: number) { return this.e(this.http.delete<void>(`${this.base}/expenses/recurring/${id}`)); }
  createExpenseCategory(data: { name: string; emoji: string }) { return this.e(this.http.post<ExpenseCategory>(`${this.base}/expenses/categories`, data)); }
  updateExpenseCategory(id: number, data: { name: string; emoji: string }) { return this.e(this.http.put<ExpenseCategory>(`${this.base}/expenses/categories/${id}`, data)); }
  deleteExpenseCategory(id: number) { return this.e(this.http.delete<void>(`${this.base}/expenses/categories/${id}`)); }

  // Informe de tiempo
  timeReport(q: TimeQuery) { return this.http.get<TimeReport>(`${this.base}/time/report`, { params: params({ ...q }) }); }
  timeCsv(q: TimeQuery) { return this.http.get(`${this.base}/time/report.csv`, { params: params({ ...q }), responseType: 'blob' }); }
  saveTimeEntry(data: TimeEntryInput, id?: number) {
    return this.t(id ? this.http.put<{ id: number }>(`${this.base}/time/entries/${id}`, data) : this.http.post<{ id: number }>(`${this.base}/time/entries`, data));
  }
  deleteTimeEntry(id: number) { return this.t(this.http.delete<void>(`${this.base}/time/entries/${id}`)); }

  // Contactos
  contacts() { return this.http.get<Contact[]>(`${this.base}/contacts`); }
  contact(id: number) { return this.http.get<ContactDetail>(`${this.base}/contacts/${id}`); }
  createContact(data: ContactInput) { return this.http.post<ContactDetail>(`${this.base}/contacts`, data); }
  updateContact(id: number, data: ContactInput) { return this.http.put<ContactDetail>(`${this.base}/contacts/${id}`, data); }
  deleteContact(id: number) { return this.http.delete<void>(`${this.base}/contacts/${id}`); }
  importContacts(contacts: ContactImport[]) { return this.http.post<{ created: number; updated: number; skipped: number }>(`${this.base}/contacts/import`, { contacts }); }
  birthdays(start: string, end: string) { return this.http.get<BirthdayEvent[]>(`${this.base}/contacts/birthdays`, { params: params({ start, end }) }); }
  addGift(contactId: number, text: string) { return this.http.post<ContactDetail>(`${this.base}/contacts/${contactId}/gifts`, { text }); }
  giveGift(id: number, given: boolean) { return this.http.put<ContactDetail>(`${this.base}/contacts/gifts/${id}`, { given }); }
  deleteGift(id: number) { return this.http.delete<ContactDetail>(`${this.base}/contacts/gifts/${id}`); }
  addTalk(contactId: number, data: { day?: string; note?: string }) { return this.http.post<ContactDetail>(`${this.base}/contacts/${contactId}/talks`, data); }
  deleteTalk(id: number) { return this.http.delete<ContactDetail>(`${this.base}/contacts/talks/${id}`); }

  // Objetivos a largo plazo
  goals(status: GoalStatus | 'all' = 'active') { return this.http.get<Goal[]>(`${this.base}/goals`, { params: params({ status }) }); }
  goal(id: number) { return this.http.get<GoalDetail>(`${this.base}/goals/${id}`); }
  createGoal(data: { title: string; deadline?: string | null; color?: string; description?: string | null }) {
    return this.http.post<GoalDetail>(`${this.base}/goals`, data);
  }
  updateGoal(id: number, data: { title?: string; description?: string | null; color?: string; deadline?: string | null; archived?: boolean }) {
    return this.http.put<GoalDetail>(`${this.base}/goals/${id}`, data);
  }
  deleteGoal(id: number) { return this.http.delete<void>(`${this.base}/goals/${id}`).pipe(tap(() => this.xpChanged.next())); }
  completeGoal(id: number) { return this.http.post<GoalDetail>(`${this.base}/goals/${id}/complete`, null).pipe(tap(() => this.xpChanged.next())); }
  reopenGoal(id: number) { return this.http.post<GoalDetail>(`${this.base}/goals/${id}/reopen`, null).pipe(tap(() => this.xpChanged.next())); }
  addMilestone(goalId: number, title: string) { return this.http.post<GoalDetail>(`${this.base}/goals/${goalId}/milestones`, { title }); }
  updateMilestone(id: number, data: { title?: string; done?: boolean }) { return this.http.put<GoalDetail>(`${this.base}/goals/milestones/${id}`, data); }
  deleteMilestone(id: number) { return this.http.delete<GoalDetail>(`${this.base}/goals/milestones/${id}`); }
  linkGoal(goalId: number, kind: GoalLinkKind, ref_id: number) { return this.http.post<GoalDetail>(`${this.base}/goals/${goalId}/links`, { kind, ref_id }); }
  unlinkGoal(goalId: number, kind: GoalLinkKind, refId: number) { return this.http.delete<GoalDetail>(`${this.base}/goals/${goalId}/links/${kind}/${refId}`); }
  goalsFor(kind: GoalLinkKind, refId: number) {
    return this.http.get<{ id: number; title: string; color: string; status: GoalStatus }[]>(`${this.base}/goals/for/${kind}/${refId}`);
  }

  // Misiones, monedas y recompensas
  wallet() { return this.http.get<Wallet>(`${this.base}/game/wallet`); }
  buyFreeze() { return this.http.post<Wallet>(`${this.base}/game/freezes/buy`, null).pipe(tap(() => this.xpChanged.next())); }
  shop() { return this.http.get<Shop>(`${this.base}/game/shop`); }
  buyItem(id: string) { return this.http.post<Shop>(`${this.base}/game/shop/${id}/buy`, null); }
  wearItem(kind: ItemKind, item: string | null) { return this.http.put<Shop>(`${this.base}/game/shop/wearing`, { kind, item }); }
  missions() { return this.http.get<Missions>(`${this.base}/game/missions`); }
  claimMission(key: string) {
    return this.http.post<{ xp_gained: number; coins_gained: number; chest: boolean; wallet: Wallet }>(`${this.base}/game/missions/${key}/claim`, null)
      .pipe(tap(() => this.xpChanged.next()));
  }
  rewards(includeArchived = false) { return this.http.get<RewardItem[]>(`${this.base}/game/rewards`, { params: params({ include_archived: includeArchived }) }); }
  createReward(data: Partial<RewardItem>) { return this.http.post<RewardItem>(`${this.base}/game/rewards`, data); }
  updateReward(id: number, data: Partial<RewardItem>) { return this.http.put<RewardItem>(`${this.base}/game/rewards/${id}`, data); }
  deleteReward(id: number) { return this.http.delete<void>(`${this.base}/game/rewards/${id}`); }
  redeemReward(id: number) {
    return this.http.post<{ entry_id: number; reward: RewardItem; wallet: Wallet }>(`${this.base}/game/rewards/${id}/redeem`, null).pipe(tap(() => this.xpChanged.next()));
  }
  coinHistory() { return this.http.get<CoinEntry[]>(`${this.base}/game/coins/history`); }
  undoRedemption(entryId: number) { return this.http.delete<void>(`${this.base}/game/coins/${entryId}`).pipe(tap(() => this.xpChanged.next())); }

  // Progreso
  gameProfile() { return this.http.get<GameProfile>(`${this.base}/game/profile`); }
  gameHistory(days: number) { return this.http.get<GameHistory>(`${this.base}/game/history`, { params: params({ days }) }); }

  // Estadísticas y búsqueda
  overview(days: number) {
    return this.http.get<Overview>(`${this.base}/stats/overview`, { params: params({ days, tz_offset: -new Date().getTimezoneOffset() }) });
  }
  search(q: string) { return this.http.get<SearchResult[]>(`${this.base}/search`, { params: params({ q }) }); }

  // Google Calendar
  calendarStatus() { return this.http.get<CalendarStatus>(`${this.base}/calendar/status`); }
  calendarAuthUrl() { return this.http.get<{ url: string }>(`${this.base}/calendar/auth-url`); }
  calendarEvents(start: string, end: string) { return this.http.get<CalendarEvent[]>(`${this.base}/calendar/events`, { params: params({ start, end }) }); }
  calendarSync() { return this.t(this.http.post<{ synced: number; failed: number }>(`${this.base}/calendar/sync`, null)); }
  calendarSettings(data: { auto_sync?: boolean; calendar_id?: string }) { return this.http.put<CalendarStatus>(`${this.base}/calendar/settings`, data); }
  calendars() { return this.http.get<CalendarInfo[]>(`${this.base}/calendar/calendars`); }
  calendarDisconnect() { return this.http.delete<void>(`${this.base}/calendar/disconnect`); }
}
