/**
 * API /api/admin/push/* — réservée aux administrateurs ayant la permission « settings.manage »
 * (la même que la page Paramètres avancés). Montage : app.use('/api/admin', createAdminPushRouter()).
 */
import { asyncRouter, HttpError } from '../http';
import { requirePerm, type AuthedRequest } from '../middleware/adminAuth';
import {
  getVapid,
  listDevices,
  listLog,
  loadPushSettings,
  notifyAdmins,
  pushCatalog,
  removeSubscriptionByEndpoint,
  removeSubscriptionById,
  saveSubscription,
  savePushSettings,
} from '../push';

export function createAdminPushRouter() {
  const router = asyncRouter();
  const guard = requirePerm('settings.manage');

  router.get('/push/public-key', guard, async (_req, res) => {
    const v = await getVapid();
    res.json({ publicKey: v.publicKey });
  });

  router.get('/push/settings', guard, async (_req, res) => {
    const [settings, v] = await Promise.all([loadPushSettings(), getVapid()]);
    res.json({ settings, catalog: pushCatalog(), vapidSource: v.source, subjectIsDefault: v.subjectIsDefault });
  });

  router.put('/push/settings', guard, async (req, res) => {
    const settings = await savePushSettings(req.body);
    res.locals.audit = { action: 'settings.push' };
    res.json({ settings });
  });

  router.post('/push/subscribe', guard, async (req: AuthedRequest, res) => {
    try {
      await saveSubscription(req.body, String(req.headers['user-agent'] || ''), req.admin?.email ?? '');
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
    res.json({ ok: true });
  });

  router.post('/push/unsubscribe', guard, async (req, res) => {
    const endpoint = typeof req.body?.endpoint === 'string' ? req.body.endpoint : '';
    if (endpoint) await removeSubscriptionByEndpoint(endpoint);
    res.json({ ok: true });
  });

  router.get('/push/devices', guard, async (_req, res) => {
    res.json({ devices: await listDevices() });
  });

  router.delete('/push/devices/:id', guard, async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) throw new HttpError(400, 'Identifiant invalide');
    await removeSubscriptionById(id);
    res.locals.audit = { action: 'push.device_remove', target: String(id) };
    res.json({ ok: true });
  });

  router.post('/push/test', guard, async (_req, res) => {
    const result = await notifyAdmins(
      { event: 'test', title: 'Notification de test', body: 'Les notifications fonctionnent sur cet appareil.' },
      { force: true },
    );
    res.json({ result });
  });

  router.get('/push/log', guard, async (_req, res) => {
    res.json({ log: await listLog(50) });
  });

  return router;
}
