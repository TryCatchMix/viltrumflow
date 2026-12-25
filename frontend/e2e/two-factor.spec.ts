import { createHmac } from 'node:crypto';
import { Page, expect, test } from '@playwright/test';
import { PASSWORD, register, toast } from './helpers';

/** Código de la app (RFC 6238) para el intervalo actual más `offset`. */
function totp(secret: string, offset = 0) {
  const bits = [...secret].map(c => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0')).join('');
  const step = Buffer.alloc(8);
  step.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000) + offset));
  const h = createHmac('sha1', Buffer.from(bits.match(/.{8}/g)!.map(b => parseInt(b, 2)))).update(step).digest(), at = h[19] & 15;
  return String((h.readUInt32BE(at) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}
async function password(page: Page, username: string) {
  await page.goto('/login');
  await page.locator('input[name=username]').fill(username);
  await page.locator('input[name=password]').fill(PASSWORD);
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
}

test('verificación en dos pasos: activar, entrar con código, con uno de recuperación y desactivar', async ({ browser }) => {
  const { page, username } = await register(browser, 'dospasos');
  await page.goto('/settings');
  const box = page.locator('app-two-factor');
  await box.getByRole('button', { name: 'Activar' }).click();
  await box.getByLabel('Tu contraseña').fill('no es esta');
  await box.getByRole('button', { name: 'Continuar' }).click();
  await expect(toast(page)).toContainText('La contraseña no es correcta');
  await box.getByLabel('Tu contraseña').fill(PASSWORD);
  await box.getByRole('button', { name: 'Continuar' }).click();
  // El QR se ve de verdad, no solo está en la página
  await expect.poll(() => box.getByAltText('Código QR').evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth > 0)).toBe(true);
  await box.getByText('no puedes escanearlo').click();
  const secret = (await box.locator('code').innerText()).replace(/\s/g, '');
  await expect(box.getByRole('link', { name: 'Abrir en la app de códigos' })).toHaveAttribute('href', new RegExp(`^otpauth://totp/.*secret=${secret}`));
  // El del intervalo anterior aún vale: así quedan libres el actual y el siguiente para el resto de la prueba
  await box.getByLabel('Código de la app').fill(totp(secret, -1));
  await box.getByRole('button', { name: 'Activar' }).click();
  await expect(box.locator('.codes li')).toHaveCount(10);
  const recovery = await box.locator('.codes li').allInnerTexts();
  const [file] = await Promise.all([page.waitForEvent('download'), box.getByRole('button', { name: 'Descargar' }).click()]);
  expect(file.suggestedFilename()).toBe('viltrumflow-codigos.txt');
  await box.getByRole('button', { name: 'Ya los he guardado' }).click();
  await expect(box).toContainText('Te quedan 10 códigos');
  await page.getByRole('button', { name: 'Cerrar sesión' }).last().click();

  // Con la contraseña no basta; las seis cifras se envían solas
  await password(page, username);
  await expect(page.getByRole('heading', { name: 'Verificación en dos pasos' })).toBeVisible();
  const code = page.locator('input[name=code]');
  await expect(code).toBeFocused();
  expect(await page.evaluate(() => localStorage.getItem('vf-access'))).toBeNull();
  await code.fill(totp(secret, 40));
  await expect(page.getByRole('alert')).toContainText('El código no es correcto');
  await expect(code).toHaveValue('');
  await code.pressSequentially(totp(secret));
  await expect(page).toHaveURL(/dashboard/);

  // Sin el móvil: código de recuperación
  await page.evaluate(() => localStorage.clear());
  await password(page, username);
  await page.getByRole('button', { name: /usar un código de recuperación/ }).click();
  await page.getByLabel('Código de recuperación').fill(recovery[0]);
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await expect(page).toHaveURL(/dashboard/);
  await page.goto('/settings');
  await expect(box).toContainText('Te quedan 9 códigos');
  await box.getByRole('button', { name: 'Desactivar' }).click();
  await box.locator('input[name=ask]').fill(recovery[1]);
  await box.getByRole('button', { name: 'Desactivar' }).click();
  await expect(toast(page)).toContainText('desactivada');
  await page.evaluate(() => localStorage.clear());
  await password(page, username);
  await expect(page).toHaveURL(/dashboard/);
});

test('verificación en dos pasos: si el primer paso caduca, vuelve a pedir la contraseña', async ({ browser }) => {
  const context = await browser.newContext({ serviceWorkers: 'block' }), page = await context.newPage();
  await page.route('**/auth/login', r => r.fulfill({ json: { mfa_token: 'caducado' } }));
  await password(page, 'quien-sea');
  await page.locator('input[name=code]').fill('123456');
  await expect(page.getByRole('alert')).toContainText('Ha pasado demasiado tiempo');
  await expect(page.locator('input[name=password]')).toHaveValue('');
});
