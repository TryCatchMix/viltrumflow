import { Component, OnChanges, input, output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Birthday } from '../core/models';
import { MONTHS } from '../core/people';

/** Día y mes de nacimiento, con el año opcional. Emite null al vaciar día y mes; con la fecha a medias no emite nada. */
@Component({
  selector: 'app-birthday-input',
  standalone: true,
  imports: [FormsModule],
  template: `
  <div class="b" role="group" aria-label="Cumpleaños">
    <select class="input" aria-label="Día" [ngModel]="part.day" (ngModelChange)="set({ day: $event })"><option [ngValue]="0">Día</option>
      @for (d of days; track d) { <option [ngValue]="d">{{ d }}</option> }</select>
    <select class="input" aria-label="Mes" [ngModel]="part.month" (ngModelChange)="set({ month: $event })"><option [ngValue]="0">Mes</option>
      @for (m of months; track m; let i = $index) { <option [ngValue]="i + 1">{{ m }}</option> }</select>
    <input class="input" aria-label="Año (opcional)" inputmode="numeric" maxlength="4" placeholder="Año" [value]="part.year" (change)="set({ year: $any($event.target).value.trim() })" />
  </div>`,
  styles: [`.b { display: grid; grid-template-columns: 70px 1fr 74px; gap: 8px; }`],
})
export class BirthdayInputComponent implements OnChanges {
  value = input<Birthday | null>(null);
  changed = output<Birthday | null>();
  days = Array.from({ length: 31 }, (_, i) => i + 1);
  months = MONTHS;
  part = { day: 0, month: 0, year: '' };
  private touched = false;

  ngOnChanges() { if (!this.touched) { const v = this.value(); this.part = { day: v?.day ?? 0, month: v?.month ?? 0, year: v?.year ? String(v.year) : '' }; } }
  set(p: Partial<typeof this.part>) {
    this.touched = true;
    this.part = { ...this.part, ...p };
    const { day, month } = this.part, year = /^\d{4}$/.test(this.part.year) ? Number(this.part.year) : null;
    if (!day !== !month) return;
    this.changed.emit(day ? { day, month, year } : null);
  }
}
