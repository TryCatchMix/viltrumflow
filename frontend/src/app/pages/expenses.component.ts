import { Component, ElementRef, HostListener, ViewChild, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { merge } from 'rxjs';
import { ApiService } from '../core/api.service';
import { AuthService } from '../core/auth.service';
import { Expense, ExpenseCategory, ExpenseMonth } from '../core/models';
import { editMoney, formatMoney, formatMoneyShort, parseMoney } from '../core/money';
import { fold } from '../core/nav';
import { ToastService } from '../core/toast.service';
import { formatDay, isOffline, parseDay, today } from '../core/util';
import { Bar, BarListComponent } from '../shared/bar-list.component';
import { IconComponent } from '../shared/icon.component';
import { StackedColumnsComponent } from '../shared/stacked-columns.component';
import { ExpenseSettingsComponent } from './expense-settings.component';
import { RecurringExpensesComponent } from './recurring-expenses.component';

const MONTH = new Intl.DateTimeFormat('es', { month: 'long' });
const MONTH_YEAR = new Intl.DateTimeFormat('es', { month: 'long', year: 'numeric' });
const MONTH_INITIAL = new Intl.DateTimeFormat('es', { month: 'short' });
const shift = (month: string, n: number) => {
  const [y, m] = month.split('-').map(Number), t = y * 12 + m - 1 + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
};
/** Sin red y sin copia guardada: la pantalla sigue sirviendo para apuntar. */
const emptyMonth = (month: string): ExpenseMonth => ({
  month, today: today(), is_current: true, first_month: month, total_cents: 0, fixed_cents: 0, daily_cents: 0, previous_cents: 0, previous_until: today(),
  upcoming_cents: 0, upcoming: [], by_category: [], history: [], categories: [], known: [], expenses: [],
});

@Component({
  selector: 'app-expenses',
  standalone: true,
  imports: [FormsModule, IconComponent, BarListComponent, StackedColumnsComponent, RecurringExpensesComponent, ExpenseSettingsComponent],
  template: `
  <div class="page">
    <div class="page-head">
      <div><h1>Gastos</h1><p>Lo que gastas y lo que se cobra solo. Únicamente lo ves tú.</p></div>
      <span class="spacer"></span>
      <button class="btn" (click)="settings.set(true)" [disabled]="!data()"><app-icon name="settings" [size]="15" /> Ajustar</button>
    </div>

    <div class="tabs" role="tablist">
      <button role="tab" [class.active]="tab() === 'month'" [attr.aria-selected]="tab() === 'month'" (click)="setTab('month')">Mes a mes</button>
      <button role="tab" [class.active]="tab() === 'fixed'" [attr.aria-selected]="tab() === 'fixed'" (click)="setTab('fixed')">Gastos fijos</button>
    </div>

    @if (tab() === 'fixed') {
      <app-recurring-expenses [categories]="data()?.categories ?? []" [currency]="currency()" />
    } @else {
      <form class="card quick" (ngSubmit)="add()">
        <div class="fields">
          <label class="field amount">Importe
            <input #amount class="input" name="amount" [(ngModel)]="q.amount" inputmode="decimal" autocomplete="off" placeholder="12,50" /></label>
          <label class="field note">Concepto
            <input class="input" name="note" [(ngModel)]="q.note" (ngModelChange)="suggest()" list="known-expenses" maxlength="200" autocomplete="off" placeholder="Café, gasolina, cine…" /></label>
          <label class="field day">Día <input class="input" type="date" name="day" [(ngModel)]="q.day" [max]="todayStr" required /></label>
          <button class="btn primary" [disabled]="!cents() || !q.day || busy()"><app-icon name="plus" [size]="15" /> Apuntar</button>
        <div class="chips" role="radiogroup" aria-label="Categoría">
          @for (c of data()?.categories ?? []; track c.id) {
            <button type="button" class="pick" role="radio" [attr.aria-checked]="q.category === c.id" [class.on]="q.category === c.id" (click)="choose(c.id)">{{ c.emoji }} {{ c.name }}</button>
          }
        </div>
        </div>
        <datalist id="known-expenses">@for (k of data()?.known ?? []; track k.note) { <option [value]="k.note"></option> }</datalist>
        @if (q.amount.trim() && !cents()) { <p class="muted small">Escribe solo la cantidad, por ejemplo 12,50.</p> }
      </form>

      @if (data(); as d) {
        <div class="row month">
          <button class="btn icon" (click)="go(-1)" [disabled]="d.month <= limit()" aria-label="Mes anterior"><app-icon name="left" /></button>
          <h2>{{ monthName(d.month, true) }}</h2>
          <button class="btn icon" (click)="go(1)" [disabled]="d.is_current" aria-label="Mes siguiente"><app-icon name="right" /></button>
          @if (!d.is_current) { <button class="btn sm" (click)="load()">Volver a este mes</button> }
        </div>

        <div class="tiles">
          <div class="card tile main"><span class="muted">Gastado</span><strong>{{ money(d.total_cents) }}</strong>
            <span class="muted small">{{ comparison(d) }}</span></div>
          <div class="card tile"><span class="muted">Fijos</span><strong>{{ money(d.fixed_cents) }}</strong>
            <span class="muted small">{{ d.upcoming_cents ? 'Quedan por cobrar ' + money(d.upcoming_cents) : d.is_current ? 'No queda nada por cobrar' : '' }}</span></div>
          <div class="card tile"><span class="muted">Día a día</span><strong>{{ money(d.daily_cents) }}</strong>
            <span class="muted small">{{ perDay(d) }}</span></div>
        </div>

        @if (budget(); as b) {
          <section class="card sec budget">
            <div class="row"><h3>Presupuesto del mes</h3><span class="spacer"></span><span class="muted">{{ money(d.total_cents) }} de {{ money(b.cents) }}</span></div>
            <div class="track" role="meter" aria-valuemin="0" aria-valuemax="100" [attr.aria-valuenow]="b.used" aria-label="Presupuesto gastado">
              <span class="spent" [class.over]="b.over" [style.width.%]="b.used"></span>
              @if (b.reserved) { <span class="reserved" [style.width.%]="b.reserved" title="Cobros fijos que faltan este mes"></span> }
            </div>
            <p class="small"><app-icon [name]="b.over || b.tight ? 'alert' : 'check'" [size]="14" [class.bad]="b.over" [class.warn]="b.tight" /> {{ b.text }}</p>
          </section>
        }

        <div class="cols">
          <section class="card sec">
            <h3>En qué se ha ido</h3>
            <app-bar-list [bars]="bars()" empty="Aún no hay gastos este mes." />
          </section>
          <section class="card sec">
            <h3>Últimos 12 meses</h3>
            <app-stacked-columns label="Gastos por mes" [labels]="chart().labels" [titles]="chart().titles" [series]="chart().series" [unit]="100"
              [selected]="chart().selected" [value]="money" [axis]="short" (pick)="load(d.history[$event].month)" />
            <details><summary class="muted small">Ver en tabla</summary>
              <table><thead><tr><th>Mes</th><th>Fijos</th><th>Día a día</th><th>Total</th></tr></thead>
                <tbody>@for (h of d.history; track h.month) { <tr><td>{{ monthName(h.month, true) }}</td><td>{{ money(h.fixed_cents) }}</td><td>{{ money(h.daily_cents) }}</td><td>{{ money(h.fixed_cents + h.daily_cents) }}</td></tr> }</tbody></table>
            </details>
          </section>
        </div>

        @if (d.upcoming.length) {
          <section class="card sec">
            <h3>Por cobrar este mes</h3>
            <ul class="list">@for (u of d.upcoming; track u.recurring_id + u.day) {
              <li class="line"><span class="emoji">{{ category(u.category_id)?.emoji || '•' }}</span><span class="grow">{{ u.name }}</span><span class="muted small">{{ fmt(u.day) }}</span><span class="cash">{{ money(u.amount_cents) }}</span></li>
            }</ul>
          </section>
        }

        <section class="card sec">
          <h3>Movimientos</h3>
          @for (g of days(); track g.day) {
            <div class="dayhead"><span>{{ fmt(g.day) }}</span><span class="muted">{{ money(g.total) }}</span></div>
            <ul class="list">@for (e of g.items; track e.id) {
              <li><button type="button" class="line" (click)="openEdit(e)" [attr.aria-label]="'Editar ' + (e.note || category(e.category_id)?.name || 'gasto') + ', ' + money(e.amount_cents)">
                <span class="emoji">{{ category(e.category_id)?.emoji || '•' }}</span>
                <span class="grow">{{ e.note || category(e.category_id)?.name || 'Sin concepto' }}
                  @if (e.is_fixed) { <span class="chip">Fijo</span> } @if (e.pending) { <span class="chip">Sin enviar</span> }</span>
                <span class="muted small cat">{{ category(e.category_id)?.name ?? 'Sin categoría' }}</span>
                <span class="cash">{{ money(e.amount_cents) }}</span></button></li>
            }</ul>
          } @empty { <p class="muted">{{ d.is_current ? 'Apunta el primero arriba: importe, concepto y listo.' : 'No hay gastos en este mes.' }}</p> }
        </section>
      } @else { <div class="skeleton" style="height:320px"></div> }
    }
  </div>

  @if (edit(); as e) {
    <div class="backdrop" (click)="edit.set(null)">
      <form class="modal" role="dialog" aria-label="Editar gasto" (click)="$event.stopPropagation()" (ngSubmit)="saveEdit()">
        <h2>Editar gasto</h2>
        <div class="two">
          <label class="field">Importe <input class="input" name="eamount" [(ngModel)]="e.amount" inputmode="decimal" required /></label>
          <label class="field">Día <input class="input" type="date" name="eday" [(ngModel)]="e.day" [max]="todayStr" required /></label>
        </div>
        <label class="field">Concepto <input class="input" name="enote" [(ngModel)]="e.note" maxlength="200" /></label>
        <label class="field">Categoría
          <select class="input" name="ecat" [(ngModel)]="e.category"><option [ngValue]="null">Sin categoría</option>
            @for (c of data()?.categories ?? []; track c.id) { <option [ngValue]="c.id">{{ c.emoji }} {{ c.name }}</option> }</select></label>
        @if (e.fixed) { <p class="muted small">Es un cobro de un gasto fijo. Lo que cambies aquí vale solo para este cobro.</p> }
        <div class="actions"><button type="button" class="btn ghost danger" (click)="remove()"><app-icon name="trash" [size]="15" /> Eliminar</button><span class="spacer"></span>
          <button type="button" class="btn" (click)="edit.set(null)">Cancelar</button><button class="btn primary" [disabled]="busy() || !e.day">Guardar</button></div>
      </form>
    </div>
  }
  @if (settings()) { <app-expense-settings [categories]="data()?.categories ?? []" (closed)="settings.set(false)" /> }`,
  styles: [`
    .quick { padding: 16px; display: grid; gap: 12px; margin-bottom: 18px; }
    .fields { display: grid; grid-template-columns: 120px minmax(0, 1fr) 150px auto; gap: 10px; align-items: end; .btn { height: 32px; } }
    .chips { grid-column: 1 / -1; display: flex; flex-wrap: wrap; gap: 6px; }
    .pick { border: 1px solid var(--border); background: none; border-radius: 16px; height: 30px; padding: 0 11px; font-size: 13px; color: var(--text-2);
      &:hover { background: var(--surface-2); } &.on { background: var(--accent-soft); border-color: var(--accent); color: var(--text); } }
    .month { margin-bottom: 12px; h2 { min-width: 150px; text-align: center; } h2::first-letter { text-transform: uppercase; } }
    .tiles { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 14px; margin-bottom: 14px; }
    .tile { padding: 14px 16px; display: grid; gap: 2px; align-content: start; strong { font-size: 21px; font-weight: 600; } &.main strong { font-size: 28px; line-height: 1.2; } }
    .small { font-size: 12.5px; }
    .sec { padding: 16px; display: grid; gap: 12px; align-content: start; margin-bottom: 14px; }
    .budget .track { height: 10px; border-radius: 5px; background: var(--surface-3); display: flex; gap: 2px; overflow: hidden; }
    .spent { background: var(--accent); &.over { background: var(--critical); } } .reserved { background: color-mix(in srgb, var(--accent) 40%, var(--surface-3)); }
    .budget p { display: flex; gap: 6px; align-items: center; color: var(--text-2); app-icon { color: var(--good); &.warn { color: var(--warning); } &.bad { color: var(--critical); } } }
    .cols { display: grid; grid-template-columns: minmax(0, 2fr) minmax(0, 3fr); gap: 14px; }
    .list { list-style: none; margin: 0; padding: 0; }
    .line { display: flex; align-items: center; gap: 10px; width: 100%; padding: 7px 8px; border: none; background: none; border-radius: var(--radius-sm); text-align: left; }
    button.line:hover { background: var(--surface-2); }
    .emoji { width: 20px; text-align: center; flex: none; } .grow { flex: 1; min-width: 0; overflow-wrap: anywhere; }
    .cash { font-variant-numeric: tabular-nums; min-width: 82px; text-align: right; }
    .dayhead { display: flex; justify-content: space-between; font-size: 12.5px; font-weight: 600; padding: 0 8px 5px; border-bottom: 1px solid var(--border); margin-bottom: -6px; span:first-child::first-letter { text-transform: uppercase; } .muted { font-weight: 400; font-variant-numeric: tabular-nums; } }
    .two { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
    details { summary { cursor: pointer; } table { width: 100%; border-collapse: collapse; font-size: 12.5px; margin-top: 8px; } td, th { text-align: right; padding: 4px 6px; border-bottom: 1px solid var(--border); font-variant-numeric: tabular-nums; font-weight: 400; } th { color: var(--text-3); } td:first-child, th:first-child { text-align: left; } }
    @media (max-width: 900px) { .cols { grid-template-columns: minmax(0, 1fr); gap: 0; } }
    @media (max-width: 620px) {
      .fields { grid-template-columns: 1fr 1fr; .note { grid-column: 1 / -1; order: 1; } .chips { order: 2; } .btn { grid-column: 1 / -1; order: 3; height: 38px; } }
      .tiles { grid-template-columns: 1fr 1fr; .main { grid-column: 1 / -1; } } .tile strong { font-size: 18px; } .cat { display: none; }
    }
  `],
})
export class ExpensesComponent {
  private api = inject(ApiService);
  private auth = inject(AuthService);
  private toast = inject(ToastService);
  private route = inject(ActivatedRoute);
  private router = inject(Router);
  @ViewChild('amount') amountInput?: ElementRef<HTMLInputElement>;

  todayStr = today(); fmt = formatDay;
  tab = signal<'month' | 'fixed'>('month');
  data = signal<ExpenseMonth | null>(null);
  settings = signal(false);
  busy = signal(false);
  edit = signal<{ id: number; amount: string; note: string; day: string; category: number | null; fixed: boolean } | null>(null);
  q = { amount: '', note: '', day: today(), category: null as number | null };
  private picked = false;  // categoría elegida a mano: el concepto ya no la cambia

  currency = computed(() => this.auth.user()?.currency ?? 'EUR');
  money = (v: number) => formatMoney(v, this.currency());
  short = (v: number) => formatMoneyShort(v, this.currency());
  cents = () => parseMoney(this.q.amount);
  category = (id: number | null): ExpenseCategory | undefined => this.data()?.categories.find(c => c.id === id);
  /** Mes más antiguo al que se puede retroceder. */
  limit = computed(() => { const d = this.data(); return d ? [d.first_month, d.month].sort()[0] : ''; });

  bars = computed<Bar[]>(() => (this.data()?.by_category ?? []).map(c => {
    const cat = this.category(c.category_id), total = this.data()!.total_cents, name = cat ? `${cat.emoji} ${cat.name}`.trim() : 'Sin categoría';
    return { label: name, value: c.total_cents, display: this.money(c.total_cents), hint: `${name}: ${this.money(c.total_cents)}, el ${Math.round((100 * c.total_cents) / total)} % del mes` };
  }));
  chart = computed(() => {
    const h = this.data()?.history ?? [];
    return {
      labels: h.map(x => MONTH_INITIAL.format(parseDay(x.month + '-01')).slice(0, 3)), titles: h.map(x => this.monthName(x.month, true)),
      selected: h.findIndex(x => x.month === this.data()?.month),
      series: [{ name: 'Fijos', color: 'var(--series-1)', values: h.map(x => x.fixed_cents) }, { name: 'Día a día', color: 'var(--series-2)', values: h.map(x => x.daily_cents) }],
    };
  });
  days = computed(() => {
    const out: { day: string; total: number; items: Expense[] }[] = [];
    for (const e of this.data()?.expenses ?? []) {
      if (out.at(-1)?.day !== e.day) out.push({ day: e.day, total: 0, items: [] });
      const g = out.at(-1)!;
      g.items.push(e); g.total += e.amount_cents;
    }
    return out;
  });
  budget = computed(() => {
    const cents = this.auth.user()?.monthly_budget_cents, d = this.data();
    if (!cents || !d) return null;
    const left = cents - d.total_cents, free = left - d.upcoming_cents, over = left < 0, tight = !over && free < 0;
    const used = Math.min(100, Math.round((100 * d.total_cents) / cents));
    const [y, m] = d.month.split('-').map(Number), remaining = new Date(y, m, 0).getDate() - Number(d.today.slice(8)) + 1;
    const text = over ? `Te has pasado ${this.money(-left)}.`
      : !d.is_current ? `Te sobraron ${this.money(left)}.`
      : tight ? `Con los cobros que faltan te pasarás ${this.money(-free)}.`
      : `Te quedan ${this.money(free)}${d.upcoming_cents ? ' descontando los cobros que faltan' : ''}: ${this.money(Math.floor(free / remaining))} al día hasta fin de mes.`;
    return { cents, used, reserved: over ? 0 : Math.min(100 - used, Math.round((100 * d.upcoming_cents) / cents)), over, tight, text };
  });

  constructor() {
    merge(this.api.expensesChanged, this.api.synced).pipe(takeUntilDestroyed()).subscribe(() => this.load(this.data()?.is_current === false ? this.data()!.month : undefined));
    this.route.queryParamMap.pipe(takeUntilDestroyed()).subscribe(p => {
      this.tab.set(p.get('tab') === 'fixed' ? 'fixed' : 'month');
      if (p.has('new')) {  // acceso directo «Apuntar gasto»
        this.router.navigate([], { queryParams: {}, replaceUrl: true });
        setTimeout(() => this.amountInput?.nativeElement.focus());
      }
    });
    this.load();
  }

  @HostListener('document:keydown.escape') onEsc() { this.edit.set(null); }
  setTab(t: 'month' | 'fixed') { this.router.navigate([], { queryParams: t === 'fixed' ? { tab: t } : {}, replaceUrl: true }); }

  load(month?: string) {
    this.api.expenses(month === today().slice(0, 7) ? undefined : month).subscribe({
      next: d => this.data.set(d),
      error: e => {
        if (isOffline(e) && !month && !this.data()) this.data.set(this.api.localExpenses(emptyMonth(today().slice(0, 7))));
        else this.toast.error(e, isOffline(e) ? 'Sin conexión: ese mes no está guardado en este dispositivo' : 'No se pudieron cargar los gastos');
      },
    });
  }
  go(n: number) { this.load(shift(this.data()!.month, n)); }

  monthName(month: string, year = false) { return (year ? MONTH_YEAR : MONTH).format(parseDay(month + '-01')); }
  comparison(d: ExpenseMonth): string {
    const prev = this.monthName(shift(d.month, -1)), diff = d.total_cents - d.previous_cents, when = d.is_current ? `en ${prev} a estas alturas` : `en ${prev}`;
    if (!d.previous_cents) return `Sin gastos ${when}`;
    return diff ? `${this.money(Math.abs(diff))} ${diff > 0 ? 'más' : 'menos'} que ${when}` : `Lo mismo que ${when}`;
  }
  perDay(d: ExpenseMonth): string {
    const [y, m] = d.month.split('-').map(Number), n = d.is_current ? Number(d.today.slice(8)) : new Date(y, m, 0).getDate();
    return d.daily_cents ? `${this.money(Math.round(d.daily_cents / n))} al día de media` : 'Nada apuntado';
  }

  choose(id: number) { this.picked = true; this.q.category = this.q.category === id ? null : id; }
  suggest() {
    if (this.picked) return;
    const n = fold(this.q.note.trim());
    this.q.category = (n && this.data()?.known.find(k => fold(k.note) === n)?.category_id) || null;
  }

  add() {
    const amount_cents = this.cents();
    if (!amount_cents || this.busy()) return;
    const note = this.q.note.trim();
    this.busy.set(true);
    this.api.createExpense({ amount_cents, note, category_id: this.q.category, day: this.q.day }).subscribe({
      next: e => {
        this.busy.set(false);
        this.toast.success(`${e.pending ? 'Guardado en este dispositivo' : 'Apuntado'}: ${this.money(amount_cents)}${note ? ' · ' + note : ''}`);
        this.q = { amount: '', note: '', day: today(), category: null };
        this.picked = false;
        this.amountInput?.nativeElement.focus();
      },
      error: e => { this.busy.set(false); this.toast.error(e, 'No se pudo apuntar el gasto'); },
    });
  }

  openEdit(e: Expense) { this.edit.set({ id: e.id, amount: editMoney(e.amount_cents), note: e.note, day: e.day, category: e.category_id, fixed: e.is_fixed }); }
  saveEdit() {
    const e = this.edit(), amount_cents = e && parseMoney(e.amount);
    if (!e) return;
    if (!amount_cents) { this.toast.show('Escribe una cantidad válida, por ejemplo 12,50', 'error'); return; }
    this.busy.set(true);
    this.api.updateExpense(e.id, { amount_cents, note: e.note.trim(), day: e.day, category_id: e.category }).subscribe({
      next: () => { this.busy.set(false); this.edit.set(null); },
      error: err => { this.busy.set(false); this.toast.error(err, 'No se pudo guardar'); },
    });
  }
  remove() {
    const e = this.edit();
    if (!e || !confirm('¿Eliminar este gasto?')) return;
    this.api.deleteExpense(e.id).subscribe({ next: () => { this.edit.set(null); this.toast.show('Gasto eliminado'); }, error: err => this.toast.error(err) });
  }
}
