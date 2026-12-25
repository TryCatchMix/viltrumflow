import { defineConfig } from '@playwright/test';

/**
 * Pruebas de extremo a extremo contra la build de producción (la única con modo sin conexión).
 * `npm run e2e` compila y lanza las pruebas; Playwright arranca el backend (SQLite temporal) y un
 * servidor que hace lo mismo que nginx en producción: sirve la SPA y redirige /api al backend.
 */
const PYTHON = process.env.E2E_PYTHON || '../backend/.venv/bin/python';
/**
 * Carril: puertos, base de datos y resultados propios. Permite repartir las pruebas entre varios procesos a la vez:
 * `E2E_SLOT=0 npx playwright test --shard=1/3 & E2E_SLOT=1 npx playwright test --shard=2/3 & …`
 */
const SLOT = Number(process.env.E2E_SLOT || 0);
const API = 8010 + SLOT, WEB = 4300 + SLOT;
const FILES = SLOT ? `-${SLOT}` : '';

export default defineConfig({
  testDir: './e2e',
  outputDir: `test-results${FILES}`,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['list']] : 'list',
  use: {
    baseURL: `http://localhost:${WEB}`,
    locale: 'es-ES',
    timezoneId: 'Europe/Madrid',
    trace: process.env.CI ? 'retain-on-failure' : 'off',
    screenshot: 'only-on-failure',
  },
  webServer: [
    {
      // Base SQLite en fichero, recreada en cada ejecución (la de memoria comparte una sola conexión
      // entre peticiones simultáneas y da errores intermitentes)
      command: `rm -rf e2e-test${FILES}.db e2e-uploads${FILES} && ${PYTHON} -m uvicorn app.main:app --port ${API}`,
      cwd: '../backend',
      url: `http://localhost:${API}/health`,
      reuseExistingServer: false,
      env: {
        DATABASE_URL: `sqlite:///./e2e-test${FILES}.db`,
        UPLOAD_DIR: `./e2e-uploads${FILES}`,
        SECRET_KEY: 'e2e-secret-key-e2e-secret-key-0123456789',
        ENVIRONMENT: 'test',
        SCHEDULER_ENABLED: 'false',
        LOGIN_MAX_ATTEMPTS: '1000',
        FRONTEND_URL: `http://localhost:${WEB}`,
      },
    },
    {
      command: 'node e2e/serve.mjs',
      url: `http://localhost:${WEB}/health`,
      reuseExistingServer: false,
      env: { API_PORT: String(API), PORT: String(WEB) },
    },
  ],
});
