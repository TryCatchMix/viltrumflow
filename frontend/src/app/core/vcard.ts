import type { Birthday, ContactImport } from './models';

/** Texto de un valor «quoted-printable» (vCard 2.1, lo que exportan muchos Android). */
function quotedPrintable(s: string, charset: string): string {
  const bytes: number[] = [];
  for (let i = 0; i < s.length; i++) {
    const hex = s[i] === '=' ? s.slice(i + 1, i + 3) : '';
    if (/^[0-9A-F]{2}$/i.test(hex)) { bytes.push(parseInt(hex, 16)); i += 2; } else bytes.push(...new TextEncoder().encode(s[i]));
  }
  try { return new TextDecoder(charset).decode(new Uint8Array(bytes)); } catch { return new TextDecoder().decode(new Uint8Array(bytes)); }
}
const unescape = (s: string) => s.replace(/\\([nN,;:\\])/g, (_, c) => (c === 'n' || c === 'N' ? ' ' : c));
const clean = (s: string) => unescape(s).replace(/\s+/g, ' ').trim();

/** Fecha de nacimiento, con o sin año: «1990-05-14», «19900514», «--0514», «1990-05-14T00:00:00Z». */
export function parseBirthday(value: string, omitYear?: string): Birthday | null {
  const m = value.trim().match(/^(\d{4}|--)-?(\d{2})-?(\d{2})(?:$|T|\s)/);
  if (!m) return null;
  const month = Number(m[2]), day = Number(m[3]), y = m[1] === '--' || m[1] === omitYear ? null : Number(m[1]);
  // 1604 es el año que pone Apple cuando no se sabe; 0000 y 1900, el de otras agendas
  const year = y === null || y < 1901 || y > new Date().getFullYear() ? null : y;
  const last = month >= 1 && month <= 12 ? new Date(year ?? 2000, month, 0).getDate() : 0;
  return day >= 1 && day <= last ? { day, month, year } : null;
}

/** Personas de un archivo de contactos (vCard 2.1, 3.0 y 4.0). Se lee en el dispositivo: el archivo no se envía. */
export function parseVcards(text: string): ContactImport[] {
  const raw = text.replace(/\r\n?/g, '\n').split('\n'), lines: string[] = [];
  for (const l of raw) {
    const prev = lines[lines.length - 1];
    if (/^[ \t]/.test(l) && prev !== undefined) lines[lines.length - 1] = prev + l.slice(1);
    // En «quoted-printable» el corte de línea se marca con «=» al final
    else if (prev?.endsWith('=') && /^[^:]*QUOTED-PRINTABLE/i.test(prev)) lines[lines.length - 1] = prev.slice(0, -1) + l;
    else lines.push(l);
  }
  const people = new Map<string, ContactImport>();
  let card: { fn?: string; n?: string; org?: string; tel?: string; mobile?: string; email?: string; birthday?: Birthday | null } | null = null;
  for (const line of lines) {
    const colon = line.search(/:(?=(?:[^"]*"[^"]*")*[^"]*$)/);  // los parámetros entre comillas pueden llevar «:»
    if (colon < 0) continue;
    const [prop, ...params] = line.slice(0, colon).split(';'), name = prop.replace(/^[^.]*\./, '').toUpperCase(), flags = params.join(';').toUpperCase();
    let value = line.slice(colon + 1);
    if (name === 'BEGIN') { if (value.trim().toUpperCase() === 'VCARD') card = {}; continue; }
    if (!card) continue;
    if (flags.includes('QUOTED-PRINTABLE')) value = quotedPrintable(value, flags.match(/CHARSET=([^;]+)/)?.[1] ?? 'utf-8');
    if (name === 'FN') card.fn = clean(value);
    else if (name === 'N') {
      const [family, given, middle] = value.split(/(?<!\\);/).map(clean);
      card.n = [given, middle, family].filter(Boolean).join(' ');
    } else if (name === 'ORG') card.org = clean(value.split(/(?<!\\);/)[0]);
    else if (name === 'TEL') {
      const tel = clean(value.replace(/^tel:/i, ''));
      if (/CELL|MOBILE/.test(flags)) card.mobile ??= tel; else card.tel ??= tel;
    } else if (name === 'EMAIL') card.email ??= clean(value);
    else if (name === 'BDAY') card.birthday ??= parseBirthday(value, flags.match(/X-APPLE-OMIT-YEAR=(\d{4})/)?.[1]);
    else if (name === 'END' && value.trim().toUpperCase() === 'VCARD') {
      const who = (card.fn || card.n || card.org || '').slice(0, 120).trim(), key = who.toLowerCase();
      if (who) {
        const same = people.get(key);  // la misma persona guardada en dos cuentas: se juntan sus datos
        people.set(key, {
          name: same?.name ?? who, phone: same?.phone || (card.mobile ?? card.tel ?? '').slice(0, 60),
          email: same?.email || (card.email ?? '').slice(0, 254), birthday: same?.birthday ?? card.birthday ?? null,
        });
      }
      card = null;
    }
  }
  return [...people.values()].sort((a, b) => a.name.localeCompare(b.name, 'es'));
}

/** Lee el archivo como UTF-8 y, si no lo es, como la codificación antigua de Windows. */
export async function readVcards(file: File): Promise<ContactImport[]> {
  const bytes = await file.arrayBuffer();
  let text: string;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { text = new TextDecoder('windows-1252').decode(bytes); }
  return parseVcards(text);
}
