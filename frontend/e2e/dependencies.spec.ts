import { Page, expect, test } from '@playwright/test';
import { register, taskRow, toast } from './helpers';

const at = (n: number) => { const d = new Date(); d.setDate(d.getDate() + n); return d.toLocaleDateString('sv'); };
const due = (n: number) => ({ due_date: `${at(n)}T00:00:00Z`, all_day: true });
/** Responde a las confirmaciones con lo que diga `answer` y guarda sus textos. */
function dialogs(page: Page, state: { accept: boolean }) {
  const seen: string[] = [];
  page.removeAllListeners('dialog');
  page.on('dialog', d => { seen.push(d.message()); return state.accept ? d.accept() : d.dismiss(); });
  return seen;
}

test('dependencias: se enlazan en la tarea y completar una bloqueada pide confirmación', async ({ browser }) => {
  const { page, api } = await register(browser, 'obra');
  const p = await api('POST', '/projects', { name: 'Obra' });
  const permiso = await api('POST', '/tasks', { title: 'Pedir permiso', project_id: p.id });
  const pintar = await api('POST', '/tasks', { title: 'Pintar', project_id: p.id });
  await page.goto('/tasks');
  await taskRow(page, 'Pintar').click();
  const drawer = page.getByRole('dialog', { name: 'Editar tarea' });
  const add = drawer.getByLabel('Añadir una tarea que hay que terminar antes');
  await add.selectOption({ label: 'Pedir permiso' });
  await expect(drawer.locator('.deps')).toContainText('Pedir permiso');
  await expect(add).toBeDisabled();  // no queda ninguna otra
  await drawer.getByRole('button', { name: 'Guardar' }).click();
  await expect(taskRow(page, 'Pintar')).toContainText('bloqueada');

  // La otra no se puede enlazar al revés: cerraría un círculo
  await taskRow(page, 'Pedir permiso').click();
  await expect(drawer).toContainText('La están esperando «Pintar»');
  await expect(add).toBeDisabled();
  await page.keyboard.press('Escape');

  // Decir que no la deja como estaba, sin mensaje de error
  const state = { accept: false }, seen = dialogs(page, state);
  const box = page.getByRole('checkbox', { name: 'Completar Pintar' });
  await box.click();
  await expect.poll(() => seen.length).toBe(1);
  expect(seen[0]).toContain('Esta tarea espera a «Pedir permiso», que aún no está terminada');
  await expect(box).not.toBeChecked();
  await expect(toast(page)).toHaveCount(0);
  expect((await api('GET', `/tasks/${pintar.id}`)).status).toBe('todo');

  // Decir que sí la completa
  state.accept = true;
  await box.click();
  await expect.poll(async () => (await api('GET', `/tasks/${pintar.id}`)).status).toBe('completed');
  await api('PUT', `/tasks/${pintar.id}`, { status: 'todo' });

  // Al terminar la primera, la segunda queda libre y ya no pregunta
  await page.reload();
  await page.getByRole('checkbox', { name: 'Completar Pedir permiso' }).click();
  await expect(toast(page)).toContainText('Ya puedes empezar «Pintar»');
  await expect(taskRow(page, 'Pintar')).not.toContainText('bloqueada');
  await box.click();
  await expect.poll(async () => (await api('GET', `/tasks/${pintar.id}`)).status).toBe('completed');
  expect(seen).toHaveLength(2);
  expect(permiso.id).toBeTruthy();
});

test('dependencias: sin conexión también pregunta', async ({ browser }) => {
  const { page, api, context } = await register(browser, 'tunel');
  const p = await api('POST', '/projects', { name: 'Obra' });
  const a = await api('POST', '/tasks', { title: 'Primera', project_id: p.id });
  const b = await api('POST', '/tasks', { title: 'Segunda', project_id: p.id, blocked_by: [a.id] });
  await page.goto('/tasks');
  await expect(taskRow(page, 'Segunda')).toContainText('bloqueada');
  const state = { accept: false }, seen = dialogs(page, state);
  await context.setOffline(true);
  const box = page.getByRole('checkbox', { name: 'Completar Segunda' });
  await box.click();
  await expect.poll(() => seen.length).toBe(1);
  await expect(box).not.toBeChecked();
  state.accept = true;
  await box.click();
  await expect.poll(() => seen.length).toBe(2);
  await context.setOffline(false);
  await expect(toast(page).filter({ hasText: 'Sincronizado' })).toBeVisible({ timeout: 20_000 });
  expect((await api('GET', `/tasks/${b.id}`)).status).toBe('completed');
});

test('cronograma: mover, alargar, avisar de choques y ajustar fechas', async ({ browser }) => {
  const { page, api } = await register(browser, 'gantt');
  const p = await api('POST', '/projects', { name: 'Mudanza' });
  const a = await api('POST', '/tasks', { title: 'Empaquetar', project_id: p.id, ...due(3), start_date: at(1) });
  const b = await api('POST', '/tasks', { title: 'Camión', project_id: p.id, ...due(5), blocked_by: [a.id] });
  await api('POST', '/tasks', { title: 'Elegir cortinas', project_id: p.id });
  await page.goto('/projects');
  await page.getByRole('link', { name: 'Cronograma de Mudanza' }).click();
  const bar = (t: string) => page.locator('.bar[aria-label^="' + t + '"]');
  await expect(bar('Camión')).toHaveAttribute('aria-label', /espera a «Empaquetar»/);
  await expect(page.locator('path.arrow')).toHaveCount(1);
  await expect(page.locator('.warn')).toHaveCount(0);
  await expect(page.locator('.loose')).toContainText('Elegir cortinas');

  // Arrastrar tres días a la derecha (34 px por día) y no abrir la ficha al soltar
  const drag = async (x: number, y: number, dx: number) => { await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + dx / 2, y); await page.mouse.move(x + dx, y); await page.mouse.up(); };
  let r = (await bar('Empaquetar').boundingBox())!;
  await drag(r.x + r.width / 2, r.y + r.height / 2, 34 * 3);
  await expect.poll(async () => { const t = await api('GET', `/tasks/${a.id}`); return [t.start_date, t.due_date.slice(0, 10)]; }).toEqual([at(4), at(6)]);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('.warn')).toContainText('«Camión» empieza antes de que acabe la tarea a la que espera');
  await expect(page.locator('path.arrow.bad')).toHaveCount(1);

  // Alargar por el extremo derecho
  await page.waitForTimeout(200);
  r = (await bar('Empaquetar').boundingBox())!;
  await drag(r.x + r.width - 2, r.y + r.height / 2, 34);
  await expect.poll(async () => { const t = await api('GET', `/tasks/${a.id}`); return [t.start_date, t.due_date.slice(0, 10)]; }).toEqual([at(4), at(7)]);

  await page.getByRole('button', { name: 'Ajustar fechas' }).click();
  await expect(toast(page)).toContainText('Movida «Camión»');
  await expect(page.locator('.warn')).toHaveCount(0);
  expect((await api('GET', `/tasks/${b.id}`)).due_date.slice(0, 10)).toBe(at(7));

  // Teclado: varias pulsaciones, un solo cambio guardado
  let puts = 0;
  page.on('request', q => { if (q.method() === 'PUT') puts++; });
  await bar('Camión').focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Shift+ArrowRight');
  await expect.poll(async () => { const t = await api('GET', `/tasks/${b.id}`); return [t.start_date, t.due_date.slice(0, 10)]; }).toEqual([at(9), at(10)]);
  expect(puts).toBe(1);

  // Un clic abre la ficha, con sus fechas
  await bar('Camión').click();
  await expect(page.getByLabel('Empieza (si dura varios días)')).toHaveValue(at(9));
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Meses' }).click();
  await expect(bar('Camión')).toBeVisible();
});
