import { Component, ElementRef, OnDestroy, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Router, RouterLink } from '@angular/router';
import { ApiService } from '../core/api.service';
import { Project, Task } from '../core/models';
import { ToastService } from '../core/toast.service';
import { addDays, formatDay, isBlocked, isOverdue, parseDay, quoteList, taskDay, taskTime, toDue, today, waitingFor } from '../core/util';
import { IconComponent } from '../shared/icon.component';
import { TaskDialogService } from '../shared/task-dialog.service';

const ROW = 38, HEAD = 46, BAR = 20;
const ZOOMS = [{ id: 'days', label: 'Días', px: 34 }, { id: 'weeks', label: 'Semanas', px: 14 }, { id: 'months', label: 'Meses', px: 4 }] as const;
type Zoom = (typeof ZOOMS)[number]['id'];
type Edge = 'move' | 'start' | 'end';
interface Bar { task: Task; start: string; end: string; row: number; x: number; w: number; late: boolean; blocked: boolean; label: string; }

const between = (a: string, b: string) => Math.round((parseDay(b).getTime() - parseDay(a).getTime()) / 86_400_000);
const MONTH = new Intl.DateTimeFormat('es', { month: 'long', year: 'numeric' }), MONTH_SHORT = new Intl.DateTimeFormat('es', { month: 'short', year: '2-digit' });

/** Cronograma de un proyecto: cada tarea con fecha es una barra, y las flechas unen las que dependen unas de otras. */
@Component({
  selector: 'app-timeline',
  standalone: true,
  imports: [RouterLink, IconComponent],
  template: `
  <div class="page wide">
    <a class="back muted" routerLink="/projects"><app-icon name="left" [size]="14" /> Proyectos</a>
    <div class="page-head">
      <div><h1>{{ project()?.name ?? 'Cronograma' }}</h1><p>Las flechas van de cada tarea a la que la espera.</p></div>
      <span class="spacer"></span>
      <div class="row" role="group" aria-label="Escala">@for (z of zooms; track z.id) { <button class="btn sm" [class.on]="zoom() === z.id" [attr.aria-pressed]="zoom() === z.id" (click)="setZoom(z.id)">{{ z.label }}</button> }</div>
      <button class="btn sm" (click)="toToday()">Hoy</button>
      @if (project()?.role !== 'viewer') { <button class="btn primary" (click)="dialog.create({ project_id: +id() })"><app-icon name="plus" [size]="15" /> Tarea</button> }
    </div>

    @if (clashes().length) {
      <div class="card warn row"><app-icon name="alert" /><span class="grow">{{ clashText() }}</span>
        @if (project()?.role !== 'viewer') { <button class="btn sm" (click)="fix()" [disabled]="busy()">Ajustar fechas</button> }</div>
    }

    @if (tasks() === null) { <div class="skeleton" style="height:300px"></div> }
    @else if (bars().length) {
      <div class="card gantt" #scroller tabindex="0" role="region" aria-label="Cronograma">
        <div class="inner" [style.width]="'calc(var(--names) + ' + width() + 'px)'">
          <div class="head">
            <div class="corner"></div>
            <div class="scale" [style.width.px]="width()">
              @for (m of months(); track m.x) { <span class="month" [style.left.px]="m.x" [style.width.px]="m.w"><b>{{ m.label }}</b></span> }
              @for (t of ticks(); track t.x) { <span class="tick" [class.now]="t.now" [style.left.px]="t.x" [style.width.px]="t.w">{{ t.label }}</span> }
            </div>
          </div>
          <div class="body" [style.height.px]="bars().length * row">
            <div class="names">
              @for (b of bars(); track b.task.id) {
                <button class="name" [class.done]="b.task.status === 'completed'" (click)="dialog.edit(b.task)" [title]="b.task.title">
                  @if (b.task.status === 'completed') { <app-icon name="check" [size]="13" /> } @else if (b.late) { <app-icon class="late" name="alert" [size]="13" /> } @else if (b.blocked) { <app-icon name="lock" [size]="13" /> }
                  <span class="truncate">{{ b.task.title }}</span></button>
              }
            </div>
            <div class="plot" [style.width.px]="width()">
              @for (w of weekends(); track w) { <i class="off" [style.left.px]="w" [style.width.px]="px()"></i> }
              @for (b of bars(); track b.task.id) { <i class="line" [style.top.px]="(b.row + 1) * row - 1"></i> }
              <i class="today" [style.left.px]="todayX()"></i>
              <svg [attr.width]="width()" [attr.height]="bars().length * row" aria-hidden="true">
                <defs>
                  <marker id="tip" viewBox="0 0 6 6" refX="5" refY="3" markerWidth="6" markerHeight="6" orient="auto"><path d="M0 0L6 3L0 6z" fill="var(--text-3)" /></marker>
                  <marker id="tip-bad" viewBox="0 0 6 6" refX="5" refY="3" markerWidth="6" markerHeight="6" orient="auto"><path d="M0 0L6 3L0 6z" fill="var(--critical)" /></marker>
                </defs>
                @for (a of arrows(); track a.key) { <path class="arrow" [class.bad]="a.bad" [attr.d]="a.d" [attr.marker-end]="a.bad ? 'url(#tip-bad)' : 'url(#tip)'" /> }
              </svg>
              @for (b of bars(); track b.task.id) {
                <button class="bar" [class.done]="b.task.status === 'completed'" [class.late]="b.late" [class.fixed]="!b.task.can_edit" [class.drag]="dragging() === b.task.id"
                  [style.left.px]="b.x" [style.width.px]="b.w" [style.top.px]="b.row * row + barTop" [style.--c]="project()?.color"
                  [attr.aria-label]="b.label" [title]="b.label" (click)="open(b)" (pointerdown)="grab($event, b)" (keydown)="key($event, b)">
                  @if (b.task.can_edit) { <i class="grip l" data-edge="start"></i><i class="grip r" data-edge="end"></i> }
                </button>
              }
            </div>
          </div>
        </div>
      </div>
      <p class="muted small help mouse">Arrastra una barra para moverla, o sus extremos para alargarla. Con el teclado, ← y → la mueven un día y con Mayús cambian el día en que termina.</p>
      <p class="muted small help touch">Toca una tarea para cambiar sus fechas.</p>
    } @else {
      <div class="card empty"><h3>Aún no hay nada que dibujar</h3><p>{{ undated().length ? 'Ponle fecha a alguna tarea y aparecerá aquí.' : 'Crea las tareas del proyecto y ponles fecha.' }}</p></div>
    }

    @if (undated().length) {
      <section class="card loose"><h2>Sin fecha <span class="muted">{{ undated().length }}</span></h2>
        @for (t of undated(); track t.id) { <button class="row" (click)="dialog.edit(t)">@if (blocked(t)) { <app-icon name="lock" [size]="13" /> }<span class="grow">{{ t.title }}</span>
          @if (waiting(t).length) { <span class="muted small">Espera a {{ quote(waiting(t)) }}</span> }</button> }
      </section>
    }
  </div>`,
  styles: [`
    .wide { max-width: none; } .back { display: inline-flex; align-items: center; gap: 4px; margin-bottom: 10px; font-size: 13px; }
    .btn.on { background: var(--accent-soft); color: var(--accent-text); border-color: transparent; }
    .warn { padding: 10px 14px; margin-bottom: 12px; font-size: 13.5px; app-icon { color: var(--warning); } } .grow { flex: 1; min-width: 0; overflow-wrap: anywhere; }
    .gantt { --names: 210px; overflow: auto; max-height: calc(100vh - 250px); min-height: 160px; outline-offset: 2px; }
    .head { display: flex; position: sticky; top: 0; z-index: 4; background: var(--surface); height: ${HEAD}px; border-bottom: 1px solid var(--border); }
    .corner { width: var(--names); flex: none; position: sticky; left: 0; background: var(--surface); border-right: 1px solid var(--border); z-index: 1; }
    .scale { position: relative; font-size: 11.5px; color: var(--text-3); }
    .month { position: absolute; top: 5px; height: 18px; overflow: clip; white-space: nowrap; border-left: 1px solid var(--border); b { display: inline-block; position: sticky; left: var(--names); padding: 0 6px; font-weight: 500; color: var(--text-2); } }
    .tick { position: absolute; top: 24px; text-align: center; font-variant-numeric: tabular-nums; &.now { color: var(--accent-text); font-weight: 700; } }
    .body { display: flex; }
    .names { width: var(--names); flex: none; position: sticky; left: 0; z-index: 3; background: var(--surface); border-right: 1px solid var(--border); }
    .name { display: flex; align-items: center; gap: 6px; width: 100%; height: ${ROW}px; padding: 0 12px; border: none; border-bottom: 1px solid var(--grid); background: none; color: var(--text); font-size: 13.5px; text-align: left; cursor: pointer;
      app-icon { color: var(--text-3); flex: none; } .late { color: var(--critical); } &:hover { background: var(--surface-2); } &.done { color: var(--text-3); } }
    .plot { position: relative; flex: none; svg { position: absolute; inset: 0; pointer-events: none; } }
    .off, .line, .today { position: absolute; pointer-events: none; } .off { top: 0; bottom: 0; background: var(--surface-2); opacity: .7; } .line { left: 0; right: 0; height: 1px; background: var(--grid); }
    .today { top: 0; bottom: 0; width: 2px; background: var(--accent); opacity: .55; }
    .arrow { fill: none; stroke: var(--text-3); stroke-width: 1.5; &.bad { stroke: var(--critical); stroke-dasharray: 4 3; } }
    .bar { position: absolute; height: ${BAR}px; border: none; border-radius: 5px; background: var(--c, var(--accent)); cursor: grab; padding: 0; touch-action: pan-x pan-y;
      &.done { opacity: .4; } &.late { box-shadow: 0 0 0 2px var(--surface), 0 0 0 4px var(--critical); } &.fixed { cursor: pointer; } &.drag { cursor: grabbing; opacity: .8; }
      &:focus-visible { outline: 2px solid var(--accent-text); outline-offset: 3px; } }
    .grip { position: absolute; top: 0; bottom: 0; width: 8px; cursor: ew-resize; &.l { left: -2px; } &.r { right: -2px; } }
    .help { margin: 8px 2px 0; } .touch { display: none; } @media (pointer: coarse) { .touch { display: block; } .mouse { display: none; } } .small { font-size: 12.5px; }
    .loose { margin-top: 16px; padding: 14px 16px 8px; h2 { font-size: 15px; margin-bottom: 6px; } button { width: 100%; padding: 7px 0; border: none; background: none; color: var(--text); text-align: left; font-size: 14px; cursor: pointer; &:hover { color: var(--accent-text); } app-icon { color: var(--text-3); } } }
    @media (max-width: 760px) { .gantt { --names: 118px; max-height: none; } .name { padding: 0 8px; font-size: 12.5px; } }
  `],
})
export class TimelineComponent implements OnDestroy {
  private api = inject(ApiService);
  private toast = inject(ToastService);
  private router = inject(Router);
  dialog = inject(TaskDialogService);
  /** Parámetro de ruta (/projects/:id/timeline) */
  readonly id = input.required<string>();
  private scroller = viewChild<ElementRef<HTMLElement>>('scroller');

  project = signal<Project | null>(null);
  tasks = signal<Task[] | null>(null);
  busy = signal(false);
  dragging = signal<number | null>(null);
  /** Fechas cambiadas en pantalla que aún no ha confirmado el servidor. */
  private moved = signal(new Map<number, { start: string; end: string }>());
  private timers = new Map<number, ReturnType<typeof setTimeout>>();
  private justDragged = false;
  private placed = false;

  zooms = ZOOMS; row = ROW; barTop = (ROW - BAR) / 2;
  zoom = signal<Zoom>('days');
  private zoomChosen = false;
  px = computed(() => ZOOMS.find(z => z.id === this.zoom())!.px);
  blocked = isBlocked; waiting = waitingFor; quote = quoteList;

  private dated = computed(() => (this.tasks() ?? []).filter(t => t.due_date).map(t => {
    const end = taskDay(t)!, m = this.moved().get(t.id);
    return { task: t, start: m?.start ?? (t.start_date && t.start_date < end ? t.start_date : end), end: m?.end ?? end };
  }));
  undated = computed(() => (this.tasks() ?? []).filter(t => !t.due_date && t.status !== 'completed'));
  /** El orden y los límites salen de lo guardado: mientras se arrastra, las filas no saltan. */
  private range = computed(() => {
    const d = (this.tasks() ?? []).filter(t => t.due_date), days = d.flatMap(t => [t.start_date ?? taskDay(t)!, taskDay(t)!]);
    days.push(today());
    days.sort();
    const from = addDays(days[0], -5), to = addDays(days[days.length - 1], 21);
    return { from, days: Math.max(between(from, to) + 1, this.zoom() === 'months' ? 300 : this.zoom() === 'weeks' ? 100 : 45) };
  });
  width = computed(() => this.range().days * this.px());
  private x = (day: string) => between(this.range().from, day) * this.px();
  todayX = computed(() => this.x(today()) + this.px() / 2 - 1);

  bars = computed<Bar[]>(() => {
    const key = (t: Task) => `${t.start_date ?? taskDay(t)}|${taskDay(t)}`;
    return this.dated().sort((a, b) => key(a.task).localeCompare(key(b.task)) || a.task.id - b.task.id).map((d, row) => {
      const late = isOverdue(d.task), blocked = isBlocked(d.task), when = d.start === d.end ? formatDay(d.end) : `del ${formatDay(d.start)} al ${formatDay(d.end)}`;
      const notes = [d.task.status === 'completed' ? 'hecha' : late ? 'atrasada' : '', blocked ? `espera a ${quoteList(waitingFor(d.task))}` : ''].filter(Boolean);
      return { ...d, row, x: this.x(d.start) + 1, w: Math.max(this.x(d.end) + this.px() - this.x(d.start) - 2, 6), late, blocked, label: [`${d.task.title}: ${when}`, ...notes].join(', ') };
    });
  });
  private links = computed(() => {
    const at = new Map(this.bars().map(b => [b.task.id, b])), open = (b: Bar) => b.task.status !== 'completed' && b.task.status !== 'archived';
    return this.bars().flatMap(to => (to.task.blocked_by ?? []).flatMap(x => { const from = at.get(x.id); return from ? [{ from, to, bad: open(from) && open(to) && to.start < from.end }] : []; }));
  });
  clashes = computed(() => this.links().filter(l => l.bad));
  clashText = computed(() => {
    const names = [...new Set(this.clashes().map(l => l.to.task.title))];
    return names.length === 1 ? `«${names[0]}» empieza antes de que acabe la tarea a la que espera.` : `${quoteList(names)} empiezan antes de que acaben las tareas a las que esperan.`;
  });
  arrows = computed(() => this.links().map(({ from, to, bad }) => {
    const y = (b: Bar) => b.row * ROW + ROW / 2, x1 = from.x + from.w, x2 = to.x - 2, y1 = y(from), y2 = y(to), gap = 8;
    // Si no cabe de frente, rodea por el hueco entre filas
    const mid = y1 + (y2 > y1 ? ROW / 2 : -ROW / 2);
    const d = x2 - x1 >= gap * 2 ? `M${x1} ${y1}H${x1 + gap}V${y2}H${x2}` : `M${x1} ${y1}H${x1 + gap}V${mid}H${x2 - gap}V${y2}H${x2}`;
    return { key: `${from.task.id}-${to.task.id}`, d, bad };
  }));

  months = computed(() => {
    const { from, days } = this.range(), out: { x: number; w: number; label: string }[] = [];
    for (let i = 0; i < days;) {
      const d = parseDay(addDays(from, i)), n = Math.min(new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate() - d.getDate() + 1, days - i), w = n * this.px();
      out.push({ x: i * this.px(), w, label: w > 110 ? MONTH.format(d) : w > 40 ? MONTH_SHORT.format(d) : '' });
      i += n;
    }
    return out;
  });
  ticks = computed(() => {
    const { from, days } = this.range(), z = this.zoom(), t = today(), out: { x: number; w: number; label: string; now: boolean }[] = [];
    if (z === 'months') return out;
    for (let i = 0; i < days; i++) {
      const day = addDays(from, i), d = parseDay(day);
      if (z === 'days') out.push({ x: i * this.px(), w: this.px(), label: String(d.getDate()), now: day === t });
      else if (d.getDay() === 1) out.push({ x: i * this.px(), w: this.px() * 2, label: String(d.getDate()), now: false });
    }
    return out;
  });
  weekends = computed(() => {
    const { from, days } = this.range();
    return this.zoom() === 'months' ? [] : Array.from({ length: days }, (_, i) => i).filter(i => parseDay(addDays(from, i)).getDay() % 6 === 0).map(i => i * this.px());
  });

  constructor() {
    effect(() => {
      const id = Number(this.id());
      untracked(() => {
        this.tasks.set(null); this.project.set(null); this.placed = false;
        this.api.project(id).subscribe({ next: p => this.project.set(p), error: e => { this.toast.error(e, 'No se pudo abrir el proyecto'); this.router.navigate(['/projects']); } });
        this.load();
      });
    });
    this.api.tasksChanged.pipe(takeUntilDestroyed()).subscribe(() => this.load());
    this.api.synced.pipe(takeUntilDestroyed()).subscribe(() => this.load());
    effect(() => { if (this.scroller() && this.bars().length && !this.placed) { this.placed = true; requestAnimationFrame(() => this.toToday()); } });
  }
  ngOnDestroy() { for (const [id, t] of this.timers) { clearTimeout(t); this.save(id); } this.stopDrag?.(); }

  private load() {
    const id = Number(this.id());
    this.api.tasks({ project_id: id }).subscribe({
      next: l => {
        if (id !== Number(this.id())) return;
        const list = l.filter(t => t.project_id === id);
        if (this.tasks() === null && !this.zoomChosen) this.zoom.set(this.fitting(list));
        this.tasks.set(list);
        // Ya vienen con las fechas nuevas; las que siguen esperando a enviarse conservan las suyas
        this.moved.update(m => new Map([...m].filter(([k]) => this.timers.has(k) || this.dragging() === k)));
      },
      error: e => { this.toast.error(e, 'No se pudieron cargar las tareas'); this.tasks.update(t => t ?? []); },
    });
  }
  private fitting(list: Task[]): Zoom {
    const days = list.filter(t => t.due_date && t.status !== 'completed').map(t => taskDay(t)!).sort(), span = days.length ? between(days[0], days[days.length - 1]) : 0;
    return span > 180 ? 'months' : span > 45 ? 'weeks' : 'days';
  }
  setZoom(z: Zoom) { this.zoomChosen = true; this.zoom.set(z); setTimeout(() => this.toToday()); }
  toToday() {
    const el = this.scroller()?.nativeElement;
    if (el) el.scrollLeft = Math.max(0, this.todayX() - (el.clientWidth > 600 ? 220 : 60));
  }

  open(b: Bar) { if (this.justDragged) { this.justDragged = false; return; } this.dialog.edit(b.task); }

  private stopDrag?: () => void;
  /** Con el dedo no se arrastra: chocaría con desplazar la pantalla. Se toca la barra y se cambia la fecha en la ficha. */
  grab(e: PointerEvent, b: Bar) {
    this.justDragged = false;
    if (!b.task.can_edit || b.task.pending || e.button !== 0 || e.pointerType === 'touch') return;
    const edge = ((e.target as HTMLElement).dataset['edge'] ?? 'move') as Edge, x0 = e.clientX, el = this.scroller()!.nativeElement, s0 = el.scrollLeft;
    let last = 0;
    const move = (ev: PointerEvent) => {
      const n = Math.round((ev.clientX - x0 + el.scrollLeft - s0) / this.px());
      if (n === last) return;
      last = n;
      this.justDragged = true;
      this.dragging.set(b.task.id);
      this.place(b, edge, n);
    };
    const end = (save: boolean) => {
      this.stopDrag?.();
      if (this.dragging() !== b.task.id) return;
      this.dragging.set(null);
      if (save && last) this.save(b.task.id);
      else this.forget(b.task.id);
      // Si se suelta fuera de la barra no llega ningún «click» que lo consuma
      setTimeout(() => (this.justDragged = false));
    };
    const up = () => end(true), cancel = () => end(false), esc = (k: KeyboardEvent) => { if (k.key === 'Escape') cancel(); };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', cancel); window.addEventListener('keydown', esc);
    this.stopDrag = () => {
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', cancel); window.removeEventListener('keydown', esc);
      this.stopDrag = undefined;
    };
  }
  key(e: KeyboardEvent, b: Bar) {
    const n = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!n || !b.task.can_edit || b.task.pending) return;
    e.preventDefault();
    b = this.bars().find(x => x.task.id === b.task.id) ?? b;  // la pintada puede ir por detrás si se pulsa muy seguido
    this.place(b, e.shiftKey ? 'end' : 'move', n);
    clearTimeout(this.timers.get(b.task.id));  // varias pulsaciones seguidas se guardan una vez
    this.timers.set(b.task.id, setTimeout(() => this.save(b.task.id), 600));
  }
  private place(b: Bar, edge: Edge, n: number) {
    let start = edge === 'end' ? b.start : addDays(b.start, n), end = edge === 'start' ? b.end : addDays(b.end, n);
    if (start > end) { if (edge === 'start') start = end; else end = start; }
    this.moved.update(m => new Map(m).set(b.task.id, { start, end }));
  }
  private forget(id: number) { this.moved.update(m => { const n = new Map(m); n.delete(id); return n; }); }
  private save(id: number) {
    this.timers.delete(id);
    const t = this.tasks()?.find(x => x.id === id), m = this.moved().get(id);
    if (!t || !m) return;
    if (m.end === taskDay(t) && m.start === (t.start_date ?? m.end)) { this.forget(id); return; }
    this.api.updateTask(id, { ...toDue(m.end, taskTime(t)), start_date: m.start < m.end ? m.start : null }).subscribe({
      error: e => { this.toast.error(e, 'No se pudo cambiar la fecha'); this.forget(id); },
    });
  }

  fix() {
    if (!confirm('Se retrasarán las tareas que empiezan antes de tiempo, y las que dependan de ellas, lo justo para respetar el orden. Cada una conserva su duración.')) return;
    this.busy.set(true);
    this.api.reschedule(Number(this.id())).subscribe({
      next: r => { this.busy.set(false); this.toast.success(r.moved.length === 1 ? `Movida ${quoteList(r.moved)}` : `${r.moved.length} tareas movidas`); },
      error: e => { this.busy.set(false); this.toast.error(e, 'No se pudieron ajustar las fechas'); },
    });
  }
}
