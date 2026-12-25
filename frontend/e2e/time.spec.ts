import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { register, toast } from './helpers';

const at = (n: number) => { const d = new Date(); d.setDate(d.getDate() + n); return d.toLocaleDateString('sv'); };

test('informe de tiempo: apuntar a mano, filtrar, editar y descargar', async ({ browser }) => {
  const { page, api } = await register(browser, 'horas');
  const p = await api('POST', '/projects', { name: 'Web' });
  const t = await api('POST', '/tasks', { title: 'Maquetar', project_id: p.id, tags: ['web'] });
  await page.getByRole('link', { name: 'Informe de tiempo' }).click();
  await expect(page.getByText('No hay tiempo registrado en este periodo')).toBeVisible();
  await page.getByRole('button', { name: '90 días' }).click();  // incluye hoy y ayer sea cual sea el día de la semana

  // Algo suelto
  const dialog = page.getByRole('dialog', { name: 'Apuntar tiempo' });
  await page.getByRole('button', { name: 'Apuntar tiempo' }).click();
  await dialog.getByLabel('Cuánto').fill('una eternidad');
  await expect(dialog.locator('#read')).toContainText('Escríbelo como 1:30');
  await dialog.getByLabel('Cuánto').fill('1 h 30');
  await expect(dialog.locator('#read')).toHaveText('Son 1 h 30 min');
  await expect(dialog.getByRole('button', { name: 'Guardar' })).toBeDisabled();  // falta decir qué
  await dialog.getByLabel('Qué hiciste').fill('Reunión con el cliente');
  await dialog.getByLabel('Etiquetas').fill('reuniones, web');
  await dialog.getByRole('button', { name: 'Guardar' }).click();
  await expect(toast(page)).toContainText('Tiempo apuntado');
  await expect(page.locator('.kpis')).toContainText('1 h 30 min');

  // En una tarea, ayer: se suma también a su total
  await page.getByRole('button', { name: 'Apuntar tiempo' }).click();
  await dialog.getByLabel('Cuánto').fill('2 h');
  await dialog.getByLabel('Día').fill(at(-1));
  await dialog.locator('select[name=task]').selectOption({ label: 'Maquetar' });
  await dialog.getByRole('button', { name: 'Guardar' }).click();
  await expect(page.locator('.kpis')).toContainText('3 h 30 min');
  expect((await api('GET', `/tasks/${t.id}`)).time_spent_seconds).toBe(7200);
  await expect(page.locator('.list h3')).toHaveText([/^Hoy/, /^Ayer/]);
  const card = (title: string) => page.locator('.three .box', { hasText: title });
  await expect(card('Por etiqueta')).toContainText('#web');
  await expect(card('Por etiqueta')).toContainText('cuenta en cada una');
  await expect(card('Por proyecto')).toContainText('Sin proyecto');

  // Filtros
  await page.getByLabel('Proyecto', { exact: true }).selectOption({ label: 'Web' });
  await expect(page.locator('.kpis')).toContainText('2 h');
  await expect(page.locator('.list li')).toHaveCount(1);
  await page.getByLabel('Proyecto', { exact: true }).selectOption({ label: 'Todos los proyectos' });
  await page.getByLabel('Etiqueta', { exact: true }).selectOption('reuniones');
  await expect(page.locator('.list li')).toHaveText([/Reunión con el cliente/]);
  await page.getByLabel('Etiqueta', { exact: true }).selectOption('');
  await expect(page.locator('.list li')).toHaveCount(2);

  // CSV
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'CSV' }).click()]);
  expect(file.suggestedFilename()).toBe(`tiempo-${at(-89)}-${at(0)}.csv`);
  const csv = readFileSync(await file.path(), 'utf8');
  expect(csv).toContain(`${at(-1)};Maquetar;Web;web;A mano;2:00;2,00`);
  expect(csv).toContain(`${at(0)};Reunión con el cliente;;reuniones, web;A mano;1:30;1,50`);

  // Editar y borrar corrigen el total de la tarea
  await page.getByRole('button', { name: 'Editar Maquetar' }).click();
  const edit = page.getByRole('dialog', { name: 'Editar tiempo' });
  await expect(edit.getByLabel('Cuánto')).toHaveValue('2:00');
  await edit.getByLabel('Cuánto').fill('45');
  await edit.getByRole('button', { name: 'Guardar' }).click();
  await expect(page.locator('.kpis')).toContainText('2 h 15 min');
  expect((await api('GET', `/tasks/${t.id}`)).time_spent_seconds).toBe(2700);
  await page.getByRole('button', { name: 'Editar Maquetar' }).click();
  await edit.getByRole('button', { name: 'Eliminar' }).click();
  await expect(page.locator('.list li')).toHaveCount(1);
  expect((await api('GET', `/tasks/${t.id}`)).time_spent_seconds).toBe(0);
});

test('informe de tiempo: el cronómetro y la corrección de la tarea aparecen, y una columna filtra su día', async ({ browser }) => {
  const { page, api } = await register(browser, 'reloj');
  const t = await api('POST', '/tasks', { title: 'Escribir' });
  await api('POST', '/time/entries', { day: at(-1), seconds: 3600, title: 'Ayer' });
  await api('POST', `/tasks/${t.id}/timer/start`);
  await page.waitForTimeout(1200);
  await api('POST', `/tasks/${t.id}/timer/stop`);
  await api('PUT', `/tasks/${t.id}`, { time_spent_seconds: 1800 });
  await page.goto('/time');
  await page.getByLabel('Desde').fill(at(-6));
  await page.getByLabel('Hasta').fill(at(0));
  await expect(page.locator('.list li')).toHaveCount(3);
  await expect(page.locator('.list')).toContainText('Cronómetro');
  await expect(page.locator('.kpis')).toContainText('1 h 30 min');
  const cols = page.locator('app-stacked-columns .col');
  await expect(cols).toHaveCount(7);
  await cols.nth(5).click();
  await expect(page.locator('.list li')).toHaveText([/Ayer/]);
  await cols.nth(5).click();
  await expect(page.locator('.list li')).toHaveCount(3);
});
