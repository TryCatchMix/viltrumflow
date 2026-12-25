import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output, computed, input, signal } from '@angular/core';

export interface StackSeries { name: string; color: string; values: number[]; }

/** Columnas apiladas de pocas series, con leyenda y detalle por columna. Pulsar una columna la elige. */
@Component({
  selector: 'app-stacked-columns',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
  <div class="legend">@for (s of series(); track s.name) { <span><i [style.background]="s.color"></i>{{ s.name }}</span> }</div>
  <div class="chart" role="group" [attr.aria-label]="label" (mouseleave)="hover.set(-1)">
    <div class="axis"><span>{{ axis(max()) }}</span><span>{{ axis(max() / 2) }}</span><span>{{ axis(0) }}</span></div>
    <div class="plot">
      <i class="grid" style="top:0"></i><i class="grid" style="top:50%"></i>
      @for (l of labels(); track $index; let i = $index) {
        <button type="button" class="col" [class.on]="hover() === i" [class.sel]="selected === i" [attr.aria-pressed]="selected === i"
          (mouseenter)="hover.set(i)" (focus)="hover.set(i)" (blur)="hover.set(-1)" (click)="pick.emit(i)" [attr.aria-label]="describe(i)">
          <span class="stack">
            @for (s of segments(i); track s.name) { <span class="seg" [style.height.%]="s.pct" [style.background]="s.color"></span> }
          </span>
          @if (hover() === i) {
            <span class="tip" [class.flip]="i > labels().length * 0.55"><strong>{{ titles()[i] }}</strong>
              @for (s of series(); track s.name) { <span class="r"><i [style.background]="s.color"></i>{{ s.name }}<b>{{ value(s.values[i]) }}</b></span> }
              <span class="r total">Total<b>{{ value(totals()[i]) }}</b></span></span>
          }
        </button>
      }
    </div>
  </div>
  <div class="x" aria-hidden="true"><span class="pad"></span>@for (l of labels(); track $index) { <span [class.sel]="selected === $index" [class.num]="digit(l)">@if (digit(l)) { {{ l }} } @else { {{ l.slice(0, 1) }}<small>{{ l.slice(1) }}</small> }</span> }</div>`,
  styles: [`
    :host { display: block; container-type: inline-size; }
    .legend { display: flex; flex-wrap: wrap; gap: 4px 14px; font-size: 12px; color: var(--text-2); margin-bottom: 14px; span { display: inline-flex; align-items: center; gap: 6px; } }
    i { width: 10px; height: 10px; border-radius: 2px; flex: none; }
    .chart { display: flex; gap: 8px; height: 170px; }
    .axis, .pad { width: 58px; flex: none; }
    .axis { display: flex; flex-direction: column; justify-content: space-between; font-size: 11px; color: var(--text-3); text-align: right; font-variant-numeric: tabular-nums; margin: -8px 0; }
    .plot { flex: 1; display: flex; position: relative; border-bottom: 1px solid var(--grid); min-width: 0; }
    .grid { position: absolute; left: 0; right: 0; width: auto; height: 0; border-top: 1px solid var(--grid); border-radius: 0; }
    .col { flex: 1; min-width: 0; height: 100%; position: relative; border: none; background: none; padding: 0; display: flex; justify-content: center; align-items: flex-end; border-radius: 4px 4px 0 0;
      &.on { background: var(--surface-2); } &:focus-visible { outline-offset: -2px; } }
    .stack { width: min(24px, 64%); height: 100%; display: flex; flex-direction: column-reverse; }
    .seg { flex: none; min-height: 1px; box-shadow: 0 -2px 0 var(--surface); &:last-child { border-radius: 4px 4px 0 0; box-shadow: none; } }
    .tip { position: absolute; bottom: calc(100% - 40px); left: 60%; z-index: 3; pointer-events: none; white-space: nowrap; background: var(--surface-3); border: 1px solid var(--border); border-radius: var(--radius-sm); padding: 6px 10px; font-size: 12px; box-shadow: var(--shadow); display: grid; gap: 2px; text-align: left; color: var(--text-2);
      &.flip { left: auto; right: 60%; } strong { color: var(--text); font-weight: 500; }
      .r { display: flex; align-items: center; gap: 6px; } b { margin-left: auto; padding-left: 14px; color: var(--text); font-weight: 500; font-variant-numeric: tabular-nums; } .total { border-top: 1px solid var(--border); padding-top: 2px; } }
    .x { display: flex; gap: 0; margin-top: 5px; font-size: 11px; color: var(--text-3); span:not(.pad) { flex: 1; min-width: 0; text-align: center; overflow: hidden; } span.num:not(.pad) { display: flex; justify-content: center; overflow: visible; white-space: nowrap; } .pad { margin-right: 8px; } .sel { color: var(--text); font-weight: 600; } small { font-size: inherit; } }
    @container (max-width: 420px) { .x small { display: none; } }
  `],
})
export class StackedColumnsComponent {
  labels = input<string[]>([]);
  /** Nombre completo de cada columna para el detalle; por defecto, su etiqueta. */
  titles = input<string[]>([]);
  series = input<StackSeries[]>([]);
  @Input() label = 'Gráfico de columnas';
  @Input() selected = -1;
  @Input() value: (v: number) => string = String;
  @Input() axis: (v: number) => string = String;
  /** Unidades por paso del eje: 100 si los valores son céntimos, para que las marcas salgan redondas. */
  unit = input(1);
  @Output() pick = new EventEmitter<number>();
  hover = signal(-1);
  /** Los números no se abrevian a su primera cifra cuando falta sitio. */
  digit = (l: string) => /^\d/.test(l);

  totals = computed(() => this.labels().map((_, i) => this.series().reduce((n, s) => n + (s.values[i] ?? 0), 0)));
  max = computed(() => {
    const m = Math.max(...this.totals(), 0) / this.unit();
    if (m <= 0) return 10 * this.unit();
    const p = 10 ** Math.floor(Math.log10(m));
    return Math.max(2, [1, 2, 4, 5, 6, 8, 10].map(k => k * p).find(k => k >= m)!) * this.unit();
  });
  segments(i: number) {
    return this.series().filter(s => s.values[i] > 0).map(s => ({ name: s.name, color: s.color, pct: (100 * s.values[i]) / this.max() }));
  }
  describe(i: number) { return `${this.titles()[i] ?? this.labels()[i]}: ${this.value(this.totals()[i])}. ${this.series().map(s => `${s.name}, ${this.value(s.values[i])}`).join('. ')}`; }
}
