import { Injectable, signal } from '@angular/core';
import { Cancelled, errorMessage } from './util';

export interface Toast { id: number; text: string; kind: 'info' | 'error' | 'success'; }

@Injectable({ providedIn: 'root' })
export class ToastService {
  readonly toasts = signal<Toast[]>([]);
  private seq = 0;

  show(text: string, kind: Toast['kind'] = 'info', ms = 4000) {
    const id = ++this.seq;
    this.toasts.update(t => [...t, { id, text, kind }]);
    setTimeout(() => this.dismiss(id), ms);
  }
  success(text: string) { this.show(text, 'success'); }
  error(err: unknown, fallback?: string) { if (!(err instanceof Cancelled)) this.show(typeof err === 'string' ? err : errorMessage(err, fallback), 'error', 6000); }
  dismiss(id: number) { this.toasts.update(t => t.filter(x => x.id !== id)); }
}
