import { Component, OnDestroy, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ApiService } from '../core/api.service';
import { AuthService } from '../core/auth.service';
import { DEFAULT_SKIN, SKINS } from '../core/cosmetics';
import { GameService } from '../core/game.service';
import { ItemKind, Shop, ShopItem } from '../core/models';
import { ThemeService } from '../core/theme.service';
import { ToastService } from '../core/toast.service';
import { AvatarComponent } from '../shared/avatar.component';
import { IconComponent } from '../shared/icon.component';

const KINDS: { id: ItemKind; label: string; hint: string; none: string }[] = [
  { id: 'skin', label: 'Temas de color', hint: 'Cambian el color de toda la aplicación, en claro y en oscuro.', none: 'Violeta (el de siempre)' },
  { id: 'emblem', label: 'Insignias', hint: 'Sustituyen a tu inicial. También las ven quienes comparten proyectos contigo.', none: 'Tu inicial' },
  { id: 'frame', label: 'Marcos', hint: 'Un anillo alrededor de tu avatar, que también ven los demás.', none: 'Sin marco' },
];

@Component({
  selector: 'app-shop',
  standalone: true,
  imports: [RouterLink, IconComponent, AvatarComponent],
  template: `
  <div class="page">
    <div class="page-head">
      <div><h1>Tienda</h1><p>Adornos que se pagan con las monedas que ganas. Nada de lo que hace la aplicación se vende aquí.</p></div>
      <span class="spacer"></span>
      @if (shop(); as s) { <a class="purse card row" routerLink="/missions" title="Cómo se ganan monedas"><app-icon name="coin" [size]="22" /><div><strong>{{ s.coins }}</strong><small class="muted">monedas</small></div></a> }
    </div>
    @if (shop(); as s) {
      <section class="card you">
        <app-avatar [name]="name()" [emblem]="look().emblem" [frame]="look().frame" [size]="72" />
        <div class="grow"><h2>{{ name() }}</h2>
          @if (trying()) { <p class="muted" role="status">Probando «{{ tryNames() }}». Solo lo ves tú, hasta que salgas de la tienda.</p> }
          @else { <p class="muted">Así te ven quienes comparten proyectos contigo.</p> }</div>
        @if (trying()) { <button class="btn" (click)="stopTrying()">Dejar de probar</button> }
      </section>
      @for (k of kinds; track k.id) {
        <section class="kind" [attr.aria-label]="k.label">
          <h2>{{ k.label }}</h2><p class="muted">{{ k.hint }}</p>
          <div class="grid">
            <article class="card item" [class.on]="!s.wearing[k.id]">
              <div class="show">@if (k.id === 'skin') { <i class="swatch" [style.background]="color(null)"></i> } @else { <app-avatar [name]="name()" [emblem]="k.id === 'emblem' ? null : look().emblem" [frame]="k.id === 'frame' ? null : look().frame" [size]="48" /> }</div>
              <h3>{{ k.none }}</h3>
              <div class="foot row">@if (!s.wearing[k.id]) { <span class="chip got"><app-icon name="check" [size]="12" /> Puesto</span> } @else { <span class="muted small">Gratis</span><span class="spacer"></span><button class="btn sm" [disabled]="busy()" (click)="wear(k.id, null)">Poner</button> }</div>
            </article>
            @for (i of of(k.id); track i.id) {
              <article class="card item" [class.on]="s.wearing[k.id] === i.id" [class.try]="tries()[k.id] === i.id">
                <div class="show">
                  @if (k.id === 'skin') { <i class="swatch" [style.background]="color(i.id)"></i> }
                  @else { <app-avatar [name]="name()" [emblem]="k.id === 'emblem' ? i.id : look().emblem" [frame]="k.id === 'frame' ? i.id : look().frame" [size]="48" /> }
                </div>
                <h3>{{ i.name }}</h3>
                <div class="foot row">
                  @if (s.wearing[k.id] === i.id) { <span class="chip got"><app-icon name="check" [size]="12" /> Puesto</span> }
                  @else if (i.owned) { <span class="muted small">Tuyo</span><span class="spacer"></span><button class="btn sm" [disabled]="busy()" (click)="wear(k.id, i.id)" [attr.aria-label]="'Poner ' + i.name">Poner</button> }
                  @else {
                    <span class="price" [class.short]="s.coins < i.price"><app-icon name="coin" [size]="14" /> {{ i.price }}</span><span class="spacer"></span>
                    <button class="btn sm ghost" (click)="toggleTry(i)" [attr.aria-pressed]="tries()[k.id] === i.id" [attr.aria-label]="'Probar ' + i.name">Probar</button>
                    <button class="btn sm primary" [disabled]="busy() || s.coins < i.price" (click)="buy(i)" [attr.aria-label]="'Comprar ' + i.name" [title]="s.coins < i.price ? 'Te faltan ' + (i.price - s.coins) + ' monedas' : ''">Comprar</button>
                  }
                </div>
              </article>
            }
          </div>
        </section>
      }
    } @else if (failed()) { <div class="card empty"><h3>No se pudo abrir la tienda</h3><p>Comprueba la conexión y vuelve a intentarlo.</p></div> }
    @else { <div class="skeleton" style="height:300px"></div> }
  </div>`,
  styles: [`
    .purse { padding: 8px 14px; gap: 10px; color: var(--warning); text-decoration: none; &:hover { border-color: var(--text-3); } div { display: grid; line-height: 1.1; } strong { font-size: 22px; color: var(--text); font-variant-numeric: tabular-nums; } small { font-size: 11px; } }
    .you { display: flex; align-items: center; gap: 16px; padding: 16px 18px; margin-bottom: 22px; flex-wrap: wrap; .grow { flex: 1; min-width: 180px; overflow-wrap: anywhere; } }
    .kind { margin-bottom: 24px; > p { font-size: 13px; margin: 2px 0 10px; } }
    .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 12px; }
    .item { padding: 14px; display: grid; gap: 10px; align-content: space-between; justify-items: center; text-align: center; h3 { font-size: 14px; } &.on { border-color: var(--good); } &.try { border-color: var(--accent); border-style: dashed; } }
    .show { height: 56px; display: grid; place-content: center; } .swatch { width: 48px; height: 48px; border-radius: 12px; display: block; }
    .foot { width: 100%; min-height: 26px; gap: 6px; .chip { margin: 0 auto; } } .small { font-size: 12.5px; }
    .got { background: color-mix(in srgb, var(--good) 18%, transparent); color: var(--text); }
    .price { display: inline-flex; gap: 4px; align-items: center; font-weight: 600; font-variant-numeric: tabular-nums; app-icon { color: var(--warning); } &.short { color: var(--text-3); } }
    @media (max-width: 520px) { .grid { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; } .item { padding: 12px 8px; } .foot { flex-wrap: wrap; justify-content: center; .spacer { display: none; } .price { flex-basis: 100%; justify-content: center; } .btn { padding: 0 7px; } } }
  `],
})
export class ShopComponent implements OnDestroy {
  private api = inject(ApiService);
  private auth = inject(AuthService);
  private game = inject(GameService);
  private toast = inject(ToastService);
  private theme = inject(ThemeService);
  kinds = KINDS;
  shop = signal<Shop | null>(null);
  failed = signal(false);
  busy = signal(false);
  /** Lo que se está probando sin comprar. */
  tries = signal<Partial<Record<ItemKind, string>>>({});
  trying = computed(() => Object.keys(this.tries()).length > 0);
  look = computed(() => ({ ...(this.shop()?.wearing ?? { skin: null, emblem: null, frame: null }), ...this.tries() }));
  name = computed(() => this.auth.user()?.full_name || this.auth.user()?.username || '?');
  tryNames = computed(() => Object.values(this.tries()).map(id => this.shop()?.items.find(i => i.id === id)?.name).join('», «'));

  constructor() { this.api.shop().subscribe({ next: s => this.shop.set(s), error: e => { this.failed.set(true); this.toast.error(e, 'No se pudo abrir la tienda'); } }); }
  ngOnDestroy() { this.stopTrying(); }

  of(kind: ItemKind) { return this.shop()!.items.filter(i => i.kind === kind); }
  color(id: string | null) { return ((id && SKINS[id]) || DEFAULT_SKIN)[this.theme.effective() === 'light' ? 0 : 1]; }

  toggleTry(i: ShopItem) {
    this.tries.update(t => { const next = { ...t }; if (next[i.kind] === i.id) delete next[i.kind]; else next[i.kind] = i.id; return next; });
    this.theme.preview(this.tries().skin ?? null);
  }
  stopTrying() { this.tries.set({}); this.theme.preview(null); }

  buy(i: ShopItem) {
    if (this.busy() || !confirm(`¿Comprar «${i.name}» por ${i.price} monedas? No se devuelven.`)) return;
    this.busy.set(true);
    this.api.buyItem(i.id).subscribe({
      next: s => { this.done(s, i.kind); this.toast.success(`${i.name} es tuyo, y ya lo llevas puesto`); this.game.refresh(); },
      error: e => { this.busy.set(false); this.toast.error(e); },
    });
  }
  wear(kind: ItemKind, item: string | null) {
    this.busy.set(true);
    this.api.wearItem(kind, item).subscribe({ next: s => this.done(s, kind), error: e => { this.busy.set(false); this.toast.error(e); } });
  }
  private done(s: Shop, kind: ItemKind) {
    this.busy.set(false);
    this.shop.set(s);
    this.tries.update(t => { const next = { ...t }; delete next[kind]; return next; });
    this.auth.user.update(u => u && { ...u, ...s.wearing });
    this.theme.setSkin(s.wearing.skin);
    this.theme.preview(this.tries().skin ?? null);
  }
}
