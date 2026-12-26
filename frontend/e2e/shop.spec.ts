import { Page, expect, test } from '@playwright/test';
import { register, toast } from './helpers';

const skin = (page: Page) => page.evaluate(() => document.documentElement.getAttribute('data-skin'));

/** 20 tareas épicas y urgentes terminadas dan de sobra para las compras de la prueba. */
async function earn(page: Page, api: any) {
  for (let i = 0; i < 20; i++) {
    const t = await api('POST', '/tasks', { title: `T${i}`, difficulty: 4, priority: 'urgent' });
    await api('PUT', `/tasks/${t.id}`, { status: 'completed' });
  }
  return (await api('GET', '/game/wallet')).coins as number;
}

test('tienda: probar sin gastar, comprar, ponerse y quitarse adornos', async ({ browser }) => {
  const { page, api, context } = await register(browser, 'tienda');
  await page.goto('/shop');
  await expect(page.getByRole('button', { name: 'Comprar Luna' })).toBeDisabled();  // aún no hay monedas
  const coins = await earn(page, api);
  expect(coins).toBeGreaterThanOrEqual(160);
  await page.reload();
  const purse = page.locator('.purse strong');
  await expect(purse).toHaveText(String(coins));

  // Probar cambia los colores de verdad, pero no se guarda
  const accent = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim());
  const before = await accent();
  await page.getByRole('button', { name: 'Probar Océano' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Probando «Océano»' })).toBeVisible();
  expect(await skin(page)).toBe('skin-oceano');
  expect(await accent()).not.toBe(before);
  await page.getByRole('link', { name: 'Tareas', exact: true }).click();
  await expect(page).toHaveURL(/tasks/);
  expect(await skin(page)).toBeNull();

  // Comprar
  await page.getByRole('link', { name: 'Tienda', exact: true }).click();
  await page.getByRole('button', { name: 'Comprar Océano' }).click();
  await expect(toast(page).filter({ hasText: 'Océano es tuyo' })).toBeVisible();
  await expect(purse).toHaveText(String(coins - 80));
  await page.getByRole('button', { name: 'Comprar Luna' }).click();
  await expect(purse).toHaveText(String(coins - 120));
  await expect(page.locator('.user app-avatar svg')).toBeVisible();

  // Sigue al recargar, desde el primer pintado, y en otra pantalla
  await page.goto('/dashboard');
  expect(await skin(page)).toBe('skin-oceano');
  await expect(page.locator('.user app-avatar svg')).toBeVisible();

  // Quitárselo y volver a ponérselo no cuesta nada
  await page.goto('/shop');
  const themes = page.getByRole('region', { name: 'Temas de color' });
  await themes.getByRole('button', { name: 'Poner', exact: true }).click();
  await expect.poll(() => skin(page)).toBeNull();
  await themes.getByRole('button', { name: 'Poner Océano' }).click();
  await expect.poll(() => skin(page)).toBe('skin-oceano');
  await expect(purse).toHaveText(String(coins - 120));
  await page.goto('/missions');
  await expect(page.locator('.ev', { hasText: 'Océano' })).toContainText('-80');

  // Al salir, el siguiente que use el dispositivo ve los colores de siempre
  await page.getByTitle('Cerrar sesión').click();
  await expect(page).toHaveURL(/login/);
  expect(await skin(page)).toBeNull();
  await context.close();
});
