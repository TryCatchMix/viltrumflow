import { Component, HostListener, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { ApiService } from '../core/api.service';
import { Birthday, Contact, ContactImport, EVERY_OPTIONS } from '../core/models';
import { fold } from '../core/nav';
import { birthdayText, inDays, lastTalkText, turnsText } from '../core/people';
import { ToastService } from '../core/toast.service';
import { formatDay } from '../core/util';
import { readVcards } from '../core/vcard';
import { BirthdayInputComponent } from '../shared/birthday-input.component';
import { IconComponent } from '../shared/icon.component';

const SOON_DAYS = 60;
const MAX_FILE_MB = 50;

@Component({
  selector: 'app-contacts',
  standalone: true,
  imports: [FormsModule, RouterLink, IconComponent, BirthdayInputComponent],
  template: `
  <div class="page">
    <div class="page-head">
      <div><h1>Contactos</h1><p>Cumpleaños, ideas de regalo y con quién toca hablar. Únicamente los ves tú.</p></div>
      <span class="spacer"></span>
      <input #file type="file" accept=".vcf,text/vcard,text/x-vcard" hidden (change)="read(file)" />
      <button class="btn" (click)="file.click()" [disabled]="busy()"><app-icon name="upload" [size]="15" /> Importar .vcf</button>
      <button class="btn primary" (click)="startNew()"><app-icon name="plus" [size]="15" /> Nuevo contacto</button>
    </div>

    @if (list(); as l) {
      @if (l.length) {
        <div class="cols">
          <section class="card sec">
            <h2><app-icon name="cake" /> Próximos cumpleaños</h2>
            @for (c of soon(); track c.id) {
              <a class="line" [routerLink]="['/contacts', c.id]"><span class="grow"><strong>{{ c.name }}</strong><span class="muted small">{{ turns(c) }} · {{ fmt(c.next_birthday!) }}@if (c.ideas) { · {{ c.ideas }} {{ c.ideas === 1 ? 'idea de regalo' : 'ideas de regalo' }} }</span></span>
                <span class="chip" [class.now]="c.days_left === 0">{{ inDays(c.days_left!) }}</span></a>
            } @empty { <p class="muted small">Ninguno en los próximos dos meses.</p> }
          </section>
          <section class="card sec">
            <h2><app-icon name="phone" /> Toca hablar con</h2>
            @for (c of due(); track c.id) {
              <div class="line"><a class="grow" [routerLink]="['/contacts', c.id]"><strong>{{ c.name }}</strong><span class="muted small">{{ lastTalk(c) }}</span></a>
                <button class="btn sm" (click)="talked(c)" [attr.aria-label]="'He hablado con ' + c.name">Hemos hablado</button></div>
            } @empty { <p class="muted small">{{ anyFrequency() ? 'Estás al día con todos.' : 'Abre un contacto y elige cada cuánto quieres hablar con esa persona: te lo recordaremos.' }}</p> }
          </section>
        </div>
        <div class="row bar"><input class="input" type="search" [ngModel]="q()" (ngModelChange)="q.set($event)" placeholder="Buscar por nombre, teléfono o email" aria-label="Buscar contactos" />
          <span class="muted small">{{ l.length }} {{ l.length === 1 ? 'contacto' : 'contactos' }}</span></div>
        <ul class="card all">
          @for (c of filtered(); track c.id) {
            <li><a class="line" [routerLink]="['/contacts', c.id]"><span class="avatar">{{ c.name.charAt(0).toUpperCase() }}</span>
              <span class="grow"><strong>{{ c.name }}</strong><span class="muted small">{{ c.birthday ? birthday(c.birthday) : c.phone || c.email || 'Sin cumpleaños' }}</span></span>
              @if (c.every_days) { <span class="muted small freq">{{ every(c.every_days) }}</span> }</a></li>
          } @empty { <li class="muted pad">Nadie coincide con «{{ q() }}».</li> }
        </ul>
      } @else {
        <div class="card empty"><h3>Aún no hay nadie</h3>
          <p>Añade a mano a las personas que te importan, o trae las que quieras de la agenda del móvil:<br />en Contactos, elige «Exportar» o «Compartir» y guarda el archivo <strong>.vcf</strong>.</p></div>
      }
    } @else { <div class="skeleton" style="height:240px"></div> }
  </div>

  @if (draft(); as d) {
    <div class="backdrop" (click)="draft.set(null)">
      <form class="modal" role="dialog" aria-label="Nuevo contacto" (click)="$event.stopPropagation()" (ngSubmit)="create()">
        <h2>Nuevo contacto</h2>
        <label class="field">Nombre <input class="input" name="name" [(ngModel)]="d.name" maxlength="120" required autofocus /></label>
        <div class="field"><span>Cumpleaños (opcional)</span> <app-birthday-input (changed)="d.birthday = $event" /></div>
        <label class="field">Hablar con esta persona <select class="input" name="every" [(ngModel)]="d.every_days"><option [ngValue]="null">Sin recordatorio</option>
          @for (e of everyOptions; track e.days) { <option [ngValue]="e.days">{{ e.label }}</option> }</select></label>
        <div class="actions"><button type="button" class="btn" (click)="draft.set(null)">Cancelar</button><button class="btn primary" [disabled]="!d.name.trim() || busy()">Añadir</button></div>
      </form>
    </div>
  }

  @if (found(); as f) {
    <div class="backdrop" (click)="found.set(null)">
      <div class="modal wide" role="dialog" aria-label="Elegir contactos" (click)="$event.stopPropagation()">
        <div><h2>¿A quién quieres traer?</h2><p class="muted small">El archivo se ha leído en este dispositivo. Solo se guardan las personas que marques.</p></div>
        <div class="row wrap">
          <input class="input grow" type="search" [ngModel]="fq()" (ngModelChange)="fq.set($event)" placeholder="Buscar en el archivo" aria-label="Buscar en el archivo" />
          <label class="row small"><input type="checkbox" [ngModel]="onlyBirthday()" (ngModelChange)="onlyBirthday.set($event)" /> Solo con cumpleaños</label>
        </div>
        <div class="row small"><button type="button" class="btn sm" (click)="pickAll(true)">Marcar todos</button><button type="button" class="btn sm" (click)="pickAll(false)">Desmarcar todos</button>
          <span class="spacer"></span><span class="muted">{{ picked().size }} de {{ f.length }}</span></div>
        <ul class="found">
          @for (p of shown(); track p.name) {
            <li><label class="line"><input type="checkbox" [checked]="picked().has(p.name)" (change)="pick(p.name, $any($event.target).checked)" />
              <span class="grow">{{ p.name }}<span class="muted small">{{ p.birthday ? birthday(p.birthday) : p.phone || p.email }}</span></span>
              @if (have().has(fold(p.name))) { <span class="chip" title="Solo se le añadirán los datos que le falten">Ya lo tienes</span> }</label></li>
          } @empty { <li class="muted pad">Nadie coincide.</li> }
        </ul>
        @if (matching().length > shown().length) { <p class="muted small">Se muestran {{ shown().length }} de {{ matching().length }}: busca para ver el resto.</p> }
        <div class="actions"><button class="btn" (click)="found.set(null)">Cancelar</button>
          <button class="btn primary" (click)="importPicked()" [disabled]="!picked().size || busy()">{{ picked().size ? 'Traer a ' + picked().size : 'Elige a alguien' }}</button></div>
      </div>
    </div>
  }`,
  styles: [`
    .cols { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; margin-bottom: 18px; }
    .sec { padding: 16px 16px 12px; display: grid; gap: 4px; align-content: start; h2 { display: flex; gap: 8px; align-items: center; font-size: 15px; margin-bottom: 4px; } }
    .line { display: flex; align-items: center; gap: 10px; padding: 7px 8px; margin: 0 -8px; border-radius: var(--radius-sm); color: var(--text); &:hover { background: var(--surface-2); text-decoration: none; } }
    a:hover { text-decoration: none; } .line a { color: var(--text); }
    .grow { flex: 1; min-width: 0; display: grid; overflow-wrap: anywhere; } input.grow { display: block; } strong { font-weight: 500; } .small { font-size: 12.5px; }
    .chip.now { background: var(--accent); color: var(--on-accent); }
    .bar { margin-bottom: 10px; input { max-width: 360px; } }
    .all { list-style: none; margin: 0; padding: 6px 16px; } .pad { padding: 12px 0; }
    .avatar { width: 30px; height: 30px; border-radius: 50%; background: var(--surface-3); display: grid; place-content: center; font-weight: 600; flex: none; }
    .wide { max-width: 520px; } .wrap { flex-wrap: wrap; } .found { list-style: none; margin: 0; padding: 0 8px; max-height: 44vh; overflow-y: auto; border: 1px solid var(--border); border-radius: var(--radius-sm); .line { margin: 0 -4px; cursor: pointer; } }
    @media (max-width: 760px) { .cols { grid-template-columns: minmax(0, 1fr); } .freq { display: none; } }
  `],
})
export class ContactsComponent {
  private api = inject(ApiService);
  private toast = inject(ToastService);
  private router = inject(Router);
  list = signal<Contact[] | null>(null);
  busy = signal(false);
  q = signal('');
  draft = signal<{ name: string; birthday: Birthday | null; every_days: number | null } | null>(null);
  found = signal<ContactImport[] | null>(null);
  picked = signal(new Set<string>());
  fq = signal('');
  onlyBirthday = signal(false);
  everyOptions = EVERY_OPTIONS;
  fmt = formatDay; inDays = inDays; turns = turnsText; lastTalk = lastTalkText; birthday = birthdayText; fold = fold;

  soon = computed(() => (this.list() ?? []).filter(c => c.days_left !== null && c.days_left <= SOON_DAYS).sort((a, b) => a.days_left! - b.days_left! || a.name.localeCompare(b.name)).slice(0, 8));
  due = computed(() => (this.list() ?? []).filter(c => c.talk_due).sort((a, b) => a.talk_due_on!.localeCompare(b.talk_due_on!)));
  anyFrequency = computed(() => !!this.list()?.some(c => c.every_days));
  filtered = computed(() => {
    const q = fold(this.q().trim()), digits = q.replace(/\D/g, '');
    return (this.list() ?? []).filter(c => !q || fold(`${c.name} ${c.email}`).includes(q) || (digits.length > 2 && c.phone.replace(/\D/g, '').includes(digits)))
      .sort((a, b) => a.name.localeCompare(b.name, 'es'));
  });
  have = computed(() => new Set((this.list() ?? []).map(c => fold(c.name))));
  matching = computed(() => { const q = fold(this.fq().trim()); return (this.found() ?? []).filter(p => (!this.onlyBirthday() || p.birthday) && (!q || fold(p.name).includes(q))); });
  shown = computed(() => this.matching().slice(0, 300));

  constructor() { this.load(); }
  @HostListener('document:keydown.escape') onEsc() { this.draft.set(null); this.found.set(null); }

  private load() { this.api.contacts().subscribe({ next: l => this.list.set(l), error: e => { this.toast.error(e, 'No se pudieron cargar los contactos'); this.list.update(l => l ?? []); } }); }
  every(days: number) { return EVERY_OPTIONS.find(e => e.days === days)?.label ?? `Cada ${days} días`; }

  startNew() { this.draft.set({ name: '', birthday: null, every_days: null }); }
  create() {
    const d = this.draft();
    if (!d?.name.trim()) return;
    this.busy.set(true);
    this.api.createContact(d).subscribe({
      next: c => { this.busy.set(false); this.router.navigate(['/contacts', c.id]); },
      error: e => { this.busy.set(false); this.toast.error(e, 'No se pudo añadir'); },
    });
  }
  talked(c: Contact) { this.api.addTalk(c.id, {}).subscribe({ next: () => { this.toast.success(`Apuntado: hoy has hablado con ${c.name}`); this.load(); }, error: e => this.toast.error(e) }); }

  async read(input: HTMLInputElement) {
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    if (file.size > MAX_FILE_MB * 1024 * 1024) { this.toast.show(`El archivo pasa de ${MAX_FILE_MB} MB: expórtalo sin fotos`, 'error'); return; }
    this.busy.set(true);
    const people = await readVcards(file).catch(() => []);
    this.busy.set(false);
    if (!people.length) { this.toast.show('No hay contactos en ese archivo. Tiene que ser un .vcf exportado de tu agenda', 'error'); return; }
    this.fq.set(''); this.onlyBirthday.set(false);
    // De entrada, quien tiene cumpleaños y aún no está: es lo que suele interesar de una agenda entera
    this.picked.set(new Set(people.filter(p => p.birthday && !this.have().has(fold(p.name))).map(p => p.name)));
    this.found.set(people);
  }
  pick(name: string, on: boolean) { this.picked.update(s => { const n = new Set(s); on ? n.add(name) : n.delete(name); return n; }); }
  /** Marca o desmarca a todos los que cumplen el filtro, no solo a los que caben en pantalla. */
  pickAll(on: boolean) { this.picked.update(s => { const n = new Set(s); for (const p of this.matching()) on ? n.add(p.name) : n.delete(p.name); return n; }); }
  importPicked() {
    const people = (this.found() ?? []).filter(p => this.picked().has(p.name));
    if (people.length > 2000) { this.toast.show('Trae como mucho 2000 personas de una vez', 'error'); return; }
    this.busy.set(true);
    this.api.importContacts(people).subscribe({
      next: r => {
        this.busy.set(false); this.found.set(null); this.load();
        const parts = [r.created && `${r.created} ${r.created === 1 ? 'añadido' : 'añadidos'}`, r.updated && `${r.updated} ${r.updated === 1 ? 'completado' : 'completados'}`, r.skipped && `${r.skipped} sin cambios`];
        this.toast.success(`Contactos: ${parts.filter(Boolean).join(', ')}`);
      },
      error: e => { this.busy.set(false); this.toast.error(e, 'No se pudieron importar'); },
    });
  }
}
