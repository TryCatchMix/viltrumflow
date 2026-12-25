export const CURRENCIES: { code: string; label: string }[] = [
  { code: 'EUR', label: 'Euro (€)' }, { code: 'USD', label: 'Dólar estadounidense ($)' }, { code: 'GBP', label: 'Libra (£)' },
  { code: 'MXN', label: 'Peso mexicano ($)' }, { code: 'ARS', label: 'Peso argentino ($)' }, { code: 'COP', label: 'Peso colombiano ($)' },
  { code: 'CLP', label: 'Peso chileno ($)' }, { code: 'PEN', label: 'Sol peruano (S/)' }, { code: 'UYU', label: 'Peso uruguayo ($)' },
  { code: 'CHF', label: 'Franco suizo (CHF)' },
];
const MAX_CENTS = 1_000_000_000;

const formats = new Map<string, Intl.NumberFormat>();
function format(currency: string, compact: boolean): Intl.NumberFormat {
  const key = currency + compact;
  if (!formats.has(key)) {
    const extra = { useGrouping: 'always' as unknown as boolean, ...(compact && { maximumFractionDigits: 0 }) };
    formats.set(key, new Intl.NumberFormat('es-ES', { style: 'currency', currency, currencyDisplay: 'narrowSymbol', ...extra }));
  }
  return formats.get(key)!;
}
/** «1.234,50 €» */
export const formatMoney = (cents: number, currency = 'EUR') => format(currency, false).format(cents / 100);
/** Sin céntimos, para los ejes de los gráficos. */
export const formatMoneyShort = (cents: number, currency = 'EUR') => format(currency, true).format(cents / 100);

/** Céntimos de lo escrito a mano: «12,5», «12.50 €», «1.200», «1.234,56». Null si no es una cantidad válida. */
export function parseMoney(text: string): number | null {
  const s = text.replace(/[€$£\s\u00a0]/g, '').replace(/^(?:S\/|CHF)|(?:CHF|S\/|euros?|eur)$/gi, '');
  if (!/^\d[\d.,]*$/.test(s)) return null;
  const last = Math.max(s.lastIndexOf('.'), s.lastIndexOf(','));
  let whole = s, dec = '';
  if (last >= 0) {
    const tail = s.slice(last + 1), sep = s[last], both = s.includes('.') && s.includes(','), repeated = s.split(sep).length > 2;
    // Tres cifras detrás del único separador son miles («1.200»), salvo que haya otro distinto antes («1.234,567» no es válido)
    if (tail.length <= 2 && !(repeated && !both)) { whole = s.slice(0, last); dec = tail; }
    else if (tail.length !== 3 || both) return null;
  }
  if (!/^\d{1,3}([.,]\d{3})+$|^\d+$/.test(whole)) return null;
  const cents = Number(whole.replace(/[.,]/g, '')) * 100 + Number(dec.padEnd(2, '0'));
  return cents > 0 && cents <= MAX_CENTS ? cents : null;
}
/** Cantidad para volver a editarla en un campo de texto: «12,50». */
export const editMoney = (cents: number | null | undefined) => (cents ? (cents / 100).toFixed(cents % 100 ? 2 : 0).replace('.', ',') : '');

/** «12,50 café con Bea», «café 12,50 €» o «gasto 12 taxi» → importe y concepto. */
export function parseExpense(text: string): { amount_cents: number; note: string } | null {
  const t = text.trim().replace(/^gast(?:o|é|e|ado)\s+/i, '').replace(/(\d)\s+(€|\$|£|euros?\b)/i, '$1$2');
  const words = t.split(/\s+/);
  for (const [amount, rest] of [[words[0], words.slice(1)], [words[words.length - 1], words.slice(0, -1)]] as const) {
    const cents = parseMoney(amount ?? '');
    if (cents) return { amount_cents: cents, note: rest.join(' ').replace(/^(?:en|de)\s+/i, '').slice(0, 200) };
  }
  return null;
}

/** Identificador único también fuera de HTTPS, donde `crypto.randomUUID` no existe. */
export function uid(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
}
