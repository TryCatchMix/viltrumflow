import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { EMBLEMS, FRAMES } from '../core/cosmetics';

/** Inicial de la persona, o su emblema de la tienda, con el marco que lleve puesto. */
@Component({
  selector: 'app-avatar',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
  <span class="ring" aria-hidden="true" [class.framed]="ring()" [style.width.px]="size()" [style.height.px]="size()" [style.background]="ring()" [style.padding.px]="ring() ? thick() : 0">
    <span class="face" [style.font-size.px]="size() / 2">
      @if (path(); as d) { <svg [attr.width]="size() * 0.56" [attr.height]="size() * 0.56" viewBox="0 0 24 24"><path [attr.d]="d" fill="currentColor" fill-rule="evenodd" /></svg> } @else { {{ initial() }} }
    </span>
  </span>`,
  styles: [`
    :host { display: inline-flex; flex: none; }
    .ring { border-radius: 50%; display: grid; }
    .face { border-radius: 50%; background: var(--surface-3); display: grid; place-content: center; font-weight: 600; line-height: 1; min-width: 0; min-height: 0; }
    .framed .face { box-shadow: 0 0 0 1px var(--surface); } svg { color: var(--accent-text); display: block; }
  `],
})
export class AvatarComponent {
  name = input.required<string>();
  emblem = input<string | null | undefined>(null);
  frame = input<string | null | undefined>(null);
  size = input(24);
  initial = computed(() => (this.name().trim() || '?').charAt(0).toUpperCase());
  path = computed(() => EMBLEMS[this.emblem() ?? ''] ?? '');
  ring = computed(() => FRAMES[this.frame() ?? ''] ?? null);
  thick = computed(() => Math.max(2, Math.round(this.size() / 12)));
}
