import { Component, HostListener, computed, effect, inject, signal, untracked } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ApiService } from '../core/api.service';
import { Project, Task, TimeEntry, TimeQuery, TimeReport, TimeSource } from '../core/models';
import { ToastService } from '../core/toast.service';
import { addDays, formatDay, formatDuration, parseDay, parseDuration, today, ymd } from '../core/util';
import { Bar, BarListComponent } from '../shared/bar-list.component';
import { IconComponent } from '../shared/icon.component';
import { StackSeries, StackedColumnsComponent } from '../shared/stacked-columns.component';

const SOURCE: Record<TimeSource, { label: string; color: string }> = {
  pomodoro: { label: 'Concentración', color: 'var(--series-1)' }, timer: { label: 'Cronómetro', color: 'var(--series-2)' }, manual: { label: 'A mano', color: 'var(--series-3)' },
};
const SOURCES = Object.keys(SOURCE) as TimeSource[];
const monday = (day: string) => addDays(day, -((parseDay(day).getDay() + 6) % 7));
const month = (offset: number) => { const d = new Date(); return { start: ymd(new Date(d.getFullYear(), d.getMonth() + offset, 1)), end: ymd(new Date(d.getFullYear(), d.getMonth() + offset + 1, 0)) }; };
const PRESETS: { label: string; range: () => { start: string; end: string } }[] = [
  { label: 'Esta semana', range: () => ({ start: monday(today()), end: addDays(monday(today()), 6) }) },
  { label: 'Semana pasada', range: () => ({ start: addDays(monday(today()), -7), end: addDays(monday(today()), -1) }) },
  { label: 'Este mes', range: () => month(0) },
  { label: 'Mes pasado', range: () => month(-1) },
  { label: '90 días', range: () => ({ start: addDays(today(), -89), end: today() }) },
];
const WEEKDAY = new Intl.DateTimeFormat('es', { weekday: 'short' }), LONG = new Intl.DateTimeFormat('es', { weekday: 'long', day: 'numeric', month: 'long' });
const MONTH = new Intl.DateTimeFormat('es', { month: 'short' }), MONTH_LONG = new Intl.DateTimeFormat('es', { month: 'long', year: 'numeric' }), DAY = new Intl.DateTimeFormat('es', { day: 'numeric', month: 'short' });
const TOP = 8;

interface Draft { id?: number; source: TimeSource; day: string; time: string; title: string; task_id: number | null; project_id: number | null; tags: string; }

@Component({
  selector: 'app-time',
  standalone: true,
  imports: [FormsModule, IconComponent, BarListComponent, StackedColumnsComponent],
  template: `
  <div class="page">
    <div class="page-head">
      <div><h1>Informe de tiempo</h1><p>Concentración, cronómetro de las tareas y horas apuntadas a mano.</p></div>
      <span class="spacer"></span>
      <button class="btn" (click)="download()" [disabled]="!r()?.seconds || downloading()"><app-icon name="download" [size]="15" /> CSV</button>
      <button class="btn primary" (click)="open()"><app-icon name="plus" [size]="15" /> Apuntar tiempo</button>
    </div>

    <div class="filters">
      <div class="row wrap" role="group" aria-label="Periodo">@for (p of presets; track p.label) { <button class="btn sm" [class.on]="isPreset(p)" [attr.aria-pressed]="isPreset(p)" (click)="use(p)">{{ p.label }}</button> }</div>
      <div class="row wrap">
        <input class="input date" type="date" aria-label="Desde" [ngModel]="start()" (ngModelChange)="setStart($event)" [max]="end()" />
        <span class="muted">a</span>
        <input class="input date" type="date" aria-label="Hasta" [ngModel]="end()" (ngModelChange)="setEnd($event)" [min]="start()" />
        <select class="input sel" aria-label="Proyecto" [ngModel]="project()" (ngModelChange)="project.set($event)"><option [ngValue]="null">Todos los proyectos</option><option [ngValue]="0">Sin proyecto</option>
          @for (p of projects(); track p.id) { <option [ngValue]="p.id">{{ p.name }}</option> }</select>
        <select class="input sel" aria-label="Etiqueta" [ngModel]="tag()" (ngModelChange)="tag.set($event)"><option value="">Todas las etiquetas</option>
          @for (t of tagOptions(); track t) { <option [value]="t">#{{ t }}</option> }</select>
      </div>
    </div>

    @if (r(); as rep) {
      <div class="kpis" [class.stale]="loading()">
        <div class="card"><span class="muted">Total</span><strong>{{ dur(rep.seconds) }}</strong></div>
        <div class="card"><span class="muted">Días con tiempo</span><strong>{{ rep.days.length }}</strong></div>
        <div class="card"><span class="muted">Media por día con tiempo</span><strong>{{ dur(rep.days.length ? rep.seconds / rep.days.length : 0) }}</strong></div>
      </div>
      @if (rep.seconds) {
        <section class="card box"><h2>{{ columns().title }}</h2>
          <app-stacked-columns [labels]="columns().labels" [titles]="columns().titles" [series]="columns().series" [unit]="3600" [value]="dur" [axis]="hours" [selected]="picked()" [label]="columns().title" (pick)="pick($event)" /></section>
        <div class="three">
          <section class="card box"><h2>Por proyecto</h2><app-bar-list [tall]="true" [bars]="byProject()" /></section>
          <section class="card box"><h2>Por tarea</h2><app-bar-list [tall]="true" [bars]="byTask()" /></section>
          <section class="card box"><h2>Por etiqueta</h2><app-bar-list [tall]="true" [bars]="byTag()" empty="Nada de este periodo tiene etiquetas" />
            @if (manyTags()) { <p class="muted small">Lo que tiene varias etiquetas cuenta en cada una.</p> }</section>
        </div>
        <section class="card box list">
          <div class="row"><h2>Detalle</h2><span class="spacer"></span>@if (picked() >= 0) { <button class="btn sm" (click)="picked.set(-1)">{{ columns().titles[picked()] }} <app-icon name="x" [size]="12" /></button> }</div>
          @for (g of groups(); track g.day) {
            <h3 class="row">{{ g.title }}<span class="spacer"></span><span class="muted">{{ dur(g.seconds) }}</span></h3>
            <ul>@for (e of g.entries; track $index) {
              <li class="row"><i class="dot" [style.background]="source[e.source].color" [title]="source[e.source].label"></i>
                <span class="grow"><span>{{ e.title }}</span><span class="muted small">{{ detail(e) }}</span></span>
                <span class="num">{{ dur(e.seconds) }}</span>
                @if (e.id) { <button class="btn ghost icon sm" (click)="open(e)" [attr.aria-label]="'Editar ' + e.title"><app-icon name="edit" [size]="14" /></button> } @else { <span class="hole"></span> }</li>
            }</ul>
          }
          @if (rep.entries.length >= 1000) { <p class="muted small">Se muestran los 1000 apuntes más recientes. En el CSV están todos.</p> }
        </section>
      } @else {
        <div class="card empty"><h3>No hay tiempo registrado {{ filtered() ? 'con ese filtro' : 'en este periodo' }}</h3>
          <p>Se apunta solo con los bloques de Enfoque y con el cronómetro de cada tarea. Una reunión o algo hecho lejos de la pantalla, con «Apuntar tiempo».</p></div>
      }
    } @else { <div class="skeleton" style="height:300px"></div> }
  </div>

  @if (draft(); as d) {
    <div class="backdrop" (click)="draft.set(null)">
      <form class="modal" role="dialog" [attr.aria-label]="d.id ? 'Editar tiempo' : 'Apuntar tiempo'" (click)="$event.stopPropagation()" (ngSubmit)="save()">
        <h2>{{ d.id ? 'Editar tiempo' : 'Apuntar tiempo' }}</h2>
        <div class="two">
          <label class="field">Cuánto <input class="input" name="time" [(ngModel)]="d.time" placeholder="1:30, 45 min, 2 h" maxlength="20" autocomplete="off" required [attr.aria-describedby]="'read'" /></label>
          <label class="field">Día <input class="input" type="date" name="day" [(ngModel)]="d.day" [max]="todayStr" required /></label>
        </div>
        <p id="read" class="small" [class.muted]="!d.time || minutes()" aria-live="polite">{{ minutes() ? 'Son ' + dur(minutes()! * 60) : d.time ? 'Escríbelo como 1:30, 45 min o 2 h (24 h como máximo)' : 'Un número solo son minutos.' }}</p>
        <label class="field">Tarea <select class="input" name="task" [(ngModel)]="d.task_id"><option [ngValue]="null">Ninguna: algo suelto</option>
          @for (t of taskOptions(); track t.id) { <option [ngValue]="t.id">{{ t.title }}</option> }</select></label>
        @if (d.task_id === null) {
          <label class="field">Qué hiciste <input class="input" name="title" [(ngModel)]="d.title" maxlength="200" placeholder="Reunión con el cliente" /></label>
          <div class="two">
            <label class="field">Proyecto (opcional) <select class="input" name="project" [(ngModel)]="d.project_id"><option [ngValue]="null">Sin proyecto</option>
              @for (p of projects(); track p.id) { <option [ngValue]="p.id">{{ p.name }}</option> }</select></label>
            <label class="field">Etiquetas (opcional) <input class="input" name="tags" [(ngModel)]="d.tags" placeholder="reuniones, web" /></label>
          </div>
        } @else { <p class="muted small">También se suma al tiempo dedicado de la tarea.</p> }
        <div class="actions">@if (d.id) { <button type="button" class="btn danger" (click)="remove(d.id)" [disabled]="busy()">Eliminar</button><span class="spacer"></span> }
          <button type="button" class="btn" (click)="draft.set(null)">Cancelar</button><button class="btn primary" [disabled]="!valid() || busy()">Guardar</button></div>
      </form>
    </div>
  }`,
  styles: [`
    .filters { display: grid; gap: 8px; margin-bottom: 14px; } .wrap { flex-wrap: wrap; } .date { width: 148px; } .sel { width: auto; max-width: 210px; }
    .btn.on { background: var(--accent-soft); color: var(--accent-text); border-color: transparent; }
    .kpis { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 14px; margin-bottom: 14px; transition: opacity .15s; &.stale { opacity: .6; } .card { padding: 12px 16px; display: grid; gap: 2px; align-content: space-between; } span { font-size: 12.5px; } strong { font-size: 24px; font-weight: 600; font-variant-numeric: tabular-nums; } }
    .box { padding: 16px 18px; display: grid; gap: 12px; align-content: start; min-width: 0; h2 { font-size: 15px; } }
    .three { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 14px; margin: 14px 0; }
    .list { gap: 4px; h3 { font-size: 13px; margin-top: 12px; padding-bottom: 4px; border-bottom: 1px solid var(--border); } ul { list-style: none; margin: 0; padding: 0; } li { padding: 6px 0; gap: 10px; } }
    .dot { width: 9px; height: 9px; border-radius: 50%; flex: none; } .grow { flex: 1; min-width: 0; display: grid; overflow-wrap: anywhere; } .small { font-size: 12.5px; } .num { font-variant-numeric: tabular-nums; white-space: nowrap; } .hole { width: 28px; flex: none; }
    .two { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; } #read { margin-top: -6px; }
    @media (max-width: 980px) { .three { grid-template-columns: minmax(0, 1fr); } }
    @media (max-width: 560px) { .kpis { gap: 8px; .card { padding: 10px; } strong { font-size: 17px; } span { font-size: 11.5px; } } .date { flex: 1 1 38%; min-width: 0; } .sel { flex: 1 1 42%; min-width: 0; max-width: none; } }
  `],
})
export class TimeComponent {
  private api = inject(ApiService);
  private toast = inject(ToastService);
  presets = PRESETS; source = SOURCE; todayStr = today();
  start = signal(PRESETS[0].range().start);
  end = signal(PRESETS[0].range().end);
  project = signal<number | null>(null);
  tag = signal('');
  r = signal<TimeReport | null>(null);
  loading = signal(false);
  downloading = signal(false);
  busy = signal(false);
  projects = signal<Project[]>([]);
  private tasks = signal<Task[]>([]);
  picked = signal(-1);
  draft = signal<Draft | null>(null);
  filtered = computed(() => this.project() !== null || !!this.tag());
  private query = computed<TimeQuery>(() => ({ start: this.start(), end: this.end(), project_id: this.project(), tag: this.tag() }));

  dur = (s: number) => formatDuration(Math.round(s / 60) * 60 || (s ? 60 : 0)).replace(/^0 s$/, '0 min');
  hours = (s: number) => `${(s / 3600).toLocaleString('es', { maximumFractionDigits: 1 })} h`;

  constructor() {
    effect(() => { const q = this.query(); untracked(() => { this.picked.set(-1); this.load(q); }); });
    this.api.tasksChanged.pipe(takeUntilDestroyed()).subscribe(() => this.load(this.query()));
    this.api.projects().subscribe({ next: p => this.projects.set(p), error: () => {} });
  }
  @HostListener('document:keydown.escape') onEsc() { this.draft.set(null); }

  private load(q: TimeQuery) {
    this.loading.set(true);
    this.api.timeReport(q).subscribe({
      next: r => { if (q === this.query()) { this.r.set(r); this.loading.set(false); } },  // la respuesta de un filtro anterior no pisa la actual
      error: e => { if (q === this.query()) { this.loading.set(false); this.toast.error(e, 'No se pudo cargar el informe'); } },
    });
  }

  // ---- Periodo ----
  isPreset(p: (typeof PRESETS)[number]) { const x = p.range(); return x.start === this.start() && x.end === this.end(); }
  use(p: (typeof PRESETS)[number]) { const x = p.range(); this.start.set(x.start); this.end.set(x.end); }
  setStart(d: string) { if (d) { this.start.set(d); if (this.end() < d) this.end.set(d); this.fit('end'); } }
  setEnd(d: string) { if (d) { this.end.set(d); if (this.start() > d) this.start.set(d); this.fit('start'); } }
  /** El servidor admite un año como máximo: se acorta por el otro extremo. */
  private fit(edge: 'start' | 'end') {
    if (addDays(this.start(), 365) >= this.end()) return;
    if (edge === 'end') this.end.set(addDays(this.start(), 365)); else this.start.set(addDays(this.end(), -365));
    this.toast.show('El periodo puede ser de un año como máximo');
  }
  tagOptions = computed(() => [...new Set([...(this.tag() ? [this.tag()] : []), ...(this.r()?.tags ?? [])])].sort());

  // ---- Gráficos ----
  /** Una columna por día, por semana o por mes según lo largo que sea el periodo. */
  private buckets = computed(() => {
    const rep = this.r();
    if (!rep) return { kind: 'day' as const, list: [] as string[], of: (d: string) => d };
    const days = Math.round((parseDay(rep.end).getTime() - parseDay(rep.start).getTime()) / 86_400_000) + 1;
    const kind = days <= 31 ? 'day' as const : days <= 120 ? 'week' as const : 'month' as const;
    const of = kind === 'day' ? (d: string) => d : kind === 'week' ? monday : (d: string) => d.slice(0, 7);
    const list: string[] = [];
    for (let d = rep.start; d <= rep.end; d = addDays(d, 1)) { const b = of(d); if (list[list.length - 1] !== b) list.push(b); }
    return { kind, list, of };
  });
  columns = computed(() => {
    const { kind, list, of } = this.buckets(), at = new Map(list.map((b, i) => [b, i])), values = Object.fromEntries(SOURCES.map(s => [s, list.map(() => 0)])) as Record<TimeSource, number[]>;
    for (const d of this.r()?.days ?? []) for (const s of SOURCES) values[s][at.get(of(d.day))!] += d[s];
    const series: StackSeries[] = SOURCES.map(s => ({ name: SOURCE[s].label, color: SOURCE[s].color, values: values[s] }));
    const labels = list.map((b, i) => (kind === 'month' ? MONTH.format(parseDay(b + '-01')) : kind === 'week' ? (i % Math.ceil(list.length / 5) ? '' : DAY.format(parseDay(b))) : list.length <= 7 ? WEEKDAY.format(parseDay(b)) : i % Math.ceil(list.length / 10) ? '' : String(parseDay(b).getDate())));
    const titles = list.map(b => (kind === 'month' ? MONTH_LONG.format(parseDay(b + '-01')) : kind === 'week' ? `Semana del ${DAY.format(parseDay(b))}` : LONG.format(parseDay(b))));
    return { labels, titles, series, title: kind === 'month' ? 'Horas por mes' : kind === 'week' ? 'Horas por semana' : 'Horas por día' };
  });
  pick(i: number) { this.picked.update(p => (p === i ? -1 : i)); }
  /** Las primeras y el resto junto: con muchas barras no se lee nada. */
  private bars<T extends { seconds: number }>(list: T[], label: (x: T) => string, color?: (x: T) => string | null): Bar[] {
    const total = this.r()!.seconds, shown = list.length > TOP ? list.slice(0, TOP - 1) : list, rest = list.slice(shown.length).reduce((n, x) => n + x.seconds, 0);
    const bar = (name: string, s: number, c?: string | null): Bar => ({ label: name, value: s, display: this.dur(s), color: c ?? undefined, hint: `${name}: ${this.dur(s)}, ${Math.round((100 * s) / total)} % del total` });
    return [...shown.map(x => bar(label(x), x.seconds, color?.(x))), ...(rest ? [bar(`Otras ${list.length - shown.length}`, rest)] : [])];
  }
  byProject = computed(() => this.bars(this.r()!.by_project, p => p.name, p => p.color));
  byTask = computed(() => this.bars(this.r()!.by_task, t => t.title));
  byTag = computed(() => this.bars(this.r()!.by_tag, t => '#' + t.tag));
  manyTags = computed(() => !!this.r()?.entries.some(e => e.tags.length > 1));

  groups = computed(() => {
    const p = this.picked(), b = this.buckets(), out: { day: string; title: string; seconds: number; entries: TimeEntry[] }[] = [];
    for (const e of this.r()?.entries ?? []) {
      if (p >= 0 && b.of(e.day) !== b.list[p]) continue;
      let g = out[out.length - 1];
      if (g?.day !== e.day) out.push(g = { day: e.day, title: this.dayTitle(e.day), seconds: 0, entries: [] });
      g.entries.push(e);
      g.seconds += e.seconds;
    }
    return out;
  });
  private dayTitle(d: string) { const near = formatDay(d); return ['Hoy', 'Ayer'].includes(near) ? near : LONG.format(parseDay(d)).replace(/^./, c => c.toUpperCase()); }
  detail(e: TimeEntry) { return [SOURCE[e.source].label, e.project, e.tags.map(t => '#' + t).join(' ')].filter(Boolean).join(' · '); }

  // ---- Apuntar ----
  open(e?: TimeEntry) {
    this.draft.set(e ? { id: e.id!, source: e.source, day: e.day, time: this.clock(e.seconds), title: e.title, task_id: e.task_id, project_id: e.project_id, tags: e.tags.join(', ') }
      : { source: 'manual', day: today(), time: '', title: '', task_id: null, project_id: this.project() || null, tags: this.tag() });
    this.api.tasks().subscribe({ next: l => this.tasks.set(l.filter(t => t.can_edit && !t.pending && t.status !== 'archived')), error: () => {} });
    setTimeout(() => document.querySelector<HTMLInputElement>('.modal input')?.focus());
  }
  private clock(s: number) { const m = Math.max(1, Math.round(s / 60)); return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`; }
  /** Las pendientes y las hechas hace poco; y la del apunte que se edita, aunque no esté entre ellas. */
  taskOptions = computed(() => {
    const d = this.draft(), since = addDays(today(), -30), l = this.tasks().filter(t => t.status !== 'completed' || (t.completed_at ?? '') >= since || t.id === d?.task_id).map(t => ({ id: t.id, title: t.title }));
    return d?.task_id && !l.some(t => t.id === d.task_id) ? [{ id: d.task_id, title: d.title }, ...l] : l;
  });
  minutes() { const m = parseDuration(this.draft()?.time ?? ''); return m && m <= 1440 ? m : null; }
  valid() { const d = this.draft(); return !!d && !!this.minutes() && !!d.day && (d.task_id !== null || !!d.title.trim()); }
  save() {
    const d = this.draft();
    if (!d || !this.valid() || this.busy()) return;
    this.busy.set(true);
    this.api.saveTimeEntry({ day: d.day, seconds: this.minutes()! * 60, title: d.title.trim(), task_id: d.task_id, project_id: d.task_id === null ? d.project_id : null,
      tags: d.task_id === null ? d.tags.split(',').map(t => t.trim()).filter(Boolean) : [] }, d.id).subscribe({
      next: () => {
        this.busy.set(false); this.draft.set(null);
        this.toast.success(d.day < this.start() || d.day > this.end() ? `Apuntado en otro periodo: ${formatDay(d.day).toLowerCase()}` : 'Tiempo apuntado');
      },
      error: e => { this.busy.set(false); this.toast.error(e, 'No se pudo guardar'); },
    });
  }
  remove(id: number) {
    if (!confirm('¿Eliminar este tiempo? Si era de una tarea, también se resta de su total.')) return;
    this.busy.set(true);
    this.api.deleteTimeEntry(id).subscribe({ next: () => { this.busy.set(false); this.draft.set(null); }, error: e => { this.busy.set(false); this.toast.error(e); } });
  }

  download() {
    const q = this.query();
    this.downloading.set(true);
    this.api.timeCsv(q).subscribe({
      next: blob => {
        this.downloading.set(false);
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `tiempo-${q.start}-${q.end}.csv`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      },
      error: e => { this.downloading.set(false); this.toast.error(e, 'No se pudo descargar'); },
    });
  }
}
