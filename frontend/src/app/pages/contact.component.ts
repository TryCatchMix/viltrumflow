import { Component, effect, inject, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { Observable } from 'rxjs';
import { ApiService } from '../core/api.service';
import { Birthday, ContactDetail, ContactInput, EVERY_OPTIONS } from '../core/models';
import { birthdayText, inDays, lastTalkText, telLink, turnsText } from '../core/people';
import { ToastService } from '../core/toast.service';
import { formatDay, today } from '../core/util';
import { BirthdayInputComponent } from '../shared/birthday-input.component';
import { IconComponent } from '../shared/icon.component';

/** Una persona. Cada campo se guarda al salir de él. */
@Component({
  selector: 'app-contact',
  standalone: true,
  imports: [FormsModule, RouterLink, IconComponent, BirthdayInputComponent],
  template: `
  <div class="page">
    <a class="back muted" routerLink="/contacts"><app-icon name="left" [size]="14" /> Contactos</a>
    @if (contact(); as c) {
      <header class="card head">
        <div class="row top">
          <span class="avatar">{{ c.name.charAt(0).toUpperCase() }}</span>
          <input class="title" [(ngModel)]="edit.name" (blur)="saveName()" (keydown.enter)="$any($event.target).blur()" maxlength="120" aria-label="Nombre" />
          <button class="btn ghost icon danger" (click)="remove()" title="Eliminar" [attr.aria-label]="'Eliminar ' + c.name"><app-icon name="trash" /></button>
        </div>
        @if (c.birthday) { <p class="big"><app-icon name="cake" /> {{ turns(c) }} <strong>{{ inDays(c.days_left!) }}</strong> <span class="muted">· {{ birthday(c.birthday) }}</span></p> }
        <div class="row wrap">
          @if (c.phone) { <a class="btn" [href]="tel(c.phone)"><app-icon name="phone" [size]="15" /> Llamar</a> }
          @if (c.email) { <a class="btn" [href]="'mailto:' + c.email"><app-icon name="mail" [size]="15" /> Escribir</a> }
        </div>
      </header>

      <div class="cols">
        <section class="card sec">
          <h2>Datos</h2>
          <div class="field"><span>Cumpleaños</span> <app-birthday-input [value]="c.birthday" (changed)="saveBirthday($event)" /></div>
          @if (c.birthday) {
            <label class="field">Avisarme del cumpleaños <select class="input" [ngModel]="c.remind_days" (ngModelChange)="save({ remind_days: $event })">
              <option [ngValue]="null">No avisar</option><option [ngValue]="0">Solo ese día</option>
              @for (n of leads; track n) { <option [ngValue]="n">{{ n === 1 ? '1 día antes' : n + ' días antes' }} y ese día</option> }</select></label>
          }
          <label class="field">Teléfono <input class="input" type="tel" [(ngModel)]="edit.phone" (blur)="saveText('phone')" maxlength="60" /></label>
          <label class="field">Email <input class="input" type="email" [(ngModel)]="edit.email" (blur)="saveText('email')" maxlength="254" /></label>
          <label class="field">Notas <textarea class="input" rows="5" [(ngModel)]="edit.notes" (blur)="saveText('notes')" maxlength="10000" placeholder="Talla, alergias, cómo se llaman sus hijos…"></textarea></label>
        </section>

        <div class="side">
          <section class="card sec">
            <h2>Ideas de regalo</h2>
            <ul>@for (g of c.gifts; track g.id) {
              <li class="row"><input type="checkbox" [checked]="!!g.given_on" (change)="run(api.giveGift(g.id, $any($event.target).checked))" [attr.aria-label]="'Regalado: ' + g.text" />
                <span class="grow" [class.done]="g.given_on">{{ g.text }}</span>@if (g.given_on) { <span class="muted small">{{ fmt(g.given_on) }}</span> }
                <button class="btn ghost icon sm" (click)="run(api.deleteGift(g.id))" [attr.aria-label]="'Quitar ' + g.text"><app-icon name="x" [size]="13" /></button></li>
            } @empty { <li class="muted small">Apunta las ideas cuando se te ocurran: saldrán en el aviso del cumpleaños.</li> }</ul>
            <form class="row" (ngSubmit)="addGift()"><input class="input" name="gift" [(ngModel)]="gift" maxlength="200" placeholder="Nueva idea" aria-label="Nueva idea de regalo" /><button class="btn" [disabled]="!gift.trim()">Añadir</button></form>
          </section>

          <section class="card sec">
            <h2>Mantener el contacto</h2>
            <label class="field">Recordarme hablar <select class="input" [ngModel]="c.every_days" (ngModelChange)="save({ every_days: $event })"><option [ngValue]="null">Sin recordatorio</option>
              @for (e of every; track e.days) { <option [ngValue]="e.days">{{ e.label }}</option> }</select></label>
            <p class="small" [class.due]="c.talk_due">@if (c.talk_due) { <app-icon name="alert" [size]="14" /> } {{ lastTalk(c) }}@if (c.talk_due_on && !c.talk_due) { <span class="muted"> · te avisaremos: {{ fmt(c.talk_due_on).toLowerCase() }}</span> }</p>
            <form class="talk" (ngSubmit)="addTalk()">
              <input class="input" name="note" [(ngModel)]="talk.note" maxlength="300" placeholder="¿De qué hablasteis? (opcional)" aria-label="De qué hablasteis" />
              <input class="input" type="date" name="day" [(ngModel)]="talk.day" [max]="todayStr" aria-label="Día de la conversación" />
              <button class="btn" [disabled]="!talk.day">Hemos hablado</button></form>
            <ul>@for (t of c.talks; track t.id) {
              <li class="row"><span class="muted small when">{{ fmt(t.day) }}</span><span class="grow">{{ t.note || 'Hablasteis' }}</span>
                <button class="btn ghost icon sm" (click)="run(api.deleteTalk(t.id))" [attr.aria-label]="'Quitar la conversación: ' + fmt(t.day)"><app-icon name="x" [size]="13" /></button></li>
            }</ul>
          </section>
        </div>
      </div>
    } @else { <div class="skeleton" style="height:260px"></div> }
  </div>`,
  styles: [`
    .back { display: inline-flex; align-items: center; gap: 4px; margin-bottom: 10px; font-size: 13px; }
    .head { padding: 18px; display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; margin-bottom: 14px; } .wrap { flex-wrap: wrap; }
    .avatar { width: 40px; height: 40px; border-radius: 50%; background: var(--surface-3); display: grid; place-content: center; font-size: 18px; font-weight: 600; flex: none; }
    .title { flex: 1; min-width: 0; font-size: 22px; font-weight: 650; border: none; background: none; color: var(--text); padding: 0; outline: none; &:focus { box-shadow: 0 2px 0 var(--accent); } }
    .big { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; font-size: 15px; app-icon { color: var(--accent-text); } }
    .cols { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; align-items: start; } .side { display: grid; gap: 14px; }
    .sec { padding: 16px; display: grid; gap: 12px; h2 { font-size: 15px; } }
    ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 2px; } li { min-height: 28px; }
    .grow { flex: 1; min-width: 0; overflow-wrap: anywhere; } .done { text-decoration: line-through; color: var(--text-3); } .small { font-size: 12.5px; } .when { min-width: 62px; }
    .due { display: flex; gap: 6px; align-items: center; app-icon { color: var(--warning); } }
    .talk { display: grid; grid-template-columns: 1fr auto; gap: 8px; input:first-child { grid-column: 1 / -1; } }
    @media (max-width: 760px) { .cols { grid-template-columns: minmax(0, 1fr); } }
  `],
})
export class ContactComponent {
  api = inject(ApiService);
  private toast = inject(ToastService);
  private router = inject(Router);
  /** Parámetro de ruta (/contacts/:id) */
  readonly id = input.required<string>();
  contact = signal<ContactDetail | null>(null);
  edit = { name: '', phone: '', email: '', notes: '' };
  gift = '';
  todayStr = today();
  talk = { note: '', day: today() };
  every = EVERY_OPTIONS; leads = [1, 3, 7, 14, 30];
  fmt = formatDay; inDays = inDays; turns = turnsText; birthday = birthdayText; lastTalk = lastTalkText; tel = telLink;

  constructor() {
    effect(() => {
      const id = Number(this.id());
      this.contact.set(null);
      this.api.contact(id).subscribe({
        next: c => { this.contact.set(c); this.edit = { name: c.name, phone: c.phone, email: c.email, notes: c.notes }; },
        error: e => { this.toast.error(e, 'No se pudo abrir el contacto'); this.router.navigate(['/contacts']); },
      });
    });
  }

  run(o: Observable<ContactDetail>, failed?: () => void) {
    o.subscribe({
      next: c => this.contact.set(c),
      error: e => { this.toast.error(e, 'No se pudo guardar'); failed?.(); const c = this.contact(); if (c) this.contact.set({ ...c }); },
    });
  }
  save(data: ContactInput) { const c = this.contact(); if (c) this.run(this.api.updateContact(c.id, data)); }
  saveName() {
    const name = this.edit.name.trim(), c = this.contact();
    if (!c || !name || name === c.name) { this.edit.name = c?.name ?? ''; return; }
    this.save({ name });
  }
  saveText(field: 'phone' | 'email' | 'notes') { if (this.contact() && this.edit[field].trim() !== this.contact()![field]) this.save({ [field]: this.edit[field] }); }
  saveBirthday(b: Birthday | null) {
    const c = this.contact();
    if (c && (b || c.birthday)) this.save({ birthday: b });
  }
  // El campo se vacía al enviar, no al responder: así no se borra lo siguiente que ya se esté escribiendo
  addGift() {
    const c = this.contact(), text = this.gift.trim();
    if (!c || !text) return;
    this.gift = '';
    this.run(this.api.addGift(c.id, text), () => (this.gift ||= text));
  }
  addTalk() {
    const c = this.contact(), sent = { ...this.talk, note: this.talk.note.trim() };
    if (!c) return;
    this.talk = { note: '', day: today() };
    this.run(this.api.addTalk(c.id, sent), () => { if (!this.talk.note) this.talk = sent; });
  }
  remove() {
    const c = this.contact();
    if (!c || !confirm(`¿Eliminar a «${c.name}» con sus notas e ideas de regalo?`)) return;
    this.api.deleteContact(c.id).subscribe({ next: () => { this.toast.show('Contacto eliminado'); this.router.navigate(['/contacts']); }, error: e => this.toast.error(e) });
  }
}
