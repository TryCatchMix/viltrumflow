import { Injectable, signal } from '@angular/core';

export type Theme = 'light' | 'dark' | 'auto';
const KEY = 'vf-theme', SKIN = 'vf-skin';

@Injectable({ providedIn: 'root' })
export class ThemeService {
  readonly theme = signal<Theme>((localStorage.getItem(KEY) as Theme) || 'auto');
  readonly effective = signal<'light' | 'dark'>('dark');
  private media = matchMedia('(prefers-color-scheme: light)');

  constructor() {
    this.apply();
    this.media.addEventListener('change', () => this.apply());
  }

  set(theme: Theme) {
    this.theme.set(theme);
    localStorage.setItem(KEY, theme);
    this.apply();
  }

  toggle() { this.set(this.effective() === 'dark' ? 'light' : 'dark'); }

  // ---- Tema de color de la tienda. Se recuerda en el dispositivo para pintarlo desde el primer momento ----
  private skin = localStorage.getItem(SKIN);
  /** Tema aplicado ahora mismo, sea el propio o uno que se está probando. */
  readonly shown = signal(this.skin);
  setSkin(id: string | null) {
    this.skin = id;
    if (id) localStorage.setItem(SKIN, id); else localStorage.removeItem(SKIN);
    this.show(id);
  }
  /** Lo enseña sin guardarlo; con null vuelve al propio. */
  preview(id: string | null) { this.show(id ?? this.skin); }
  private show(id: string | null) {
    if (id) document.documentElement.setAttribute('data-skin', id); else document.documentElement.removeAttribute('data-skin');
    this.shown.set(id);
  }

  private apply() {
    const t = this.theme() === 'auto' ? (this.media.matches ? 'light' : 'dark') : (this.theme() as 'light' | 'dark');
    this.effective.set(t);
    document.documentElement.setAttribute('data-theme', t);
  }
}
