import { Birthday, Contact } from './models';

export const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

export const birthdayText = (b: Birthday) => `${b.day} de ${MONTHS[b.month - 1]}${b.year ? ' de ' + b.year : ''}`;
/** «hoy», «mañana», «en 12 días» */
export const inDays = (n: number) => (n === 0 ? 'hoy' : n === 1 ? 'mañana' : `en ${n} días`);
export const turnsText = (c: Pick<Contact, 'turns'>) => (c.turns ? `Cumple ${c.turns} ${c.turns === 1 ? 'año' : 'años'}` : 'Cumple años');
/** «3 semanas», «2 meses», «1 año» */
export function ago(days: number): string {
  for (const [size, one, many] of [[365, 'año', 'años'], [30, 'mes', 'meses'], [7, 'semana', 'semanas']] as const) {
    if (days >= size) { const n = Math.floor(days / size); return `${n} ${n === 1 ? one : many}`; }
  }
  return `${days} ${days === 1 ? 'día' : 'días'}`;
}
export function daysSince(day: string): number {
  const [y, m, d] = day.split('-').map(Number), now = new Date();
  return Math.round((Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) - Date.UTC(y, m - 1, d)) / 86_400_000);
}
export function lastTalkText(c: Pick<Contact, 'last_talk_on'>): string {
  if (!c.last_talk_on) return 'Aún no has apuntado ninguna conversación';
  const n = daysSince(c.last_talk_on);
  return n <= 0 ? 'Habéis hablado hoy' : n === 1 ? 'Hablasteis ayer' : `Hace ${ago(n)} que no habláis`;
}
/** Enlace para llamar: solo cifras y el «+» inicial. */
export const telLink = (phone: string) => 'tel:' + phone.replace(/(?!^\+)[^\d]/g, '');
