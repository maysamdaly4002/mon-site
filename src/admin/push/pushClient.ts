/** Côté navigateur (back-office) : abonnement push + appels à /api/admin/push. */
import { tokenStore } from '../lib/api';

export type PushUrgency = 'very-low' | 'low' | 'normal' | 'high';

export interface PushSettings {
  enabled: boolean;
  events: Record<string, boolean>;
  showDetails: boolean;
  advanced: {
    urgency: 'auto' | PushUrgency;
    ttlSeconds: number;
    requireInteraction: boolean;
    silent: boolean;
    vibrate: 'none' | 'short' | 'long';
    groupByEvent: boolean;
    renotify: boolean;
    maxPerHour: number;
    quietHours: { enabled: boolean; start: string; end: string; timeZone: string; mode: 'silent' | 'skip'; allowCritical: boolean };
    clickPath: string;
    iconUrl: string;
    badgeUrl: string;
    titlePrefix: string;
  };
}
export interface CatalogItem { key: string; label: string; urgency: PushUrgency }
export interface DeviceRow { id: number; label: string; adminEmail: string | null; endpointId: string; createdAt: string; lastUsedAt: string | null; lastError: string | null }
export interface LogRow { id: number; createdAt: string; event: string; title: string | null; sent: number; failed: number; skipped: string | null }
export interface SettingsPayload { settings: PushSettings; catalog: CatalogItem[]; vapidSource: 'env' | 'database'; subjectIsDefault: boolean }

/** Le back-office s'authentifie avec un jeton Bearer (voir src/admin/lib/api.ts). */
function authHeaders(): Record<string, string> {
  const token = tokenStore.get();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`/api/admin/push${path}`, {
    ...init,
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...authHeaders(), ...((init.headers as Record<string, string>) || {}) },
  });
  if (!res.ok) {
    let msg = `Erreur ${res.status}`;
    try {
      const j = await res.json();
      if (j?.error) msg = String(j.error);
    } catch {
      /* corps vide */
    }
    throw new Error(msg);
  }
  return (await res.json()) as T;
}

export const loadSettings = () => api<SettingsPayload>('/settings');
export const saveSettings = (s: PushSettings) => api<{ settings: PushSettings }>('/settings', { method: 'PUT', body: JSON.stringify(s) });
export const listDevices = () => api<{ devices: DeviceRow[] }>('/devices');
export const removeDevice = (id: number) => api<{ ok: true }>(`/devices/${id}`, { method: 'DELETE' });
export const sendTest = () => api<{ result: { sent: number; failed: number; removed: number; skipped?: string } }>('/test', { method: 'POST' });
export const loadLog = () => api<{ log: LogRow[] }>('/log');

/* ───────────── Appareil courant ───────────── */

export type PushSupport = 'ok' | 'unsupported' | 'ios-install' | 'insecure';

export function pushSupport(): PushSupport {
  if (!window.isSecureContext) return 'insecure';
  const nav = navigator as Navigator & { standalone?: boolean };
  const ios = /iPad|iPhone|iPod/.test(nav.userAgent) || (nav.platform === 'MacIntel' && nav.maxTouchPoints > 1);
  const standalone = window.matchMedia('(display-mode: standalone)').matches || nav.standalone === true;
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    return ios && !standalone ? 'ios-install' : 'unsupported';
  }
  return 'ok';
}

export function supportMessage(s: PushSupport): string {
  switch (s) {
    case 'insecure': return 'Les notifications exigent HTTPS (ou localhost).';
    case 'ios-install': return 'Sur iPhone/iPad : installez d\'abord le back-office (Partager → Sur l\'écran d\'accueil), puis ouvrez-le depuis l\'icône.';
    case 'unsupported': return 'Ce navigateur ne gère pas les notifications push.';
    default: return '';
  }
}

function b64ToBytes(b64url: string): Uint8Array<ArrayBuffer> {
  const pad = '='.repeat((4 - (b64url.length % 4)) % 4);
  const raw = atob((b64url + pad).replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function sameKey(a: ArrayBuffer | null | undefined, b: Uint8Array): boolean {
  if (!a) return false;
  const x = new Uint8Array(a);
  return x.length === b.length && x.every((v, i) => v === b[i]);
}

export async function registerServiceWorker(): Promise<ServiceWorkerRegistration> {
  await navigator.serviceWorker.register('/sw.js');
  return navigator.serviceWorker.ready;
}

export async function currentSubscription(): Promise<PushSubscription | null> {
  if (pushSupport() !== 'ok') return null;
  const reg = await registerServiceWorker();
  return reg.pushManager.getSubscription();
}

/** Même calcul que le serveur : permet de repérer « cet appareil » dans la liste. */
export async function endpointId(endpoint: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(endpoint));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 16);
}

const ENDPOINT_KEY = 'snapify:push-endpoint';
function remember(endpoint: string | null) {
  try {
    if (endpoint) localStorage.setItem(ENDPOINT_KEY, endpoint);
    else localStorage.removeItem(ENDPOINT_KEY);
  } catch {
    /* stockage indisponible */
  }
}

/**
 * Si le navigateur a renouvelé l'abonnement (nouvel endpoint), on prévient le serveur.
 * Ne fait rien pour un appareil retiré volontairement : on ne se réabonne que si cet appareil avait été activé ici.
 */
export async function syncSubscription(): Promise<void> {
  if (pushSupport() !== 'ok' || Notification.permission !== 'granted') return;
  let known: string | null = null;
  try {
    known = localStorage.getItem(ENDPOINT_KEY);
  } catch {
    /* ignore */
  }
  if (!known) return;
  const sub = await currentSubscription();
  if (sub && sub.endpoint !== known) {
    await api('/subscribe', { method: 'POST', body: JSON.stringify(sub.toJSON()) });
    remember(sub.endpoint);
  }
}

/** À appeler directement depuis un clic (le navigateur exige un geste de l'utilisateur). */
export async function enableOnThisDevice(): Promise<void> {
  const support = pushSupport();
  if (support !== 'ok') throw new Error(supportMessage(support));
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') throw new Error('Permission refusée : autorisez les notifications dans les réglages du navigateur.');
  const reg = await registerServiceWorker();
  const { publicKey } = await api<{ publicKey: string }>('/public-key');
  const key = b64ToBytes(publicKey);
  let sub = await reg.pushManager.getSubscription();
  if (sub && !sameKey(sub.options.applicationServerKey, key)) {
    await sub.unsubscribe();
    sub = null;
  }
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  await api('/subscribe', { method: 'POST', body: JSON.stringify(sub.toJSON()) });
  remember(sub.endpoint);
}

export async function disableOnThisDevice(): Promise<void> {
  const sub = await currentSubscription();
  if (!sub) return;
  const endpoint = sub.endpoint;
  await sub.unsubscribe();
  remember(null);
  await api('/unsubscribe', { method: 'POST', body: JSON.stringify({ endpoint }) });
}
