import { expect, test } from '@playwright/test';
import { register } from './helpers';

test('menú: secciones plegables que se recuerdan y no esconden la pantalla actual', async ({ browser }) => {
  const { page } = await register(browser);
  const nav = page.getByRole('navigation', { name: 'Navegación principal' });
  const organize = nav.getByRole('button', { name: 'Organizar' });
  await expect(organize).toHaveAttribute('aria-expanded', 'true');

  await organize.click();
  await expect(nav.getByRole('link', { name: 'Tablero' })).toHaveCount(0);
  await expect(nav.getByRole('link', { name: 'Hoy' })).toBeVisible();

  // sigue plegada al recargar; dentro de una de sus pantallas, esa sí se ve
  await page.goto('/kanban');
  await expect(organize).toHaveAttribute('aria-expanded', 'false');
  await expect(nav.getByRole('link', { name: 'Tablero' })).toHaveClass(/active/);
  await expect(nav.getByRole('link', { name: 'Tareas' })).toHaveCount(0);

  await organize.press('Enter');
  await nav.getByRole('link', { name: 'Tareas' }).click();
  await expect(page).toHaveURL(/tasks/);
});

test('buscador rápido: llega a todas las pantallas, sin tildes y por su contenido', async ({ browser }) => {
  const { page } = await register(browser);
  for (const [query, option, url] of [
    ['listas', 'Ir a Listas', /lists/], ['plan del', 'Ir a Plan del día', /plan/], ['animo', 'Ir a Diario', /journal/],
    ['metas a largo', 'Ir a Objetivos', /goals/], ['revision', 'Ir a Revisión semanal', /review/],
  ] as const) {
    await page.keyboard.press('Control+k');
    await page.getByLabel('Buscar', { exact: true }).fill(query);
    await page.getByRole('option', { name: option }).click();
    await expect(page).toHaveURL(url);
  }
});

test('menú en el móvil: se desplaza entero y se cierra al elegir', async ({ browser }) => {
  const { page } = await register(browser);
  await page.setViewportSize({ width: 390, height: 640 });
  await page.getByRole('button', { name: 'Abrir menú' }).click();
  const nav = page.getByRole('navigation', { name: 'Navegación principal' });
  await nav.getByRole('link', { name: 'Papelera' }).click();
  await expect(page).toHaveURL(/trash/);
  await expect(page.locator('.shell')).not.toHaveClass(/nav-open/);
  await expect(nav.getByRole('button', { name: 'Nueva tarea' })).toBeAttached();
});
