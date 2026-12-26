import { Page, expect, test } from '@playwright/test';
import { register, taskRow, waitForServiceWorker } from './helpers';

// El Chromium headless ligero no admite notificaciones; el completo, sí
test.use({ channel: 'chromium' });

/**
 * Apunta lo que muestra el service worker. No se consulta `getNotifications` en bucle: Chromium borra de su registro
 * un aviso que aún no ha terminado de pintar si se le pregunta en ese momento.
 */
async function watch(page: Page) {
  await page.context().serviceWorkers()[0].evaluate(() => {
    const sw = self as any, show = sw.registration.showNotification.bind(sw.registration);
    sw.__shown = [];
    sw.registration.showNotification = async (title: string, o: any) => { await show(title, o); sw.__shown.push({ title, body: o.body, actions: (o.actions ?? []).map((a: any) => a.title) }); };
  });
}
/** Último aviso mostrado y ya pintado. */
const shown = (page: Page) => page.context().serviceWorkers()[0].evaluate(() => (self as any).__shown.at(-1));
const current = (page: Page) => page.context().serviceWorkers()[0].evaluate(async () =>
  (await (self as any).registration.getNotifications()).map((n: any) => ({ title: n.title, actions: n.actions.map((a: any) => a.title) })));

/** Pulsa un botón de la notificación visible (el navegador de pruebas no tiene centro de notificaciones). */
async function press(page: Page, action: string) {
  await page.waitForTimeout(500);  // que termine de pintarse
  await page.context().serviceWorkers()[0].evaluate(async action => {
    const sw = self as any;
    const [notification] = await sw.registration.getNotifications();
    sw.dispatchEvent(new sw.NotificationEvent('notificationclick', { notification, action }));
  }, action);
}

test('notificación: «Hecha», deshacer y posponer sin abrir la app', async ({ browser }) => {
  const { page, context, api } = await register(browser, 'avisos');
  await context.grantPermissions(['notifications']);
  await waitForServiceWorker(page);
  await page.waitForLoadState('networkidle');  // que no recoja el aviso la pantalla que se va a cerrar
  await watch(page);
  const due = new Date(Date.now() + 10 * 60_000).toISOString();
  await api('POST', '/tasks', { title: 'Llamar al banco', due_date: due, all_day: false, reminder_minutes: 30 });
  await page.goto('/tasks');  // al abrir la app se recogen los avisos pendientes
  await expect(taskRow(page, 'Llamar al banco')).toBeVisible();
  await page.waitForTimeout(1500);  // este lo muestra la página, no el service worker
  expect(await current(page)).toEqual([{ title: 'Recordatorio: Llamar al banco', actions: ['Hecha', 'Posponer 1 h'] }]);

  await press(page, 'done');
  await expect.poll(() => shown(page)).toEqual({ title: 'Recordatorio: Llamar al banco', body: 'Hecha.', actions: ['Deshacer'] });
  await expect(taskRow(page, 'Llamar al banco')).toHaveCount(0);  // la pestaña abierta se entera sola

  await press(page, 'undo');
  await expect(taskRow(page, 'Llamar al banco')).toBeVisible();
  await expect.poll(() => shown(page)).toEqual({ title: 'Recordatorio: Llamar al banco', body: 'Deshecho.', actions: [] });
});

test('notificación: sin red avisa de que no se ha guardado y deja volver a pulsar', async ({ browser }) => {
  const { page, context, api } = await register(browser, 'avisored');
  await context.grantPermissions(['notifications']);
  await waitForServiceWorker(page);
  await page.waitForLoadState('networkidle');  // que no recoja el aviso la pantalla que se va a cerrar
  await watch(page);
  const due = new Date(Date.now() + 10 * 60_000).toISOString();
  await api('POST', '/tasks', { title: 'Comprar pan', due_date: due, all_day: false, reminder_minutes: 30 });
  await page.goto('/today');
  await page.waitForTimeout(1500);
  expect(await current(page)).toHaveLength(1);
  await context.setOffline(true);
  await press(page, 'snooze');
  await expect.poll(() => shown(page)).toMatchObject({ body: expect.stringContaining('no se ha guardado'), actions: ['Hecha', 'Posponer 1 h'] });
  await context.setOffline(false);
  await press(page, 'snooze');
  await expect.poll(() => shown(page)).toMatchObject({ body: expect.stringContaining('Te lo recuerdo a las'), actions: ['Deshacer'] });
});

test('abrir una tarea desde un aviso (iPhone o pulsando el aviso)', async ({ browser }) => {
  const { page, api } = await register(browser, 'avisoabre');
  const task = await api('POST', '/tasks', { title: 'Renovar el DNI' });
  await page.goto(`/tasks?task=${task.id}`);
  await expect(page.locator('.drawer .title')).toHaveValue('Renovar el DNI');
  await expect(page).toHaveURL(/\/tasks$/);
});
