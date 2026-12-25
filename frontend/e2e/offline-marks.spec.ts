import { expect, test } from '@playwright/test';
import { register, taskRow, toast, waitForServiceWorker } from './helpers';

const outbox = (page: any) => page.evaluate(() => JSON.parse(localStorage.getItem('vf-outbox') || '{}'));

test('sin conexión: completar tareas, subtareas y rutinas, y enviarlo al volver', async ({ browser }) => {
  const { page, context, api } = await register(browser, 'marcas');
  const task = await api('POST', '/tasks', { title: 'Pagar el alquiler' });
  await api('POST', '/tasks', { title: 'Hacer la transferencia', parent_task_id: task.id });
  const other = await api('POST', '/tasks', { title: 'Llamar al casero' });
  await api('POST', '/tasks', { title: 'Regar las plantas', recurrence: 'weekly', due_date: '2030-05-06T00:00:00Z', all_day: true });
  const habit = await api('POST', '/habits', { title: 'Leer' });
  const water = await api('POST', '/habits', { title: 'Agua', target_count: 3, unit: 'vasos' });
  await waitForServiceWorker(page);
  await page.goto('/tasks');
  await expect(taskRow(page, 'Pagar el alquiler')).toBeVisible();
  await page.goto('/today');
  await expect(page.locator('.item', { hasText: 'Agua' })).toBeVisible();

  await context.setOffline(true);
  await page.locator('.item', { hasText: 'Leer' }).locator('.check').click();
  await page.locator('.item', { hasText: 'Agua' }).getByLabel('Uno más').click();
  await page.goto('/tasks');  // recarga completa sin red: lo marcado sigue marcado
  await taskRow(page, 'Pagar el alquiler').click();
  await page.locator('.drawer .sub', { hasText: 'Hacer la transferencia' }).locator('input').click();
  await page.keyboard.press('Escape');
  await taskRow(page, 'Regar las plantas').locator('.check').click();
  await expect(toast(page)).toContainText('se creará al volver la red');
  // se marca por error y se desmarca: cuenta el último estado
  await taskRow(page, 'Llamar al casero').locator('.check').click();
  await expect(taskRow(page, 'Llamar al casero')).toHaveCount(0);
  await page.getByLabel('Estado', { exact: true }).selectOption('completed');
  await taskRow(page, 'Llamar al casero').locator('.check').click();
  await expect(page.getByRole('status').filter({ hasText: 'Sin conexión' })).toContainText('5 sin enviar');
  await page.goto('/today');
  await expect(page.locator('.item', { hasText: 'Leer' })).toHaveClass(/done/);
  await expect(page.locator('.item', { hasText: 'Agua' })).toContainText('1');

  await context.setOffline(false);
  await expect(toast(page).filter({ hasText: 'Sincronizados 5 cambios' })).toBeVisible();
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Madrid' }).format(new Date());
  const habits = await api('GET', `/habits/day?day=${day}`);
  expect(habits.find((h: any) => h.id === habit.id).checked).toBe(true);
  expect(habits.find((h: any) => h.id === water.id).count).toBe(1);
  const tasks = await api('GET', '/tasks?include_archived=true');
  expect(tasks.find((t: any) => t.id === task.id).subtasks[0].status).toBe('completed');
  expect(tasks.find((t: any) => t.id === other.id).status).toBe('todo');
  expect(tasks.filter((t: any) => t.title === 'Regar las plantas').map((t: any) => t.status).sort()).toEqual(['completed', 'todo']);
  expect((await outbox(page)).marks).toEqual([]);
});

test('sin conexión: la compra en un súper sin cobertura, sin haber abierto antes la lista', async ({ browser, request }) => {
  const { page, context, api } = await register(browser, 'super');
  const list = await api('POST', '/lists', { name: 'Compra', emoji: '🛒', items: ['Leche', 'Huevos', 'Pan'] });
  await waitForServiceWorker(page);
  await page.goto('/dashboard');
  // la app deja las listas en el dispositivo por su cuenta
  await expect.poll(() => page.evaluate(async id => {
    for (const k of await caches.keys()) if (await (await caches.open(k)).match(`/api/v1/lists/${id}`)) return true;
    return false;
  }, list.id), { timeout: 20_000 }).toBe(true);

  await context.setOffline(true);
  await page.goto(`/lists/${list.id}`);
  const pending = page.locator('ul.items:not(.done) li label');
  await pending.filter({ hasText: 'Leche' }).getByRole('checkbox').click();
  await page.getByLabel('Añadir a la lista').fill('Café, Tomates');
  await page.keyboard.press('Enter');
  await expect(pending).toHaveCount(4);
  await pending.filter({ hasText: 'Café' }).getByRole('checkbox').click();
  await expect(page.getByText('Hecho (2)')).toBeVisible();
  await page.goto('/lists');
  await expect(page.locator('.lcard')).toContainText('3 por hacer de 5');

  // Mientras tanto, otra persona marca el pan
  const headers = { Authorization: `Bearer ${await page.evaluate(() => localStorage.getItem('vf-access'))}` };
  const pan = list.items.find((i: any) => i.text === 'Pan');
  await request.patch(`/api/v1/lists/items/${pan.id}`, { headers, data: { checked: true } });

  await context.setOffline(false);
  await expect.poll(async () => (await api('GET', `/lists/${list.id}`)).items.map((i: any) => `${i.text}:${i.checked}`).sort())
    .toEqual(['Café:true', 'Huevos:false', 'Leche:true', 'Pan:true', 'Tomates:false']);
  await expect(page.locator('.lcard')).toContainText('2 por hacer de 5');
  await expect.poll(async () => (await outbox(page)).items.length + (await outbox(page)).marks.length).toBe(0);
});

test.describe('mala cobertura', () => {
  test.use({ serviceWorkers: 'block' });
  test('el móvil cree que hay red pero no llega nada: se guarda, no cierra la sesión y se reintenta', async ({ browser }) => {
    const { page, api } = await register(browser, 'cobertura');
    await api('POST', '/tasks', { title: 'Recoger el paquete' });
    await page.goto('/tasks');
    await expect(taskRow(page, 'Recoger el paquete')).toBeVisible();

    await page.route('**/api/v1/**', r => r.abort());
    await taskRow(page, 'Recoger el paquete').locator('.check').click();
    await expect.poll(async () => (await outbox(page)).marks?.length).toBe(1);

    // la sesión caduca justo entonces: la renovación también falla, pero no por eso se pierde nada
    await page.unroute('**/api/v1/**');
    await page.route('**/api/v1/**', r => (r.request().url().endsWith('/auth/refresh') ? r.abort() : r.fulfill({ status: 401, json: { detail: 'Token caducado' } })));
    await page.goto('/tasks');
    await page.waitForTimeout(1000);
    await expect(page).toHaveURL(/tasks/);
    expect((await outbox(page)).marks).toHaveLength(1);

    await page.unroute('**/api/v1/**');
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));  // vuelve a la app
    await expect.poll(async () => (await api('GET', '/tasks'))[0].status).toBe('completed');
  });
});
