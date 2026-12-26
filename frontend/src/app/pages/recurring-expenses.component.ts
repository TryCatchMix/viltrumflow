import { Component, HostListener, inject, input, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ApiService } from '../core/api.service';
import { ExpenseCategory, ExpensePeriod, PERIOD_LABEL, RecurringExpense } from '../core/models';
import { editMoney, formatMoney, parseMoney } from '../core/money';
import { ToastService } from '../core/toast.service';
import { formatDay, today } from '../core/util';
import { IconComponent } from '../shared/icon.component';

interface Form { id: number | null; name: string; amount: string; period: ExpensePeriod; next_on: string; category: number | null; remind: number | null; ends_on: string; }

@Component({
  selector: 'app-recurring-expenses',
  standalone: true,
  imports: [FormsModule, IconComponent],
  template: `
  @if (data(); as d) {
    <div class="row head">
      @if (d.items.length) { <p class="sum"><strong>{{ money(d.monthly_cents) }}</strong> al mes de media <span class="muted">· {{ money(d.yearly_cents) }} al año</span></p> }
      <span class="spacer"></span>
      <button class="btn primary" (click)="open()"><app-icon name="plus" [size]="15" /> Añadir gasto fijo</button>
    </div>
    @if (d.items.length) {
      <ul class="card list">
        @for (r of d.items; track r.id) {
          <li class="item" [class.off]="r.is_paused || r.finished">
            <span class="emoji">{{ category(r.category_id)?.emoji || '•' }}</span>
            <div class="grow"><strong>{{ r.name }}</strong><span class="muted small">{{ detail(r) }}</span></div>
            <div class="right"><strong class="cash">{{ money(r.amount_cents) }}</strong><span class="muted small">{{ label[r.period].toLowerCase() }}</span></div>
            @if (!r.finished) {
              <button class="btn ghost icon sm" (click)="toggle(r)" [title]="r.is_paused ? 'Reanudar' : 'Pausar'" [attr.aria-label]="(r.is_paused ? 'Reanudar ' : 'Pausar ') + r.name"><app-icon [name]="r.is_paused ? 'play' : 'pause'" [size]="14" /></button>
            }
            <button class="btn ghost icon sm" (click)="open(r)" title="Editar" [attr.aria-label]="'Editar ' + r.name"><app-icon name="edit" [size]="14" /></button>
          </li>
        }
      </ul>
    } @else {
      <div class="card empty"><h3>Ningún gasto fijo todavía</h3>
        <p>Añade el alquiler, la luz o tus suscripciones. Cada cobro se apunta solo en su día y te avisamos antes de que llegue.</p></div>
    }
  } @else { <div class="skeleton" style="height:220px"></div> }

  @if (form(); as f) {
    <div class="backdrop" (click)="form.set(null)">
      <form class="modal" role="dialog" [attr.aria-label]="f.id ? 'Editar gasto fijo' : 'Nuevo gasto fijo'" (click)="$event.stopPropagation()" (ngSubmit)="save()">
        <h2>{{ f.id ? 'Editar gasto fijo' : 'Nuevo gasto fijo' }}</h2>
        <label class="field">Nombre <input class="input" name="name" [(ngModel)]="f.name" maxlength="100" required placeholder="Alquiler, Netflix, seguro del coche…" /></label>
        <div class="two">
          <label class="field">Importe <input class="input" name="amount" [(ngModel)]="f.amount" inputmode="decimal" required placeholder="9,99" /></label>
          <label class="field">Se cobra <select class="input" name="period" [(ngModel)]="f.period">@for (p of periods; track p) { <option [value]="p">{{ label[p] }}</option> }</select></label>
          <label class="field">{{ f.id ? 'Próximo cobro' : 'Día del cobro' }} <input class="input" type="date" name="next" [(ngModel)]="f.next_on" required /></label>
          <label class="field">Avisar antes <select class="input" name="remind" [(ngModel)]="f.remind"><option [ngValue]="null">No avisar</option>
            @for (n of reminders; track n) { <option [ngValue]="n">{{ n === 1 ? '1 día antes' : n + ' días antes' }}</option> }</select></label>
          <label class="field">Categoría <select class="input" name="cat" [(ngModel)]="f.category"><option [ngValue]="null">Sin categoría</option>
            @for (c of categories(); track c.id) { <option [ngValue]="c.id">{{ c.emoji }} {{ c.name }}</option> }</select></label>
          <label class="field">Último cobro (opcional) <input class="input" type="date" name="ends" [(ngModel)]="f.ends_on" [min]="f.next_on" /></label>
        </div>
        <p class="muted small">{{ f.id ? 'Los cobros ya apuntados no cambian.' : 'Si el cobro de este mes ya ha pasado, se apunta al guardar.' }}</p>
        <div class="actions">@if (f.id) { <button type="button" class="btn ghost danger" (click)="remove(f)"><app-icon name="trash" [size]="15" /> Eliminar</button> }<span class="spacer"></span>
          <button type="button" class="btn" (click)="form.set(null)">Cancelar</button><button class="btn primary" [disabled]="busy() || !f.name.trim() || !f.next_on">Guardar</button></div>
      </form>
    </div>
  }`,
  styles: [`
    .head { margin-bottom: 14px; flex-wrap: wrap; } .sum strong { font-size: 21px; font-weight: 600; }
    .small { font-size: 12.5px; }
    .list { list-style: none; margin: 0; padding: 6px 8px; }
    .item { display: flex; align-items: center; gap: 10px; padding: 9px 8px; border-bottom: 1px solid var(--border); &:last-child { border-bottom: none; } &.off > :not(button) { opacity: .6; } }
    .emoji { width: 22px; text-align: center; flex: none; } strong { font-weight: 500; }
    .grow { flex: 1; min-width: 0; display: grid; overflow-wrap: anywhere; } .right { display: grid; text-align: right; } .cash { font-variant-numeric: tabular-nums; }
    .two { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
  `],
})
export class RecurringExpensesComponent {
  private api = inject(ApiService);
  private toast = inject(ToastService);
  categories = input<ExpenseCategory[]>([]);
  currency = input('EUR');
  label = PERIOD_LABEL;
  periods = Object.keys(PERIOD_LABEL) as ExpensePeriod[];
  reminders = [1, 2, 3, 5, 7, 14, 30];
  data = signal<{ items: RecurringExpense[]; monthly_cents: number; yearly_cents: number } | null>(null);
  form = signal<Form | null>(null);
  busy = signal(false);
  money = (v: number) => formatMoney(v, this.currency());
  category = (id: number | null) => this.categories().find(c => c.id === id);

  constructor() {
    this.api.expensesChanged.pipe(takeUntilDestroyed()).subscribe(() => this.load());
    this.load();
  }
  @HostListener('document:keydown.escape') onEsc() { this.form.set(null); }

  private load() { this.api.recurringExpenses().subscribe({ next: d => this.data.set(d), error: e => this.toast.error(e, 'No se pudieron cargar los gastos fijos') }); }

  detail(r: RecurringExpense): string {
    if (r.finished) return `Terminó: último cobro previsto el ${formatDay(r.ends_on!)}`;
    if (r.is_paused) return 'En pausa: no se apunta ni avisa';
    const day = formatDay(r.next_on);
    return `Próximo cobro: ${/^\d/.test(day) ? day : day.toLowerCase()}${r.ends_on ? ' · hasta ' + formatDay(r.ends_on) : ''}${r.remind_days ? '' : ' · sin aviso'}`;
  }

  open(r?: RecurringExpense) {
    this.form.set(r
      ? { id: r.id, name: r.name, amount: editMoney(r.amount_cents), period: r.period, next_on: r.next_on, category: r.category_id, remind: r.remind_days, ends_on: r.ends_on ?? '' }
      : { id: null, name: '', amount: '', period: 'monthly', next_on: today(), category: this.categories().find(c => c.name === 'Suscripciones')?.id ?? null, remind: 2, ends_on: '' });
  }
  save() {
    const f = this.form(), amount_cents = f && parseMoney(f.amount);
    if (!f) return;
    if (!amount_cents) { this.toast.show('Escribe una cantidad válida, por ejemplo 9,99', 'error'); return; }
    const data = { name: f.name.trim(), amount_cents, period: f.period, next_on: f.next_on, category_id: f.category, remind_days: f.remind, ends_on: f.ends_on || null };
    this.busy.set(true);
    (f.id ? this.api.updateRecurring(f.id, data) : this.api.createRecurring(data)).subscribe({
      next: r => { this.busy.set(false); this.form.set(null); this.toast.success(`«${r.name}» guardado`); },
      error: e => { this.busy.set(false); this.toast.error(e, 'No se pudo guardar'); },
    });
  }
  toggle(r: RecurringExpense) {
    this.api.updateRecurring(r.id, { is_paused: !r.is_paused }).subscribe({ next: () => this.toast.show(r.is_paused ? `«${r.name}» reanudado` : `«${r.name}» en pausa`), error: e => this.toast.error(e) });
  }
  remove(f: Form) {
    if (!confirm(`¿Eliminar «${f.name}»? Los cobros ya apuntados se conservan.`)) return;
    this.api.deleteRecurring(f.id!).subscribe({ next: () => { this.form.set(null); this.toast.show('Gasto fijo eliminado'); }, error: e => this.toast.error(e) });
  }
}
