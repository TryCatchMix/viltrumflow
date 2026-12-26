// Service worker de ViltrumFlow: el de Angular (caché, sin conexión y avisos push) más los botones de las notificaciones,
// que Angular no puede atender porque solo sabe hacer peticiones GET.
const NOTICE_ACTIONS = ['done', 'step', 'snooze', 'undo'];

self.addEventListener('notificationclick', event => {
  if (!NOTICE_ACTIONS.includes(event.action)) return;  // pulsar el aviso en sí lo atiende Angular (abre la app)
  // Angular también cerraría el aviso, y a destiempo podría llevarse por delante la respuesta, que usa la misma etiqueta
  event.stopImmediatePropagation();
  event.waitUntil(answerNotice(event.notification, event.action));
});

async function closed(n) {
  n.close();
  for (let i = 0; i < 40 && (await self.registration.getNotifications({ tag: n.tag })).length; i++) await new Promise(r => setTimeout(r, 25));
}

async function answerNotice(n, action) {
  const { title, body, icon, badge, tag, data, actions } = n;
  await closed(n);
  const show = (text, extra) => self.registration.showNotification(title, { body: text, icon, badge, tag, silent: true, ...extra });
  let res;
  try {
    res = await fetch('/api/v1/push/action', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: data.token, action }),
    });
  } catch { /* sin red */ }
  if (!res || res.status >= 500) {
    // No se ha guardado: el aviso vuelve con sus botones para poder repetirlo
    const old = data.body ?? body;
    return show(`${old}\nNo hay conexión: no se ha guardado. Vuelve a pulsar cuando tengas red.`, { data: { ...data, body: old }, actions });
  }
  const r = await res.json().catch(() => ({}));
  const open = { onActionClick: data.onActionClick };
  await (res.ok
    ? show(r.body, { data: { ...open, token: r.undo }, actions: r.undo ? [{ action: 'undo', title: 'Deshacer' }] : [] })
    : show(typeof r.detail === 'string' ? r.detail : 'No se ha podido guardar.', { data: open }));
  // Si la app está abierta en alguna pestaña, que refresque lo que muestra
  for (const c of await self.clients.matchAll({ type: 'window' })) c.postMessage({ type: 'vf-notice-answered' });
}

importScripts('./ngsw-worker.js');
