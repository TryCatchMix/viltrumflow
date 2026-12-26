import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import { ApiService } from '../core/api.service';
import { BirthdayEvent, CalendarEvent, CalendarInfo, CalendarStatus, Task } from '../core/models';
import { ToastService } from '../core/toast.service';
import { addDays, parseDay, taskDay, taskTime, toDue, today, ymd } from '../core/util';
import { DayPlannerComponent } from '../shared/day-planner.component';
import { IconComponent } from '../shared/icon.component';
import { TaskDialogService } from '../shared/task-dialog.service';

interface Entry { key: string; title: string; time: string; kind: 'task' | 'google' | 'birthday'; done?: boolean; task?: Task; event?: CalendarEvent; contact?: number; }
const MONTH = new Intl.DateTimeFormat('es', { month: 'long', year: 'numeric' });
const LONG = new Intl.DateTimeFormat('es', { weekday: 'long', day: 'numeric', month: 'long' });
const SHORT_MONTH = new Intl.DateTimeFormat('es', { month: 'short' });
const pad = (n: number) => String(n).padStart(2, '0');
const mondayOf = (day: string) => addDays(day, -((parseDay(day).getDay() + 6) % 7));

@Component({
  selector: 'app-calendar',
  standalone: true,
  imports: [IconComponent, DayPlannerComponent],
  template: `
  <div class="page cal-page">
    <div class="page-head">
      <h1 class="month">{{ monthLabel() }}</h1>
      <div class="row">
        <button class="btn icon" (click)="shift(-1)" [attr.aria-label]="view() === 'month' ? 'Mes anterior' : view() === 'week' ? 'Semana anterior' : 'Día anterior'"><app-icon name="left" /></button>
        <button class="btn" (click)="goToday()">Hoy</button>
        <button class="btn icon" (click)="shift(1)" [attr.aria-label]="view() === 'month' ? 'Mes siguiente' : view() === 'week' ? 'Semana siguiente' : 'Día siguiente'"><app-icon name="right" /></button>
      </div>
      <div class="row" role="group" aria-label="Vista">
        <button class="btn sm" [class.active]="view() === 'month'" (click)="setView('month')">Mes</button>
        <button class="btn sm" [class.active]="view() === 'week'" (click)="setView('week')">Semana</button>
        <button class="btn sm" [class.active]="view() === 'day'" (click)="setView('day')">Día</button>
      </div>
      <span class="spacer"></span>
      <div class="legend row"><span><i class="task"></i> Tarea</span><span><i class="google"></i> Google Calendar</span>@if (birthdays().length) { <span><i class="birthday"></i> Cumpleaños</span> }</div>
    </div>

    @if (view() === 'day') {
      @for (b of dayBirthdays(); track b.contact_id) {
        <button class="card cake row" (click)="router.navigate(['/contacts', b.contact_id])"><app-icon name="cake" /> Cumple {{ b.turns ? b.turns + (b.turns === 1 ? ' año' : ' años') : 'años' }} <strong>{{ b.name }}</strong></button>
      }
      <app-day-planner [day]="selected()" [tasks]="tasks()" [events]="events()" />
    }
    <div class="layout" [hidden]="view() === 'day'">
      <div class="card grid" [class.week]="view() === 'week'" role="grid" [attr.aria-label]="monthLabel()">
        @for (d of weekdays; track d) { <div class="wd" role="columnheader">{{ d }}</div> }
        @for (c of cells(); track c.day) {
          <div class="cell" role="gridcell" [class.out]="!c.inMonth" [class.today]="c.day === todayStr" [class.sel]="c.day === selected()" [class.drop]="dropDay() === c.day"
               (dragover)="onDragOver($event, c.day)" (dragleave)="dropDay.set(null)" (drop)="onDrop($event, c.day)"
               (click)="selected.set(c.day)" (dblclick)="newTask(c.day)" tabindex="0" (keydown.enter)="selected.set(c.day)" [attr.aria-label]="c.aria">
            <span class="num">{{ c.num }}</span>
            @for (e of (view() === 'week' ? c.entries : c.entries.slice(0, 3)); track e.key) {
              <button class="ev" [class]="e.kind" [class.done]="e.done" [title]="e.title + (movable(e) ? ' — arrástrala a otro día para cambiar la fecha' : '')"
                      [attr.draggable]="movable(e)" (dragstart)="onDragStart($event, e)" (dragend)="dragging = null; dropDay.set(null)" (click)="openEntry(e, $event)">
                @if (e.time) { <b>{{ e.time }}</b> }{{ e.title }}
              </button>
            }
            @if (view() === 'month' && c.entries.length > 3) { <span class="more">+{{ c.entries.length - 3 }} más</span> }
          </div>
        }
      </div>

      <aside class="side">
        <section class="card box">
          <header class="row"><h2 class="cap">{{ selectedLabel() }}</h2><span class="spacer"></span>
            <button class="btn sm" (click)="setView('day')" title="Abrir el planificador por horas de este día"><app-icon name="clock" [size]="13" /> Planificar</button>
            <button class="btn sm" (click)="newTask(selected())"><app-icon name="plus" [size]="13" /> Tarea</button></header>
          @for (e of selectedEntries(); track e.key) {
            <button class="line row" (click)="openEntry(e, $event)">
              <i [class]="e.kind"></i><span class="truncate" [class.done]="e.done">{{ e.title }}</span><span class="spacer"></span>
              <span class="muted">{{ e.time || 'Todo el día' }}</span>
            </button>
          } @empty { <p class="muted">Nada este día. Haz doble clic en un día para crear una tarea.</p> }
        </section>

        <section class="card box">
          <h2>Google Calendar</h2>
          @if (status(); as s) {
            @if (!s.configured) {
              <p class="muted">La integración no está configurada en el servidor. Define <code>GOOGLE_CLIENT_ID</code> y <code>GOOGLE_CLIENT_SECRET</code> en el archivo <code>.env</code> (pasos en el README) y reinicia el backend.</p>
            } @else if (!s.connected) {
              <p class="muted">Conecta tu cuenta para ver tus eventos aquí y enviar a Google las tareas con fecha.</p>
              <button class="btn primary" (click)="connect()" [disabled]="busy()"><app-icon name="link" /> Conectar Google Calendar</button>
            } @else {
              <p><span class="ok"></span> Conectado como <strong>{{ s.email || 'tu cuenta de Google' }}</strong></p>
              <label class="row"><input type="checkbox" [checked]="s.auto_sync" (change)="setAuto($any($event.target).checked)" /> Sincronizar tareas automáticamente</label>
              @if (calendars().length > 1) {
                <label class="field">Calendario para las tareas
                  <select class="input" [value]="currentCalendar()" (change)="setCalendar($any($event.target).value)" [disabled]="busy()">
                    @for (c of calendars(); track c.id) { <option [value]="c.id" [selected]="c.id === currentCalendar()">{{ c.name }}{{ c.primary ? ' (principal)' : '' }}</option> }
                  </select>
                </label>
              } @else if (calendarsError()) { <p class="muted small">{{ calendarsError() }}</p> }
              <div class="row wrap">
                <button class="btn" (click)="sync()" [disabled]="busy()"><app-icon name="sync" /> {{ busy() ? 'Sincronizando…' : 'Sincronizar ahora' }}</button>
                <button class="btn ghost danger" (click)="disconnect()" [disabled]="busy()">Desconectar</button>
              </div>
              <p class="muted small">Las tareas con fecha se crean como eventos en tu calendario principal. Si allí mueves o renombras uno de esos eventos, la tarea se actualiza (tarda hasta 10 minutos, o al instante con «Sincronizar ahora»). El resto de tus eventos de Google se muestran aquí en modo lectura.</p>
            }
          } @else { <div class="skeleton" style="height:60px"></div> }
        </section>
      </aside>
    </div>
  </div>`,
  styles: [`
    .cal-page { max-width: 1400px; }
    .month { min-width: 190px; } .month::first-letter, .cap::first-letter { text-transform: uppercase; }
    .legend { gap: 14px; font-size: 12px; color: var(--text-2); span { display: inline-flex; align-items: center; gap: 6px; } }
    i.task, i.google, i.birthday { width: 9px; height: 9px; border-radius: 2px; flex: none; display: inline-block; }
    i.task { background: var(--accent); } i.google { background: var(--series-1); } i.birthday { background: var(--series-3); }
    .layout { display: grid; grid-template-columns: minmax(0, 1fr) 320px; gap: 14px; align-items: start; }
    .grid { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); overflow: hidden; }
    .wd { padding: 8px 10px; font-size: 12px; font-weight: 500; color: var(--text-3); border-bottom: 1px solid var(--border); }
    .grid.week .cell { min-height: 420px; } .cell.drop { background: var(--accent-soft); }
    .ev[draggable=true] { cursor: grab; }
    .cell { min-height: 108px; padding: 6px; border-right: 1px solid var(--border); border-bottom: 1px solid var(--border); display: flex; flex-direction: column; gap: 3px; cursor: pointer; min-width: 0;
      &:nth-child(7n) { border-right: none; } &:hover { background: var(--surface-2); } &.out .num { color: var(--text-3); opacity: .6; }
      &.sel { box-shadow: inset 0 0 0 2px var(--accent); } &.today .num { background: var(--accent); color: var(--on-accent); } }
    .num { width: 24px; height: 24px; border-radius: 50%; display: grid; place-content: center; font-size: 12.5px; font-weight: 500; font-variant-numeric: tabular-nums; }
    .ev { border: none; text-align: left; font-size: 12px; padding: 1px 6px; border-radius: 4px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; width: 100%; line-height: 1.5; color: var(--text);
      &.task { background: var(--accent-soft); border-left: 2px solid var(--accent); } &.google { background: color-mix(in srgb, var(--series-1) 18%, transparent); border-left: 2px solid var(--series-1); } &.birthday { background: color-mix(in srgb, var(--series-3) 18%, transparent); border-left: 2px solid var(--series-3); }
      &.done { text-decoration: line-through; opacity: .6; } &:hover { filter: brightness(1.15); } b { font-weight: 500; margin-right: 4px; color: var(--text-2); } }
    .more { font-size: 11px; color: var(--text-3); padding-left: 6px; }
    .cake { width: 100%; padding: 9px 14px; margin-bottom: 10px; text-align: left; app-icon { color: var(--series-3); } strong { font-weight: 600; } &:hover { background: var(--surface-2); } }
    .side { display: grid; gap: 14px; }
    .box { padding: 16px; display: grid; gap: 10px; }
    .line { background: none; border: none; text-align: left; padding: 5px 6px; margin: 0 -6px; border-radius: var(--radius-sm); width: calc(100% + 12px); font-size: 13px; &:hover { background: var(--surface-2); } .muted { font-size: 12px; white-space: nowrap; } }
    .done { text-decoration: line-through; color: var(--text-3); }
    .ok { display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: var(--good); margin-right: 4px; }
    .wrap { flex-wrap: wrap; } .small { font-size: 12px; }
    code { font: 12px var(--mono); background: var(--surface-2); padding: 1px 5px; border-radius: 4px; overflow-wrap: anywhere; }
    @media (max-width: 1000px) { .layout { grid-template-columns: minmax(0, 1fr); } .cell { min-height: 78px; } }
    @media (max-width: 600px) { .ev { font-size: 0; height: 6px; padding: 0; b { display: none; } } .cell { min-height: 58px; } .legend { display: none; } }
  `],
})
export class CalendarComponent implements OnInit {
  private api = inject(ApiService);
  private toast = inject(ToastService);
  private route = inject(ActivatedRoute);
  router = inject(Router);
  private dialog = inject(TaskDialogService);

  weekdays = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'];
  todayStr = today();
  month = signal(new Date(new Date().getFullYear(), new Date().getMonth(), 1));
  view = signal<'month' | 'week' | 'day'>((['week', 'day'].includes(localStorage.getItem('vf-cal-view') ?? '') ? localStorage.getItem('vf-cal-view') : 'month') as 'month' | 'week' | 'day');
  /** Lunes de la semana mostrada en la vista semanal. */
  weekStart = signal(mondayOf(today()));
  calendars = signal<CalendarInfo[]>([]);
  calendarsError = signal('');
  dropDay = signal<string | null>(null);
  dragging: Task | null = null;
  currentCalendar = computed(() => {
    const id = this.status()?.calendar_id ?? 'primary';
    return id === 'primary' ? this.calendars().find(c => c.primary)?.id ?? id : id;
  });
  selected = signal(today());
  tasks = signal<Task[]>([]);
  events = signal<CalendarEvent[]>([]);
  birthdays = signal<BirthdayEvent[]>([]);
  status = signal<CalendarStatus | null>(null);
  busy = signal(false);

  monthLabel = computed(() => {
    if (this.view() === 'month') return MONTH.format(this.month());
    if (this.view() === 'day') { const s = LONG.format(parseDay(this.selected())); return s.charAt(0).toUpperCase() + s.slice(1); }
    const a = parseDay(this.weekStart()), b = parseDay(addDays(this.weekStart(), 6));
    return `${a.getDate()}${a.getMonth() === b.getMonth() ? '' : ' ' + SHORT_MONTH.format(a)} – ${b.getDate()} ${SHORT_MONTH.format(b)} ${b.getFullYear()}`;
  });
  selectedLabel = computed(() => LONG.format(parseDay(this.selected())));

  /** Primer día visible: el lunes de la semana en que empieza el mes. */
  private gridStart = computed(() => {
    if (this.view() === 'week') return this.weekStart();
    if (this.view() === 'day') return this.selected();
    const m = this.month();
    return addDays(ymd(m), -((m.getDay() + 6) % 7));
  });

  private byDay = computed(() => {
    const map = new Map<string, Entry[]>();
    const put = (day: string, e: Entry) => { if (!map.has(day)) map.set(day, []); map.get(day)!.push(e); };
    const mirrored = new Set<number>();
    for (const t of this.tasks()) {
      const d = taskDay(t);
      if (!d) continue;
      mirrored.add(t.id);
      put(d, { key: 't' + t.id, title: t.title, time: taskTime(t), kind: 'task', done: t.status === 'completed', task: t });
    }
    for (const b of this.birthdays()) {
      put(b.day, { key: `b${b.contact_id}${b.day}`, title: `🎂 ${b.name}${b.turns ? ` (${b.turns})` : ''}`, time: '', kind: 'birthday', contact: b.contact_id });
    }
    for (const ev of this.events()) {
      if (ev.task_id && mirrored.has(ev.task_id)) continue;  // ya se muestra como tarea
      if (ev.all_day) {
        // Google usa fin exclusivo: un evento de varios días ocupa [start, end)
        for (let d = ev.start, i = 0; d < ev.end && i < 62; d = addDays(d, 1), i++) put(d, { key: `g${ev.id}${d}`, title: ev.title, time: '', kind: 'google', event: ev });
      } else {
        const s = new Date(ev.start);
        put(ymd(s), { key: 'g' + ev.id, title: ev.title, time: `${pad(s.getHours())}:${pad(s.getMinutes())}`, kind: 'google', event: ev });
      }
    }
    for (const list of map.values()) list.sort((a, b) => (a.time || '').localeCompare(b.time || '') || a.title.localeCompare(b.title));
    return map;
  });

  cells = computed(() => {
    const start = this.gridStart(), week = this.view() === 'week', m = this.month().getMonth(), by = this.byDay();
    return Array.from({ length: week ? 7 : 42 }, (_, i) => {
      const day = addDays(start, i), date = parseDay(day), entries = by.get(day) ?? [];
      return { day, num: date.getDate(), inMonth: week || date.getMonth() === m, entries, aria: `${LONG.format(date)}, ${entries.length} elementos` };
    });
  });
  dayBirthdays = computed(() => this.birthdays().filter(b => b.day === this.selected()));
  selectedEntries = computed(() => this.byDay().get(this.selected()) ?? []);

  constructor() { this.api.tasksChanged.pipe(takeUntilDestroyed()).subscribe(() => this.loadTasks()); }

  ngOnInit() {
    // Resultado del flujo OAuth (el backend redirige aquí con ?google=…)
    const q = this.route.snapshot.queryParamMap;
    if (q.get('view') === 'day') {
      const d = q.get('day');
      if (d && /^\d{4}-\d{2}-\d{2}$/.test(d)) this.selected.set(d);
      this.view.set('day');
    }
    const result = this.route.snapshot.queryParamMap.get('google');
    if (result) {
      if (result === 'connected') this.toast.success('Google Calendar conectado');
      else this.toast.error(result === 'denied' ? 'Has cancelado la conexión con Google' : 'No se pudo conectar con Google Calendar');
      this.router.navigate([], { queryParams: {}, replaceUrl: true });
    }
    this.loadTasks();
    this.loadBirthdays();
    this.api.calendarStatus().subscribe({ next: s => { this.status.set(s); this.loadEvents(); if (s.connected) this.loadCalendars(); }, error: e => this.toast.error(e) });
  }

  private loadTasks() { this.api.tasks().subscribe({ next: t => this.tasks.set(t), error: e => this.toast.error(e) }); }
  private loadBirthdays() {
    const start = this.gridStart(), end = addDays(start, this.view() === 'week' ? 6 : this.view() === 'day' ? 0 : 41);
    this.api.birthdays(start, end).subscribe({ next: b => this.birthdays.set(b), error: () => {} });  // un extra: el calendario sirve igual sin ellos
  }
  private loadEvents() {
    this.loadBirthdays();
    if (!this.status()?.connected) { this.events.set([]); return; }
    const start = parseDay(this.gridStart()), end = parseDay(addDays(this.gridStart(), this.view() === 'week' ? 7 : this.view() === 'day' ? 1 : 42));
    this.api.calendarEvents(start.toISOString(), end.toISOString()).subscribe({
      // Al pedir los eventos el servidor trae también lo que se haya movido o renombrado en Google
      next: e => { this.events.set(e); this.loadTasks(); },
      error: err => {
        this.toast.error(err, 'No se pudieron cargar los eventos de Google');
        if (err.status === 409) this.api.calendarStatus().subscribe(s => { this.status.set(s); this.events.set([]); });
      },
    });
  }

  shift(n: number) {
    if (this.view() === 'day') this.selected.set(addDays(this.selected(), n));
    else if (this.view() === 'week') this.weekStart.set(addDays(this.weekStart(), 7 * n));
    else { const m = this.month(); this.month.set(new Date(m.getFullYear(), m.getMonth() + n, 1)); }
    this.loadEvents();
  }
  goToday() {
    const d = new Date();
    this.month.set(new Date(d.getFullYear(), d.getMonth(), 1));
    this.weekStart.set(mondayOf(today()));
    this.selected.set(today());
    this.loadEvents();
  }
  setView(v: 'month' | 'week' | 'day') {
    if (v === 'week') this.weekStart.set(mondayOf(this.selected()));  // la semana del día seleccionado
    else if (v === 'month') { const d = parseDay(this.selected()); this.month.set(new Date(d.getFullYear(), d.getMonth(), 1)); }
    this.view.set(v);
    localStorage.setItem('vf-cal-view', v);
    this.loadEvents();
  }

  // ---- Arrastrar una tarea a otro día ----
  movable(e: Entry) { return !!e.task && e.task.can_edit && !e.task.pending; }
  onDragStart(ev: DragEvent, e: Entry) {
    if (!this.movable(e)) { ev.preventDefault(); return; }
    this.dragging = e.task!;
    ev.dataTransfer?.setData('text/plain', String(e.task!.id));
    if (ev.dataTransfer) ev.dataTransfer.effectAllowed = 'move';
  }
  onDragOver(ev: DragEvent, day: string) {
    if (!this.dragging) return;
    ev.preventDefault();
    if (this.dropDay() !== day) this.dropDay.set(day);
  }
  onDrop(ev: DragEvent, day: string) {
    ev.preventDefault();
    const t = this.dragging;
    this.dragging = null;
    this.dropDay.set(null);
    if (!t || taskDay(t) === day) return;
    const due = toDue(day, taskTime(t));  // conserva la hora si la tenía
    this.tasks.update(l => l.map(x => (x.id === t.id ? { ...x, ...due } : x)));  // optimista
    this.api.updateTask(t.id, due).subscribe({ error: e => { this.toast.error(e, 'No se pudo cambiar la fecha'); this.loadTasks(); } });
  }
  newTask(day: string) { this.dialog.create({ day }); }
  openEntry(e: Entry, ev: Event) {
    ev.stopPropagation();
    if (e.task) this.dialog.edit(e.task);
    else if (e.contact) this.router.navigate(['/contacts', e.contact]);
    else if (e.event?.html_link?.startsWith('https://')) window.open(e.event.html_link, '_blank', 'noopener');
  }

  connect() {
    this.busy.set(true);
    this.api.calendarAuthUrl().subscribe({ next: r => (location.href = r.url), error: e => { this.busy.set(false); this.toast.error(e); } });
  }
  sync() {
    this.busy.set(true);
    this.api.calendarSync().subscribe({
      next: r => { this.busy.set(false); this.toast.show(r.failed ? `${r.synced} tareas sincronizadas, ${r.failed} con error` : `${r.synced} tareas sincronizadas`, r.failed ? 'error' : 'success'); this.loadEvents(); },
      error: e => { this.busy.set(false); this.toast.error(e); this.api.calendarStatus().subscribe(s => this.status.set(s)); },
    });
  }
  setAuto(on: boolean) { this.api.calendarSettings({ auto_sync: on }).subscribe({ next: s => this.status.set(s), error: e => this.toast.error(e) }); }
  private loadCalendars() {
    this.api.calendars().subscribe({
      next: c => { this.calendars.set(c); this.calendarsError.set(''); },
      error: () => this.calendarsError.set('Para elegir otro calendario, desconecta y vuelve a conectar (hace falta un permiso nuevo).'),
    });
  }
  setCalendar(id: string) {
    if (id === this.currentCalendar()) return;
    this.busy.set(true);
    this.api.calendarSettings({ calendar_id: id }).subscribe({
      next: s => { this.status.set(s); this.sync(); },  // mueve los eventos de las tareas al calendario elegido
      error: e => { this.busy.set(false); this.toast.error(e); },
    });
  }
  disconnect() {
    if (!confirm('¿Desconectar Google Calendar? Los eventos ya creados en Google se conservan.')) return;
    this.api.calendarDisconnect().subscribe({
      next: () => { this.events.set([]); this.api.calendarStatus().subscribe(s => this.status.set(s)); this.toast.show('Google Calendar desconectado'); },
      error: e => this.toast.error(e),
    });
  }
}
