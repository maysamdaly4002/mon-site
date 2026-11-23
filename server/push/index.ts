/**
 * Notifications push pour les administrateurs (Web Push / VAPID).
 * - Réglages (de base + avancés) stockés en base (table push_settings, 1 ligne).
 * - Appareils abonnés dans push_subscriptions.
 * - Les tables sont créées automatiquement au premier usage (pas de migration drizzle à écrire).
 *
 * Usage ailleurs dans le serveur (ne lève jamais d'exception) :
 *   void notifyAdmins({ event: 'form.submitted', title: 'Nouveau message', body: 'De : Ali', url: '/administrator' });
 */
import * as webpush from 'web-push';
import { createHash } from 'node:crypto';
import { sql, type SQL } from 'drizzle-orm';
import { db } from '../db/client';

/* ───────────── Catalogue des événements ───────────── */

export type PushUrgency = 'very-low' | 'low' | 'normal' | 'high';

export const PUSH_EVENTS = {
  'security.login_failed': { label: 'Échec de connexion administrateur', urgency: 'high', defaultOn: true },
  'security.login_new': { label: 'Connexion depuis une nouvelle adresse IP', urgency: 'normal', defaultOn: true },
  'form.submitted': { label: 'Nouveau message de formulaire', urgency: 'normal', defaultOn: true },
  'account.changed': { label: 'Compte administrateur créé ou supprimé', urgency: 'normal', defaultOn: true },
  'system.error': { label: 'Erreur serveur', urgency: 'high', defaultOn: true },
  'module.changed': { label: 'Module installé ou modifié', urgency: 'low', defaultOn: false },
  'site.maintenance': { label: 'Mode maintenance modifié', urgency: 'normal', defaultOn: true },
  test: { label: 'Test', urgency: 'normal', defaultOn: true },
} as const satisfies Record<string, { label: string; urgency: PushUrgency; defaultOn: boolean }>;

export type PushEventKey = keyof typeof PUSH_EVENTS;

export function pushCatalog() {
  return (Object.entries(PUSH_EVENTS) as [PushEventKey, (typeof PUSH_EVENTS)[PushEventKey]][])
    .filter(([key]) => key !== 'test')
    .map(([key, v]) => ({ key, label: v.label, urgency: v.urgency }));
}

/* ───────────── Réglages ───────────── */

export interface PushSettings {
  enabled: boolean;
  events: Record<string, boolean>;
  /** false = texte générique (rien de sensible sur l'écran de verrouillage) */
  showDetails: boolean;
  advanced: {
    urgency: 'auto' | PushUrgency;
    ttlSeconds: number;
    requireInteraction: boolean;
    silent: boolean;
    vibrate: 'none' | 'short' | 'long';
    groupByEvent: boolean;
    renotify: boolean;
    /** 0 = illimité */
    maxPerHour: number;
    quietHours: {
      enabled: boolean;
      start: string;
      end: string;
      timeZone: string;
      mode: 'silent' | 'skip';
      allowCritical: boolean;
    };
    clickPath: string;
    iconUrl: string;
    badgeUrl: string;
    titlePrefix: string;
  };
}

export function defaultPushSettings(): PushSettings {
  const events: Record<string, boolean> = {};
  for (const { key } of pushCatalog()) events[key] = PUSH_EVENTS[key].defaultOn;
  return {
    enabled: true,
    events,
    showDetails: true,
    advanced: {
      urgency: 'auto',
      ttlSeconds: 86_400,
      requireInteraction: false,
      silent: false,
      vibrate: 'short',
      groupByEvent: true,
      renotify: true,
      maxPerHour: 30,
      quietHours: { enabled: false, start: '22:00', end: '07:00', timeZone: 'Africa/Tunis', mode: 'silent', allowCritical: true },
      clickPath: '/administrator',
      iconUrl: '/icons/icon-192.png',
      badgeUrl: '/icons/icon-192.png',
      titlePrefix: '',
    },
  };
}

const bool = (v: unknown, d: boolean) => (typeof v === 'boolean' ? v : d);
const pick = <T extends string>(v: unknown, allowed: readonly T[], d: T): T => (allowed.includes(v as T) ? (v as T) : d);
const int = (v: unknown, min: number, max: number, d: number) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : d;
};
const hhmm = (v: unknown, d: string) => (typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : d);
const localPath = (v: unknown, d: string) =>
  typeof v === 'string' && v.startsWith('/') && !v.startsWith('//') && !v.includes('\\') && v.length <= 200 ? v : d;
const text = (v: unknown, max: number, d = '') => (typeof v === 'string' ? v.trim().slice(0, max) : d);
const timeZone = (v: unknown, d: string) => {
  if (typeof v !== 'string') return d;
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: v });
    return v;
  } catch {
    return d;
  }
};

/** Valide et complète n'importe quelle entrée : un champ invalide retombe sur la valeur par défaut. */
export function normalizeSettings(input: unknown): PushSettings {
  const d = defaultPushSettings();
  const i = (input && typeof input === 'object' ? input : {}) as Record<string, any>;
  const a = (i.advanced && typeof i.advanced === 'object' ? i.advanced : {}) as Record<string, any>;
  const q = (a.quietHours && typeof a.quietHours === 'object' ? a.quietHours : {}) as Record<string, any>;
  const ev = (i.events && typeof i.events === 'object' ? i.events : {}) as Record<string, unknown>;
  const events: Record<string, boolean> = {};
  for (const key of Object.keys(d.events)) events[key] = bool(ev[key], d.events[key]);
  return {
    enabled: bool(i.enabled, d.enabled),
    events,
    showDetails: bool(i.showDetails, d.showDetails),
    advanced: {
      urgency: pick(a.urgency, ['auto', 'very-low', 'low', 'normal', 'high'] as const, d.advanced.urgency),
      ttlSeconds: int(a.ttlSeconds, 60, 2_419_200, d.advanced.ttlSeconds),
      requireInteraction: bool(a.requireInteraction, d.advanced.requireInteraction),
      silent: bool(a.silent, d.advanced.silent),
      vibrate: pick(a.vibrate, ['none', 'short', 'long'] as const, d.advanced.vibrate),
      groupByEvent: bool(a.groupByEvent, d.advanced.groupByEvent),
      renotify: bool(a.renotify, d.advanced.renotify),
      maxPerHour: int(a.maxPerHour, 0, 1000, d.advanced.maxPerHour),
      quietHours: {
        enabled: bool(q.enabled, d.advanced.quietHours.enabled),
        start: hhmm(q.start, d.advanced.quietHours.start),
        end: hhmm(q.end, d.advanced.quietHours.end),
        timeZone: timeZone(q.timeZone, d.advanced.quietHours.timeZone),
        mode: pick(q.mode, ['silent', 'skip'] as const, d.advanced.quietHours.mode),
        allowCritical: bool(q.allowCritical, d.advanced.quietHours.allowCritical),
      },
      clickPath: localPath(a.clickPath, d.advanced.clickPath),
      iconUrl: localPath(a.iconUrl, d.advanced.iconUrl),
      badgeUrl: localPath(a.badgeUrl, d.advanced.badgeUrl),
      titlePrefix: text(a.titlePrefix, 40),
    },
  };
}

/* ───────────── Base de données ───────────── */

async function rows<T = any>(q: SQL): Promise<T[]> {
  const r: any = await db.execute(q);
  return (r?.rows ?? r ?? []) as T[];
}

let tablesReady: Promise<void> | null = null;
export function ensurePushTables(): Promise<void> {
  if (!tablesReady) {
    tablesReady = (async () => {
      await db.execute(sql`CREATE TABLE IF NOT EXISTS push_settings (
        id integer PRIMARY KEY DEFAULT 1,
        data jsonb NOT NULL DEFAULT '{}'::jsonb,
        vapid jsonb,
        updated_at timestamptz NOT NULL DEFAULT now()
      )`);
      await db.execute(sql`CREATE TABLE IF NOT EXISTS push_subscriptions (
        id serial PRIMARY KEY,
        endpoint text NOT NULL UNIQUE,
        p256dh text NOT NULL,
        auth text NOT NULL,
        user_agent text,
        label text,
        admin_email text,
        created_at timestamptz NOT NULL DEFAULT now(),
        last_used_at timestamptz,
        last_error text
      )`);
      await db.execute(sql`CREATE TABLE IF NOT EXISTS push_log (
        id serial PRIMARY KEY,
        created_at timestamptz NOT NULL DEFAULT now(),
        event text NOT NULL,
        title text,
        sent integer NOT NULL DEFAULT 0,
        failed integer NOT NULL DEFAULT 0,
        skipped text
      )`);
    })().catch((e) => {
      tablesReady = null;
      throw e;
    });
  }
  return tablesReady;
}

export async function loadPushSettings(): Promise<PushSettings> {
  await ensurePushTables();
  const [row] = await rows(sql`SELECT data FROM push_settings WHERE id = 1`);
  return normalizeSettings(row?.data);
}

export async function savePushSettings(input: unknown): Promise<PushSettings> {
  await ensurePushTables();
  const s = normalizeSettings(input);
  await db.execute(sql`INSERT INTO push_settings (id, data) VALUES (1, ${JSON.stringify(s)}::jsonb)
    ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()`);
  return s;
}

/* ───────────── Clés VAPID ───────────── */

interface Vapid {
  publicKey: string;
  privateKey: string;
  subject: string;
  source: 'env' | 'database';
  subjectIsDefault: boolean;
}
let vapidPromise: Promise<Vapid> | null = null;

/** Clés dans .env (VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY) sinon générées une fois et gardées en base. */
export function getVapid(): Promise<Vapid> {
  if (!vapidPromise) {
    vapidPromise = (async () => {
      await ensurePushTables();
      const envSubject = (process.env.VAPID_SUBJECT || '').trim();
      const subject = envSubject || 'mailto:admin@example.com';
      let publicKey = (process.env.VAPID_PUBLIC_KEY || '').trim();
      let privateKey = (process.env.VAPID_PRIVATE_KEY || '').trim();
      let source: Vapid['source'] = 'env';
      if (!publicKey || !privateKey) {
        source = 'database';
        let [row] = await rows(sql`SELECT vapid FROM push_settings WHERE id = 1`);
        if (!row?.vapid?.publicKey) {
          const k = webpush.generateVAPIDKeys();
          await db.execute(sql`INSERT INTO push_settings (id, data, vapid) VALUES (1, '{}'::jsonb, ${JSON.stringify(k)}::jsonb)
            ON CONFLICT (id) DO UPDATE SET vapid = COALESCE(push_settings.vapid, EXCLUDED.vapid)`);
          [row] = await rows(sql`SELECT vapid FROM push_settings WHERE id = 1`);
        }
        publicKey = row.vapid.publicKey;
        privateKey = row.vapid.privateKey;
      }
      webpush.setVapidDetails(subject, publicKey, privateKey);
      return { publicKey, privateKey, subject, source, subjectIsDefault: !envSubject };
    })().catch((e) => {
      vapidPromise = null;
      throw e;
    });
  }
  return vapidPromise;
}

/* ───────────── Appareils ───────────── */

// Le serveur envoie une requête vers l'endpoint : on n'accepte que les vrais services push (anti-SSRF).
const ALLOWED_HOSTS = [/^fcm\.googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)push\.apple\.com$/, /(^|\.)notify\.windows\.com$/];

export function endpointAllowed(endpoint: string): boolean {
  let u: URL;
  try {
    u = new URL(endpoint);
  } catch {
    return false;
  }
  if (u.protocol !== 'https:') return false;
  const host = u.hostname.toLowerCase();
  const extra = (process.env.PUSH_ENDPOINT_ALLOW || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  return ALLOWED_HOSTS.some((re) => re.test(host)) || extra.includes(host);
}

export const endpointId = (endpoint: string) => createHash('sha256').update(endpoint).digest('hex').slice(0, 16);

export function describeUserAgent(ua = ''): string {
  const os = /Windows/i.test(ua) ? 'Windows' : /Android/i.test(ua) ? 'Android' : /iPhone|iPad|iPod/i.test(ua) ? 'iOS'
    : /Mac OS X/i.test(ua) ? 'macOS' : /Linux/i.test(ua) ? 'Linux' : 'Appareil';
  const browser = /Edg\//i.test(ua) ? 'Edge' : /OPR\//i.test(ua) ? 'Opera' : /Firefox\//i.test(ua) ? 'Firefox'
    : /Chrome\//i.test(ua) ? 'Chrome' : /Safari\//i.test(ua) ? 'Safari' : 'Navigateur';
  return `${browser} · ${os}`;
}

export async function saveSubscription(sub: any, userAgent: string, adminEmail = ''): Promise<void> {
  const endpoint = typeof sub?.endpoint === 'string' ? sub.endpoint : '';
  const p256dh = typeof sub?.keys?.p256dh === 'string' ? sub.keys.p256dh : '';
  const auth = typeof sub?.keys?.auth === 'string' ? sub.keys.auth : '';
  if (!endpoint || endpoint.length > 2048 || !p256dh || p256dh.length > 256 || !auth || auth.length > 256) throw new Error('Abonnement invalide');
  if (!endpointAllowed(endpoint)) throw new Error('Service push non autorisé');
  await ensurePushTables();
  const ua = userAgent.slice(0, 300);
  const email = adminEmail.slice(0, 200) || null;
  await db.execute(sql`INSERT INTO push_subscriptions (endpoint, p256dh, auth, user_agent, label, admin_email)
    VALUES (${endpoint}, ${p256dh}, ${auth}, ${ua}, ${describeUserAgent(ua)}, ${email})
    ON CONFLICT (endpoint) DO UPDATE SET p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth,
      user_agent = EXCLUDED.user_agent, label = EXCLUDED.label, admin_email = EXCLUDED.admin_email, last_error = NULL`);
}

export async function removeSubscriptionByEndpoint(endpoint: string): Promise<void> {
  await ensurePushTables();
  await db.execute(sql`DELETE FROM push_subscriptions WHERE endpoint = ${endpoint}`);
}

export async function removeSubscriptionById(id: number): Promise<void> {
  await ensurePushTables();
  await db.execute(sql`DELETE FROM push_subscriptions WHERE id = ${id}`);
}

export async function listDevices() {
  await ensurePushTables();
  const list = await rows(sql`SELECT id, endpoint, label, admin_email, created_at, last_used_at, last_error FROM push_subscriptions ORDER BY created_at DESC`);
  return list.map((r) => ({
    id: Number(r.id),
    label: r.label || 'Appareil',
    adminEmail: r.admin_email || null,
    endpointId: endpointId(r.endpoint),
    createdAt: new Date(r.created_at).toISOString(),
    lastUsedAt: r.last_used_at ? new Date(r.last_used_at).toISOString() : null,
    lastError: r.last_error || null,
  }));
}

export async function listLog(limit = 50) {
  await ensurePushTables();
  const list = await rows(sql`SELECT id, created_at, event, title, sent, failed, skipped FROM push_log ORDER BY id DESC LIMIT ${limit}`);
  return list.map((r) => ({
    id: Number(r.id),
    createdAt: new Date(r.created_at).toISOString(),
    event: String(r.event),
    title: r.title ?? null,
    sent: Number(r.sent),
    failed: Number(r.failed),
    skipped: r.skipped ?? null,
  }));
}

/* ───────────── Envoi ───────────── */

export interface PushMessage {
  event: PushEventKey;
  title: string;
  body?: string;
  /** chemin local, ex. /administrator */
  url?: string;
}
export interface SendResult {
  sent: number;
  failed: number;
  removed: number;
  skipped?: 'disabled' | 'event_off' | 'unknown_event' | 'quiet_hours' | 'rate_limited' | 'no_devices' | 'error';
}

const VIBRATE = { none: undefined, short: [120, 60, 120], long: [300, 100, 300, 100, 300] } as const;
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

function inQuietHours(q: PushSettings['advanced']['quietHours'], now = new Date()): boolean {
  if (!q.enabled) return false;
  let current: string;
  try {
    current = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: q.timeZone }).format(now);
  } catch {
    return false;
  }
  const min = (s: string) => {
    const [h, m] = s.split(':').map(Number);
    return h * 60 + m;
  };
  const cur = min(current);
  const a = min(q.start);
  const b = min(q.end);
  if (a === b) return false;
  return a < b ? cur >= a && cur < b : cur >= a || cur < b;
}

async function log(event: string, title: string | null, sent: number, failed: number, skipped?: string) {
  await db.execute(sql`INSERT INTO push_log (event, title, sent, failed, skipped) VALUES (${event}, ${title}, ${sent}, ${failed}, ${skipped ?? null})`);
  await db.execute(sql`DELETE FROM push_log WHERE id < (SELECT COALESCE(MAX(id), 0) - 200 FROM push_log)`);
}

async function dispatch(msg: PushMessage, force: boolean): Promise<SendResult> {
  const meta = PUSH_EVENTS[msg.event];
  const skip = async (reason: NonNullable<SendResult['skipped']>): Promise<SendResult> => {
    await log(msg.event, msg.title, 0, 0, reason);
    return { sent: 0, failed: 0, removed: 0, skipped: reason };
  };
  if (!meta) return { sent: 0, failed: 0, removed: 0, skipped: 'unknown_event' };

  const s = await loadPushSettings();
  const adv = s.advanced;
  if (!force) {
    if (!s.enabled) return skip('disabled');
    if (!s.events[msg.event]) return skip('event_off');
  }

  const critical = meta.urgency === 'high';
  let silentNow = adv.silent;
  if (!force && inQuietHours(adv.quietHours) && !(adv.quietHours.allowCritical && critical)) {
    if (adv.quietHours.mode === 'skip') return skip('quiet_hours');
    silentNow = true;
  }

  if (!force && adv.maxPerHour > 0) {
    const [r] = await rows(sql`SELECT count(*)::int AS n FROM push_log WHERE created_at > now() - interval '1 hour' AND skipped IS NULL AND event <> 'test'`);
    if (Number(r?.n ?? 0) >= adv.maxPerHour) return skip('rate_limited');
  }

  const subs = await rows(sql`SELECT id, endpoint, p256dh, auth FROM push_subscriptions`);
  if (!subs.length) return skip('no_devices');
  await getVapid();

  const url = localPath(msg.url, adv.clickPath);
  const title = clip(`${adv.titlePrefix ? `${adv.titlePrefix} ` : ''}${s.showDetails ? msg.title : meta.label}`, 80);
  const body = clip(s.showDetails ? (msg.body ?? '') : 'Ouvrez le back-office pour voir le détail.', 200);
  const tag = adv.groupByEvent ? msg.event : undefined;
  const payload = JSON.stringify({
    title,
    body,
    url,
    event: msg.event,
    tag,
    renotify: !!tag && adv.renotify,
    requireInteraction: adv.requireInteraction,
    silent: silentNow,
    vibrate: silentNow ? undefined : VIBRATE[adv.vibrate],
    icon: adv.iconUrl,
    badge: adv.badgeUrl,
    ts: Date.now(),
  });
  const urgency = adv.urgency === 'auto' ? meta.urgency : adv.urgency;
  const topic = tag ? tag.replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 32) : undefined;

  let sent = 0;
  let failed = 0;
  let removed = 0;
  await Promise.all(
    subs.map(async (sub) => {
      try {
        await webpush.sendNotification(
          { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
          payload,
          { TTL: adv.ttlSeconds, urgency, topic },
        );
        sent++;
        await db.execute(sql`UPDATE push_subscriptions SET last_used_at = now(), last_error = NULL WHERE id = ${sub.id}`);
      } catch (e: any) {
        if (e?.statusCode === 404 || e?.statusCode === 410) {
          removed++;
          await db.execute(sql`DELETE FROM push_subscriptions WHERE id = ${sub.id}`);
        } else {
          failed++;
          const reason = clip(`${e?.statusCode ?? ''} ${e?.body ?? e?.message ?? 'erreur'}`.trim(), 200);
          await db.execute(sql`UPDATE push_subscriptions SET last_error = ${reason} WHERE id = ${sub.id}`);
        }
      }
    }),
  );
  await log(msg.event, msg.title, sent, failed + removed);
  return { sent, failed, removed };
}

/** Envoie une notification à tous les appareils admin. Ne lève jamais d'exception. */
export async function notifyAdmins(msg: PushMessage, opts: { force?: boolean } = {}): Promise<SendResult> {
  try {
    return await dispatch(msg, !!opts.force);
  } catch (e) {
    console.error('[push]', e);
    return { sent: 0, failed: 0, removed: 0, skipped: 'error' };
  }
}
