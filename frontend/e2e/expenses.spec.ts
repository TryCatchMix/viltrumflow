import { expect, test } from '@playwright/test';
import { register, toast, waitForServiceWorker } from './helpers';

const day = (n: number) => { const d = new Date(); d.setDate(d.getDate() + n); return d.toLocaleDateString('sv'); };
const row = (page: any, text: string) => page.locator('button.line', { hasText: text });

test('gastos: apuntar en segundos, recordar la categoría, corregir y presupuesto', async ({ browser }) => {
  const { page, api } = await register(browser, 'gasto');
  await page.goto('/expenses?new=1');
  await expect(page.getByLabel('Importe')).toBeFocused();
  await expect(page).toHaveURL(/\/expenses$/);
  const tile = (name: string) => page.locator('.tile', { hasText: name }).locator('strong');
  const add = page.getByRole('button', { name: 'Apuntar', exact: true });
  await expect(add).toBeDisabled();

  await page.getByLabel('Importe').fill('12,50');
  await page.getByLabel('Concepto').fill('Café con Bea');
  await page.getByRole('radio', { name: 'Comer fuera' }).click();
  await page.keyboard.press('Tab');
  await add.click();
  await expect(toast(page)).toContainText('Apuntado: 12,50 € · Café con Bea');
  await expect(tile('Gastado')).toHaveText('12,50 €');
  await expect(row(page, 'Café con Bea')).toContainText('Comer fuera');

  // El mismo concepto trae su categoría; se guarda con Intro
  await page.getByLabel('Concepto').fill('cafe con bea');
  await expect(page.getByRole('radio', { name: 'Comer fuera' })).toHaveAttribute('aria-checked', 'true');
  await page.getByLabel('Importe').fill('doce');
  await expect(add).toBeDisabled();
  await page.getByLabel('Importe').fill('1.200');
  await page.keyboard.press('Enter');
  await expect(tile('Gastado')).toHaveText('1.212,50 €');
  await expect(page.locator('app-bar-list .bar')).toHaveCount(1);

  await row(page, 'cafe con bea').click();
  const edit = page.getByRole('dialog', { name: 'Editar gasto' });
  await expect(edit.getByLabel('Importe')).toHaveValue('1200');
  await edit.getByLabel('Importe').fill('2');
  await edit.getByLabel('Categoría').selectOption({ label: '🎉 Ocio' });
  await edit.getByRole('button', { name: 'Guardar' }).click();
  await expect(tile('Gastado')).toHaveText('14,50 €');
  await expect(page.locator('app-bar-list .bar')).toHaveCount(2);

  // Detalle del gráfico: los importes de cada serie y el total cuadran
  await page.locator('app-stacked-columns .col').last().hover();
  await expect(page.locator('app-stacked-columns .tip')).toContainText('Día a día14,50 €');
  await expect(page.locator('app-stacked-columns .tip')).toContainText('Total14,50 €');

  // Presupuesto y moneda
  await page.getByRole('button', { name: 'Ajustar' }).click();
  const settings = page.getByRole('dialog', { name: 'Ajustes de gastos' });
  await settings.getByLabel('Presupuesto mensual').fill('10');
  await settings.getByLabel('Presupuesto mensual').press('Tab');
  await settings.getByLabel('Nombre de la categoría nueva').fill('Mascota');
  await settings.getByRole('button', { name: 'Añadir' }).click();
  await expect(settings.getByLabel('Nombre de Mascota')).toBeVisible();
  await settings.getByRole('button', { name: 'Listo' }).click();
  await expect(page.locator('.budget')).toContainText('Te has pasado 4,50 €');
  await expect(page.getByRole('radio', { name: 'Mascota' })).toBeVisible();

  await row(page, 'cafe con bea').click();
  await edit.getByRole('button', { name: 'Eliminar' }).click();
  await expect(tile('Gastado')).toHaveText('12,50 €');
  expect((await api<any>('GET', '/expenses')).expenses).toHaveLength(1);
});

test('gastos fijos: se apuntan solos, se pausan y conservan lo cobrado al borrarlos', async ({ browser }) => {
  const { page } = await register(browser, 'fijo');
  await page.goto('/expenses');
  await page.getByRole('tab', { name: 'Gastos fijos' }).click();
  await expect(page.getByText('Ningún gasto fijo todavía')).toBeVisible();
  const create = async (name: string, amount: string, next: string, period = 'monthly') => {
    await page.getByRole('button', { name: 'Añadir gasto fijo' }).click();
    const f = page.getByRole('dialog', { name: 'Nuevo gasto fijo' });
    await f.getByLabel('Nombre').fill(name);
    await f.getByLabel('Importe').fill(amount);
    await f.getByLabel('Se cobra').selectOption(period);
    await f.getByLabel('Día del cobro').fill(next);
    await f.getByRole('button', { name: 'Guardar' }).click();
    await expect(f).toBeHidden();
  };
  await create('Alquiler', '800', day(0));
  await create('Seguro', '360', day(40), 'yearly');
  await expect(page.locator('.sum')).toContainText('830,00 € al mes de media');
  await expect(page.locator('.sum')).toContainText('9.960,00 € al año');
  await page.getByRole('button', { name: 'Pausar Seguro' }).click();
  await expect(page.locator('.item', { hasText: 'Seguro' })).toContainText('En pausa');
  await expect(page.locator('.sum')).toContainText('800,00 € al mes');

  await page.getByRole('tab', { name: 'Mes a mes' }).click();
  await expect(row(page, 'Alquiler')).toContainText('Fijo');
  await expect(page.locator('.tile', { hasText: 'Fijos' }).locator('strong')).toHaveText('800,00 €');

  await page.goto('/expenses?tab=fixed');
  await page.getByRole('button', { name: 'Editar Alquiler' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Eliminar' }).click();
  await expect(page.locator('.item')).toHaveCount(1);
  await page.getByRole('tab', { name: 'Mes a mes' }).click();
  await expect(row(page, 'Alquiler')).toBeVisible();
});

test('gastos: desde el buscador rápido', async ({ browser }) => {
  const { page, api } = await register(browser, 'paleta');
  await page.keyboard.press('Control+k');
  await page.getByLabel('Buscar', { exact: true }).fill('4,20 pan');
  await page.getByRole('option', { name: 'Apuntar gasto: 4,20 € · pan' }).click();
  await expect(toast(page)).toContainText('Gasto apuntado: 4,20 € · pan');
  expect((await api<any>('GET', '/expenses')).expenses).toMatchObject([{ amount_cents: 420, note: 'pan', day: day(0) }]);
  // Un número al final de una búsqueda no la convierte en gasto
  await page.keyboard.press('Control+k');
  await page.getByLabel('Buscar', { exact: true }).fill('capítulo 3');
  await expect(page.getByRole('option').first()).toContainText('Crear nota «capítulo 3»');
});

test('gastos sin conexión: se ven al momento, se pueden corregir y se envían una sola vez', async ({ browser }) => {
  test.setTimeout(90_000);
  const { page, context, api } = await register(browser, 'sinred');
  await api('POST', '/expenses', { amount_cents: 1000, note: 'Antes', day: day(0) });
  await waitForServiceWorker(page);
  await page.goto('/expenses');
  await expect(row(page, 'Antes')).toBeVisible();
  await context.setOffline(true);
  for (const [amount, note] of [['3', 'Pan'], ['5,5', 'Taxi']]) {
    await page.getByLabel('Importe').fill(amount);
    await page.getByLabel('Concepto').fill(note);
    await page.keyboard.press('Enter');
    await expect(row(page, note)).toContainText('Sin enviar');
  }
  await expect(page.locator('.tile.main strong')).toHaveText('18,50 €');
  await row(page, 'Taxi').click();
  await page.getByRole('dialog').getByLabel('Importe').fill('6');
  await page.getByRole('dialog').getByRole('button', { name: 'Guardar' }).click();
  await expect(page.locator('.tile.main strong')).toHaveText('19,00 €');
  // Sigue ahí al volver a abrir la app sin red
  await page.reload();
  await expect(page.locator('.tile.main strong')).toHaveText('19,00 €');

  await context.setOffline(false);
  await expect(toast(page).filter({ hasText: 'Sincronizados 2 cambios' })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText('Sin enviar')).toHaveCount(0);
  await expect(page.locator('.tile.main strong')).toHaveText('19,00 €');
  expect((await api<any>('GET', '/expenses')).expenses.map((e: any) => [e.note, e.amount_cents]).sort()).toEqual([['Antes', 1000], ['Pan', 300], ['Taxi', 600]]);
});
