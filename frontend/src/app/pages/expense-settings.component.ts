import { Component, EventEmitter, HostListener, Output, inject, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ApiService } from '../core/api.service';
import { AuthService } from '../core/auth.service';
import { ExpenseCategory } from '../core/models';
import { CURRENCIES, editMoney, parseMoney } from '../core/money';
import { ToastService } from '../core/toast.service';
import { IconComponent } from '../shared/icon.component';

/** Presupuesto, moneda y categorías. Cada cambio se guarda al momento. */
@Component({
  selector: 'app-expense-settings',
  standalone: true,
  imports: [FormsModule, IconComponent],
  template: `
  <div class="backdrop" (click)="closed.emit()">
    <div class="modal" role="dialog" aria-label="Ajustes de gastos" (click)="$event.stopPropagation()">
      <h2>Ajustes de gastos</h2>
      <div class="two">
        <label class="field">Presupuesto mensual <input class="input" [(ngModel)]="budget" (change)="saveBudget()" inputmode="decimal" placeholder="Sin límite" /></label>
        <label class="field">Moneda <select class="input" [ngModel]="auth.user()?.currency" (ngModelChange)="saveCurrency($event)">
          @for (c of currencies; track c.code) { <option [value]="c.code">{{ c.label }}</option> }</select></label>
      </div>
      <p class="muted small">Cambiar la moneda no convierte los importes ya apuntados.</p>
      <h3>Categorías</h3>
      <ul>
        @for (c of categories(); track c.id) {
          <li class="row">
            <input class="input emoji" #emoji [value]="c.emoji" (change)="update(c, name.value, emoji.value)" maxlength="16" [attr.aria-label]="'Icono de ' + c.name" />
            <input class="input" #name [value]="c.name" (change)="update(c, name.value, emoji.value, name)" maxlength="40" [attr.aria-label]="'Nombre de ' + c.name" />
            <button class="btn ghost icon sm" (click)="remove(c)" [attr.aria-label]="'Eliminar ' + c.name"><app-icon name="trash" [size]="14" /></button>
          </li>
        }
      </ul>
      <form class="row" (ngSubmit)="add()">
        <input class="input emoji" name="emoji" [(ngModel)]="draft.emoji" maxlength="16" placeholder="🐶" aria-label="Icono de la categoría nueva" />
        <input class="input" name="name" [(ngModel)]="draft.name" maxlength="40" placeholder="Categoría nueva" aria-label="Nombre de la categoría nueva" />
        <button class="btn" [disabled]="!draft.name.trim() || busy()">Añadir</button>
      </form>
      <div class="actions"><button class="btn primary" (click)="closed.emit()">Listo</button></div>
    </div>
  </div>`,
  styles: [`
    .two { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; } .small { font-size: 12.5px; margin-top: -6px; }
    ul { list-style: none; margin: 0; padding: 2px; display: grid; gap: 6px; max-height: 36vh; overflow-y: auto; } .emoji { width: 48px; flex: none; text-align: center; }
  `],
})
export class ExpenseSettingsComponent {
  private api = inject(ApiService);
  private toast = inject(ToastService);
  auth = inject(AuthService);
  categories = input<ExpenseCategory[]>([]);
  @Output() closed = new EventEmitter<void>();
  currencies = CURRENCIES;
  budget = editMoney(this.auth.user()?.monthly_budget_cents);
  draft = { name: '', emoji: '' };
  busy = signal(false);

  @HostListener('document:keydown.escape') onEsc() { this.closed.emit(); }

  saveBudget() {
    const text = this.budget.trim(), cents = text && text !== '0' ? parseMoney(text) : null;
    if (text && text !== '0' && !cents) { this.toast.show('Escribe una cantidad válida, por ejemplo 900', 'error'); return; }
    this.auth.updateProfile({ monthly_budget_cents: cents }).subscribe({
      next: () => { this.budget = editMoney(cents); this.toast.success(cents ? 'Presupuesto guardado' : 'Presupuesto quitado'); }, error: e => this.toast.error(e),
    });
  }
  saveCurrency(currency: string) { this.auth.updateProfile({ currency }).subscribe({ error: e => this.toast.error(e) }); }

  add() {
    const name = this.draft.name.trim();
    if (!name) return;
    this.busy.set(true);
    this.api.createExpenseCategory({ name, emoji: this.draft.emoji.trim() }).subscribe({
      next: () => { this.busy.set(false); this.draft = { name: '', emoji: '' }; }, error: e => { this.busy.set(false); this.toast.error(e); },
    });
  }
  update(c: ExpenseCategory, name: string, emoji: string, field?: HTMLInputElement) {
    this.api.updateExpenseCategory(c.id, { name: name.trim() || c.name, emoji: emoji.trim() }).subscribe({ error: e => { if (field) field.value = c.name; this.toast.error(e); } });
  }
  remove(c: ExpenseCategory) {
    if (!confirm(`¿Eliminar la categoría «${c.name}»? Sus gastos se conservan sin categoría.`)) return;
    this.api.deleteExpenseCategory(c.id).subscribe({ error: e => this.toast.error(e) });
  }
}
