import { expect, test } from '@playwright/test';
import { register, toast } from './helpers';

const at = (n: number) => { const d = new Date(); d.setDate(d.getDate() + n); return d; };
const two = (n: number) => String(n).padStart(2, '0');

test('contactos: cumpleaños, ideas de regalo, conversaciones y calendario', async ({ browser }) => {
  const { page, api } = await register(browser, 'gente');
  await page.getByRole('link', { name: 'Contactos', exact: true }).click();
  await expect(page.getByText('Aún no hay nadie')).toBeVisible();
  const soon = at(5), year = soon.getFullYear() - 30;

  await page.getByRole('button', { name: 'Nuevo contacto' }).click();
  const dialog = page.getByRole('dialog', { name: 'Nuevo contacto' });
  await dialog.getByLabel('Nombre').fill('Bea Ruiz');
  await dialog.getByLabel('Día').selectOption(String(soon.getDate()));
  await dialog.getByLabel('Mes', { exact: true }).selectOption({ index: soon.getMonth() + 1 });
  await dialog.getByLabel('Año (opcional)').fill(String(year));
  await dialog.getByRole('button', { name: 'Añadir' }).click();
  await expect(page).toHaveURL(/\/contacts\/\d+/);
  await expect(page.locator('.big')).toContainText('Cumple 30 años en 5 días');

  // Los campos se guardan al salir de ellos
  await page.getByLabel('Teléfono').fill('+34 600 111 222');
  await page.getByLabel('Notas').fill('Le gusta el té');
  await page.getByLabel('Notas').press('Tab');
  await expect(page.getByRole('link', { name: 'Llamar' })).toHaveAttribute('href', 'tel:+34600111222');
  await page.getByLabel('Avisarme del cumpleaños').selectOption({ label: '14 días antes y ese día' });
  await page.getByLabel('Recordarme hablar').selectOption({ label: 'Cada mes' });

  await page.getByLabel('Nueva idea de regalo').fill('Tetera');
  await page.keyboard.press('Enter');
  await page.getByLabel('Nueva idea de regalo').fill('Libro');
  await page.keyboard.press('Enter');
  await page.getByRole('checkbox', { name: 'Regalado: Libro' }).click();
  await expect(page.locator('.done')).toHaveText('Libro');
  await page.getByLabel('De qué hablasteis').fill('Cambia de trabajo');
  await page.getByLabel('Día de la conversación').fill(at(-40).toLocaleDateString('sv'));
  await page.getByRole('button', { name: 'Hemos hablado' }).click();
  await expect(page.getByText('Hace 1 mes que no habláis')).toBeVisible();
  const id = page.url().split('/').pop();
  await expect.poll(() => api<any>('GET', `/contacts/${id}`)).toMatchObject({ phone: '+34 600 111 222', notes: 'Le gusta el té', remind_days: 14, every_days: 30, talk_due: true, birthday: { year }, ideas: 1 });

  // Listado
  await page.locator('a.back').click();
  await expect(page.locator('.sec', { hasText: 'Próximos cumpleaños' })).toContainText('1 idea de regalo');
  await page.getByRole('button', { name: 'He hablado con Bea Ruiz' }).click();
  await expect(page.getByText('Estás al día con todos.')).toBeVisible();

  // Calendario: el cumpleaños abre su ficha
  await page.goto('/calendar');
  await page.getByRole('button', { name: 'Semana', exact: true }).click();
  const weekday = (new Date().getDay() + 6) % 7;
  if (weekday + 5 > 6) await page.getByRole('button', { name: 'Semana siguiente' }).click();
  await expect(page.locator('.ev.birthday')).toHaveText('🎂 Bea Ruiz (30)');
  await page.locator('.ev.birthday').click();
  await expect(page.getByLabel('Nombre', { exact: true })).toHaveValue('Bea Ruiz');

  // Buscador rápido
  await page.goto('/dashboard');
  await expect(page.getByRole('link', { name: 'Contactos', exact: true })).toBeVisible();
  await page.keyboard.press('Control+k');
  await page.getByLabel('Buscar', { exact: true }).fill('ruiz');
  await page.getByRole('option', { name: /Bea Ruiz/ }).first().click();
  await expect(page).toHaveURL(new RegExp(`/contacts/${id}`));
});

test('contactos: importar un .vcf eligiendo a quién traer', async ({ browser }) => {
  const { page, api } = await register(browser, 'agenda');
  await api('POST', '/contacts', { name: 'Luis Pérez', phone: '700' });
  const card = (...l: string[]) => ['BEGIN:VCARD', 'VERSION:3.0', ...l, 'END:VCARD'].join('\r\n');
  const vcf = [
    card('FN:Ana Gil', 'TEL;TYPE=CELL:600 000 001', `BDAY:1990-${two(5)}-14`),
    card('FN:Luis Pérez', 'EMAIL:luis@example.com', 'BDAY:--0229'),
    card('FN:Fontanero', 'TEL:600 000 003'),
    'BEGIN:VCARD\r\nVERSION:2.1\r\nN;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:Mu=C3=B1oz;Bego=C3=B1a;;;\r\nEND:VCARD',
  ].join('\r\n');
  const sent: string[] = [];
  page.on('request', r => { if (r.method() === 'POST') sent.push(r.postData() ?? ''); });
  await page.goto('/contacts');
  const choose = (name: string, content: string) => page.locator('input[type=file]').setInputFiles({ name, mimeType: 'text/vcard', buffer: Buffer.from(content) });

  await choose('foto.vcf', 'esto no es una agenda');
  await expect(toast(page)).toContainText('No hay contactos en ese archivo');

  await choose('agenda.vcf', vcf);
  const dialog = page.getByRole('dialog', { name: 'Elegir contactos' });
  await expect(dialog.locator('li')).toHaveCount(4);
  // Marcados de entrada: con cumpleaños y sin estar ya en la app
  await expect(dialog.getByRole('checkbox', { name: /Ana Gil/ })).toBeChecked();
  await expect(dialog.getByRole('checkbox', { name: /Luis Pérez.*Ya lo tienes/ })).not.toBeChecked();
  await dialog.getByLabel('Buscar en el archivo').fill('begona');
  await dialog.getByRole('checkbox', { name: /Begoña Muñoz/ }).click();
  await dialog.getByLabel('Buscar en el archivo').fill('');
  await dialog.getByRole('checkbox', { name: /Luis Pérez/ }).click();
  await dialog.getByRole('button', { name: 'Traer a 3' }).click();
  await expect(toast(page).last()).toContainText('Contactos: 2 añadidos, 1 completado');
  await expect(page.locator('.all li')).toHaveCount(3);
  const list = await api<any[]>('GET', '/contacts');
  expect(list.find(c => c.name === 'Luis Pérez')).toMatchObject({ phone: '700', email: 'luis@example.com', birthday: { day: 29, month: 2, year: null } });
  // A quien no se elige no sale del dispositivo
  expect(sent.join()).toContain('Ana Gil');
  expect(sent.join()).not.toContain('Fontanero');
});

test.describe('con el servidor lento', () => {
  test.use({ serviceWorkers: 'block' });
  test('contactos: escribir la siguiente idea no se pierde al llegar la respuesta', async ({ browser }) => {
    const { page, api } = await register(browser, 'lento');
    const c = await api('POST', '/contacts', { name: 'Bea' });
    await page.goto(`/contacts/${c.id}`);
    await page.route('**/gifts', async r => { await new Promise(ok => setTimeout(ok, 600)); await r.continue(); });
    const field = page.getByLabel('Nueva idea de regalo');
    await field.fill('Tetera');
    await field.press('Enter');
    await field.fill('Libro');
    await expect(page.getByRole('checkbox', { name: 'Regalado: Tetera' })).toBeVisible();
    await expect(field).toHaveValue('Libro');
  });
});
