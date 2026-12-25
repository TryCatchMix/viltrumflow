import { Component, effect, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { AuthService } from '../core/auth.service';
import { ToastService } from '../core/toast.service';
import { IconComponent } from '../shared/icon.component';

/** Bloque de Ajustes para activar, renovar códigos o quitar la verificación en dos pasos. */
@Component({
  selector: 'app-two-factor',
  standalone: true,
  imports: [FormsModule, IconComponent],
  template: `
    <h2>Verificación en dos pasos</h2>
    @if (codes().length) {
      <p><strong>Guarda estos códigos de recuperación.</strong> Sirven para entrar si pierdes el móvil, una vez cada uno. No se volverán a mostrar.</p>
      <ul class="codes" aria-label="Códigos de recuperación">@for (c of codes(); track c) { <li>{{ c }}</li> }</ul>
      <div class="row wrap"><button class="btn" (click)="copy(codes().join('\\n'), 'Códigos copiados')">Copiar</button>
        <button class="btn" (click)="download()"><app-icon name="download" [size]="14" /> Descargar</button><span class="spacer"></span>
        <button class="btn primary" (click)="codes.set([])">Ya los he guardado</button></div>
    } @else if (setup()) {
      @let s = setup()!;
      <ol>
        <li>Abre una app de códigos en el móvil (Google Authenticator, Aegis, 1Password, Bitwarden…) y escanea esto:
          <img [src]="s.qr" alt="Código QR para la app de códigos" width="190" height="190" />
          <details><summary>¿Estás en el propio móvil o no puedes escanearlo?</summary>
            <p><a [href]="s.uri">Abrir en la app de códigos</a>, o escribe esta clave en ella:</p>
            <p class="row wrap"><code>{{ groups(s.secret) }}</code><button class="btn sm" (click)="copy(s.secret, 'Clave copiada')">Copiar</button></p></details></li>
        <li>Escribe el código de 6 cifras que aparece:
          <form class="row wrap" (ngSubmit)="confirmCode()"><input class="input code" name="code" [(ngModel)]="code" inputmode="numeric" autocomplete="one-time-code" maxlength="7" placeholder="000000" aria-label="Código de la app" />
            <button class="btn primary" [disabled]="busy() || digits().length !== 6">Activar</button><button type="button" class="btn" (click)="reset()">Cancelar</button></form></li>
      </ol>
    } @else if (status()?.enabled) {
      <p class="muted"><span class="ok"></span> Activada: al entrar con tu contraseña se pide también un código de tu app.</p>
      <p class="small" [class.warn]="status()!.recovery_left < 3">Te quedan {{ status()!.recovery_left }} códigos de recuperación.{{ status()!.recovery_left < 3 ? ' Genera otros antes de quedarte sin ninguno.' : '' }}</p>
      @if (ask(); as a) {
        <form class="grid" (ngSubmit)="run()">
          <label class="field">{{ a === 'off' ? 'Para desactivarla' : 'Para generar códigos nuevos (los anteriores dejarán de valer)' }}, escribe un código de la app o uno de recuperación
            <input class="input code" name="ask" [(ngModel)]="code" autocomplete="one-time-code" autocapitalize="none" spellcheck="false" maxlength="14" /></label>
          <div class="row"><button class="btn" [class.danger]="a === 'off'" [class.primary]="a === 'renew'" [disabled]="busy() || code.trim().length < 6">{{ a === 'off' ? 'Desactivar' : 'Generar' }}</button><button type="button" class="btn" (click)="reset()">Cancelar</button></div>
        </form>
      } @else { <div class="row wrap"><button class="btn" (click)="ask.set('renew')">Generar códigos nuevos</button><button class="btn" (click)="ask.set('off')">Desactivar</button></div> }
    } @else {
      <p class="muted">Además de la contraseña, un código que cambia cada 30 segundos en tu móvil. Quien averigüe tu contraseña no podrá entrar.{{ auth.user()?.google_linked ? ' Al entrar con Google no se pide.' : '' }}</p>
      @if (auth.user()?.has_password === false) { <p class="muted">Entras con Google y no tienes contraseña, así que no hace falta: protege tu cuenta de Google. Si eliges una contraseña, podrás activarla aquí.</p> }
      @else if (ask()) {
        <form class="grid" (ngSubmit)="begin()"><label class="field">Tu contraseña <input class="input" type="password" name="pw" [(ngModel)]="password" autocomplete="current-password" /></label>
          <div class="row"><button class="btn primary" [disabled]="busy() || !password">Continuar</button><button type="button" class="btn" (click)="reset()">Cancelar</button></div></form>
      } @else { <div><button class="btn" (click)="ask.set('on')" [disabled]="!status()">Activar</button></div> }
    }`,
  styles: [`
    .wrap { flex-wrap: wrap; } .grid { display: grid; gap: 10px; } .small { font-size: 13px; } .warn { color: var(--critical); }
    ol { margin: 0; padding-left: 18px; display: grid; gap: 14px; } li form { margin-top: 8px; } details { font-size: 13px; p { margin-top: 6px; } } summary { cursor: pointer; color: var(--accent-text); }
    img { display: block; margin: 10px 0; border-radius: var(--radius-sm); border: 1px solid var(--border); background: #fff; }
    .code { width: 150px; font-variant-numeric: tabular-nums; letter-spacing: .1em; }
    code, .codes { font: 13px var(--mono); } code { background: var(--surface-2); padding: 4px 6px; border-radius: 4px; overflow-wrap: anywhere; }
    .codes { list-style: none; margin: 0; padding: 12px; background: var(--surface-2); border-radius: var(--radius-sm); display: grid; grid-template-columns: repeat(auto-fill, minmax(120px, 1fr)); gap: 8px; }
    .ok { display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: var(--good); }
  `],
})
export class TwoFactorComponent {
  auth = inject(AuthService);
  private toast = inject(ToastService);
  status = signal<{ enabled: boolean; recovery_left: number } | null>(null);
  setup = signal<{ secret: string; uri: string; qr: string } | null>(null);
  codes = signal<string[]>([]);
  ask = signal<'' | 'on' | 'off' | 'renew'>('');
  busy = signal(false);
  password = ''; code = '';

  constructor() {
    this.load();
    effect(() => { if (this.ask()) setTimeout(() => document.querySelector<HTMLInputElement>('app-two-factor form input')?.focus()); });
  }
  private load() { this.auth.twoFactor().subscribe({ next: s => this.status.set(s), error: () => {} }); }
  digits() { return this.code.replace(/\D/g, ''); }
  groups(s: string) { return s.replace(/(.{4})(?=.)/g, '$1 '); }
  reset() { this.setup.set(null); this.ask.set(''); this.password = this.code = ''; }
  private fail = (e: unknown) => { this.busy.set(false); this.code = ''; this.toast.error(e); };

  begin() {
    if (!this.password || this.busy()) return;
    this.busy.set(true);
    this.auth.setupTwoFactor(this.password).subscribe({ next: s => { this.busy.set(false); this.reset(); this.setup.set(s); }, error: e => { this.password = ''; this.fail(e); } });
  }
  confirmCode() {
    if (this.digits().length !== 6 || this.busy()) return;
    this.busy.set(true);
    this.auth.enableTwoFactor(this.digits()).subscribe({ next: r => { this.show(r.recovery_codes); this.toast.success('Verificación en dos pasos activada'); }, error: this.fail });
  }
  run() {
    const code = this.code.trim();
    if (code.length < 6 || this.busy()) return;
    this.busy.set(true);
    if (this.ask() === 'renew') { this.auth.renewRecoveryCodes(code).subscribe({ next: r => this.show(r.recovery_codes), error: this.fail }); return; }
    this.auth.disableTwoFactor(code).subscribe({ next: () => { this.busy.set(false); this.reset(); this.load(); this.toast.success('Verificación en dos pasos desactivada'); }, error: this.fail });
  }
  private show(codes: string[]) { this.busy.set(false); this.reset(); this.codes.set(codes); this.load(); }

  copy(text: string, done: string) { navigator.clipboard.writeText(text).then(() => this.toast.success(done), () => this.toast.show('No se pudo copiar', 'error')); }
  download() {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([`Códigos de recuperación de ViltrumFlow (${this.auth.user()?.username})\nCada uno sirve una sola vez.\n\n${this.codes().join('\n')}\n`], { type: 'text/plain' }));
    a.download = 'viltrumflow-codigos.txt';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
}
