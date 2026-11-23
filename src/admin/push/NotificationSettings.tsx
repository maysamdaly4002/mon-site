/**
 * Page « Notifications » du back-office : onglets Général / Avancé / Appareils / Historique.
 * Styles : classes Tailwind simples, à adapter au thème de ton back-office.
 */
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Bell, BellOff, Send, Trash2 } from 'lucide-react';
import {
  currentSubscription,
  disableOnThisDevice,
  enableOnThisDevice,
  endpointId,
  listDevices,
  loadLog,
  loadSettings,
  pushSupport,
  removeDevice,
  saveSettings,
  sendTest,
  supportMessage,
  syncSubscription,
  type CatalogItem,
  type DeviceRow,
  type LogRow,
  type PushSettings,
} from './pushClient';

type Tab = 'general' | 'advanced' | 'devices' | 'log';
type Advanced = PushSettings['advanced'];

const URGENCY_LABEL = { 'very-low': 'Très basse', low: 'Basse', normal: 'Normale', high: 'Haute' } as const;
const SKIP_LABEL: Record<string, string> = {
  disabled: 'Notifications désactivées',
  event_off: 'Type désactivé',
  quiet_hours: 'Heures calmes',
  rate_limited: 'Limite par heure atteinte',
  no_devices: 'Aucun appareil',
  error: 'Erreur serveur',
};
const TTL_OPTIONS = [
  [3_600, '1 heure'], [21_600, '6 heures'], [86_400, '24 heures'], [259_200, '3 jours'], [604_800, '7 jours'], [2_419_200, '28 jours'],
] as const;

const card = 'rounded-xl border border-slate-200 bg-white p-5';
const input = 'w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-[#ff7300] focus:outline-none';
const btn = 'inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-50';
const btnPrimary = `${btn} bg-[#ff7300] text-white hover:bg-[#e66800]`;
const btnGhost = `${btn} border border-slate-300 bg-white text-slate-700 hover:bg-slate-50`;

function Toggle({ checked, onChange, disabled, label }: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative h-6 w-11 shrink-0 rounded-full transition-colors disabled:opacity-40 ${checked ? 'bg-[#ff7300]' : 'bg-slate-300'}`}
    >
      <span className={`absolute left-0.5 top-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform ${checked ? 'translate-x-5' : ''}`} />
    </button>
  );
}

function Row({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-2 border-b border-slate-100 py-4 last:border-b-0 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
      <div className="min-w-0 sm:max-w-md">
        <div className="text-sm font-medium text-slate-900">{title}</div>
        {hint && <div className="mt-0.5 text-xs text-slate-500">{hint}</div>}
      </div>
      <div className="sm:w-56 sm:shrink-0">{children}</div>
    </div>
  );
}

const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' }) : '—');

export default function NotificationSettings() {
  const [tab, setTab] = useState<Tab>('general');
  const [settings, setSettings] = useState<PushSettings | null>(null);
  const [saved, setSaved] = useState('');
  const [catalog, setCatalog] = useState<CatalogItem[]>([]);
  const [meta, setMeta] = useState<{ vapidSource: string; subjectIsDefault: boolean } | null>(null);
  const [devices, setDevices] = useState<DeviceRow[]>([]);
  const [log, setLog] = useState<LogRow[]>([]);
  const [thisId, setThisId] = useState<string | null>(null);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const support = pushSupport();
  const permission = typeof Notification !== 'undefined' ? Notification.permission : 'denied';
  const dirty = settings !== null && JSON.stringify(settings) !== saved;

  const say = (kind: 'ok' | 'error', text: string) => setMessage({ kind, text });
  const fail = (e: unknown) => say('error', e instanceof Error ? e.message : 'Une erreur est survenue.');

  const refreshDevices = useCallback(async () => {
    await syncSubscription().catch(() => undefined);
    const [{ devices }, sub] = await Promise.all([listDevices(), currentSubscription().catch(() => null)]);
    setDevices(devices);
    setThisId(sub ? await endpointId(sub.endpoint) : null);
  }, []);

  useEffect(() => {
    loadSettings()
      .then((d) => {
        setSettings(d.settings);
        setSaved(JSON.stringify(d.settings));
        setCatalog(d.catalog);
        setMeta({ vapidSource: d.vapidSource, subjectIsDefault: d.subjectIsDefault });
      })
      .catch(fail);
    refreshDevices().catch(fail);
  }, [refreshDevices]);

  useEffect(() => {
    if (tab === 'log') loadLog().then((d) => setLog(d.log)).catch(fail);
  }, [tab]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setMessage(null);
    try {
      await fn();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  const onSave = () =>
    run(async () => {
      if (!settings) return;
      const r = await saveSettings(settings);
      setSettings(r.settings);
      setSaved(JSON.stringify(r.settings));
      say('ok', 'Réglages enregistrés.');
    });

  const onEnable = () =>
    run(async () => {
      await enableOnThisDevice();
      await refreshDevices();
      say('ok', 'Notifications activées sur cet appareil.');
    });

  const onDisable = () =>
    run(async () => {
      await disableOnThisDevice();
      await refreshDevices();
      say('ok', 'Notifications désactivées sur cet appareil.');
    });

  const onTest = () =>
    run(async () => {
      const { result } = await sendTest();
      if (result.sent > 0) say('ok', `Test envoyé à ${result.sent} appareil(s).`);
      else say('error', result.skipped === 'no_devices' ? 'Aucun appareil abonné : activez d\'abord les notifications.' : 'Aucun envoi réussi (voir l\'onglet Appareils).');
      await refreshDevices();
    });

  const setAdv = <K extends keyof Advanced>(k: K, v: Advanced[K]) => setSettings((s) => (s ? { ...s, advanced: { ...s.advanced, [k]: v } } : s));
  const setQuiet = <K extends keyof Advanced['quietHours']>(k: K, v: Advanced['quietHours'][K]) =>
    setSettings((s) => (s ? { ...s, advanced: { ...s.advanced, quietHours: { ...s.advanced.quietHours, [k]: v } } } : s));

  if (!settings) return <div className="p-6 text-sm text-slate-500">{message ? message.text : 'Chargement…'}</div>;

  const adv = settings.advanced;
  const zones = Array.from(new Set(['Africa/Tunis', 'Europe/Paris', 'Europe/London', 'UTC', adv.quietHours.timeZone, Intl.DateTimeFormat().resolvedOptions().timeZone]));
  const tabs: [Tab, string][] = [['general', 'Général'], ['advanced', 'Avancé'], ['devices', `Appareils (${devices.length})`], ['log', 'Historique']];

  return (
    <div className="mx-auto max-w-3xl space-y-5 p-4 sm:p-6">
      <header>
        <h1 className="text-xl font-semibold text-slate-900">Notifications</h1>
        <p className="mt-1 text-sm text-slate-500">Alertes push envoyées aux appareils des administrateurs.</p>
      </header>

      {message && (
        <div role="status" className={`rounded-lg border px-4 py-3 text-sm ${message.kind === 'ok' ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-red-200 bg-red-50 text-red-800'}`}>
          {message.text}
        </div>
      )}

      <nav className="flex gap-1 overflow-x-auto border-b border-slate-200">
        {tabs.map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setTab(key)}
            className={`whitespace-nowrap border-b-2 px-4 py-2 text-sm font-medium ${tab === key ? 'border-[#ff7300] text-[#ff7300]' : 'border-transparent text-slate-500 hover:text-slate-800'}`}
          >
            {label}
          </button>
        ))}
      </nav>

      {tab === 'general' && (
        <>
          <section className={card}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="text-sm font-medium text-slate-900">Cet appareil</div>
                <div className="mt-0.5 text-xs text-slate-500">
                  {support !== 'ok' ? supportMessage(support) : thisId && devices.some((d) => d.endpointId === thisId) ? 'Abonné aux notifications.'
                    : permission === 'denied' ? 'Notifications bloquées dans le navigateur.' : 'Non abonné.'}
                </div>
              </div>
              <div className="flex gap-2">
                {thisId && devices.some((d) => d.endpointId === thisId) ? (
                  <button type="button" className={btnGhost} disabled={busy} onClick={onDisable}><BellOff size={16} />Désactiver ici</button>
                ) : (
                  <button type="button" className={btnPrimary} disabled={busy || support !== 'ok' || permission === 'denied'} onClick={onEnable}><Bell size={16} />Activer ici</button>
                )}
                <button type="button" className={btnGhost} disabled={busy || devices.length === 0} onClick={onTest}><Send size={16} />Tester</button>
              </div>
            </div>
          </section>

          <section className={card}>
            <Row title="Notifications push" hint="Interrupteur général. Désactivé, plus aucune alerte n'est envoyée.">
              <Toggle label="Notifications push" checked={settings.enabled} onChange={(v) => setSettings({ ...settings, enabled: v })} />
            </Row>
            <Row title="Afficher le détail" hint="Désactivé, l'écran de verrouillage montre seulement le type d'alerte, sans le contenu.">
              <Toggle label="Afficher le détail" checked={settings.showDetails} onChange={(v) => setSettings({ ...settings, showDetails: v })} />
            </Row>
          </section>

          <section className={card}>
            <h2 className="mb-1 text-sm font-semibold text-slate-900">Types d'alertes</h2>
            {catalog.map((c) => (
              <Row key={c.key} title={c.label} hint={`Priorité ${URGENCY_LABEL[c.urgency].toLowerCase()}`}>
                <Toggle label={c.label} disabled={!settings.enabled} checked={!!settings.events[c.key]} onChange={(v) => setSettings({ ...settings, events: { ...settings.events, [c.key]: v } })} />
              </Row>
            ))}
          </section>
        </>
      )}

      {tab === 'advanced' && (
        <>
          <section className={card}>
            <h2 className="mb-1 text-sm font-semibold text-slate-900">Livraison</h2>
            <Row title="Priorité" hint="« Automatique » utilise la priorité propre à chaque type d'alerte.">
              <select className={input} value={adv.urgency} onChange={(e) => setAdv('urgency', e.target.value as Advanced['urgency'])}>
                <option value="auto">Automatique</option>
                {Object.entries(URGENCY_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              </select>
            </Row>
            <Row title="Durée de conservation" hint="Si l'appareil est éteint ou hors ligne, l'alerte est gardée jusqu'à ce délai.">
              <select className={input} value={adv.ttlSeconds} onChange={(e) => setAdv('ttlSeconds', Number(e.target.value))}>
                {TTL_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                {!TTL_OPTIONS.some(([v]) => v === adv.ttlSeconds) && <option value={adv.ttlSeconds}>{adv.ttlSeconds} s</option>}
              </select>
            </Row>
            <Row title="Limite par heure" hint="Au-delà, les alertes sont ignorées (0 = illimité). Évite d'être inondé en cas d'attaque ou de spam.">
              <input className={input} type="number" min={0} max={1000} value={adv.maxPerHour} onChange={(e) => setAdv('maxPerHour', Number(e.target.value))} />
            </Row>
          </section>

          <section className={card}>
            <h2 className="mb-1 text-sm font-semibold text-slate-900">Affichage</h2>
            <Row title="Rester affichée jusqu'au clic" hint="La notification ne disparaît pas toute seule (selon le système).">
              <Toggle label="Rester affichée" checked={adv.requireInteraction} onChange={(v) => setAdv('requireInteraction', v)} />
            </Row>
            <Row title="Silencieuse" hint="Aucun son ni vibration.">
              <Toggle label="Silencieuse" checked={adv.silent} onChange={(v) => setAdv('silent', v)} />
            </Row>
            <Row title="Vibration" hint="Mobile uniquement.">
              <select className={input} value={adv.vibrate} disabled={adv.silent} onChange={(e) => setAdv('vibrate', e.target.value as Advanced['vibrate'])}>
                <option value="none">Aucune</option><option value="short">Courte</option><option value="long">Longue</option>
              </select>
            </Row>
            <Row title="Regrouper par type" hint="Une nouvelle alerte du même type remplace la précédente au lieu de s'empiler.">
              <Toggle label="Regrouper par type" checked={adv.groupByEvent} onChange={(v) => setAdv('groupByEvent', v)} />
            </Row>
            <Row title="Alerter à nouveau lors du remplacement" hint="Son/vibration même quand une notification groupée est remplacée.">
              <Toggle label="Alerter à nouveau" disabled={!adv.groupByEvent} checked={adv.renotify} onChange={(v) => setAdv('renotify', v)} />
            </Row>
            <Row title="Préfixe du titre" hint="Ex. nom du site, pour reconnaître l'alerte."><input className={input} maxLength={40} value={adv.titlePrefix} onChange={(e) => setAdv('titlePrefix', e.target.value)} /></Row>
            <Row title="Page ouverte au clic" hint="Chemin local, par défaut le back-office."><input className={input} value={adv.clickPath} onChange={(e) => setAdv('clickPath', e.target.value)} /></Row>
            <Row title="Icône"><input className={input} value={adv.iconUrl} onChange={(e) => setAdv('iconUrl', e.target.value)} /></Row>
            <Row title="Badge" hint="Petite icône de la barre d'état (Android)."><input className={input} value={adv.badgeUrl} onChange={(e) => setAdv('badgeUrl', e.target.value)} /></Row>
          </section>

          <section className={card}>
            <h2 className="mb-1 text-sm font-semibold text-slate-900">Heures calmes</h2>
            <Row title="Activer les heures calmes">
              <Toggle label="Heures calmes" checked={adv.quietHours.enabled} onChange={(v) => setQuiet('enabled', v)} />
            </Row>
            {adv.quietHours.enabled && (
              <>
                <Row title="De / à">
                  <div className="flex items-center gap-2">
                    <input className={input} type="time" value={adv.quietHours.start} onChange={(e) => setQuiet('start', e.target.value)} />
                    <input className={input} type="time" value={adv.quietHours.end} onChange={(e) => setQuiet('end', e.target.value)} />
                  </div>
                </Row>
                <Row title="Fuseau horaire">
                  <select className={input} value={adv.quietHours.timeZone} onChange={(e) => setQuiet('timeZone', e.target.value)}>
                    {zones.map((z) => <option key={z} value={z}>{z}</option>)}
                  </select>
                </Row>
                <Row title="Pendant ces heures" hint="« Silencieuse » : l'alerte arrive sans son. « Ignorer » : elle n'est pas envoyée.">
                  <select className={input} value={adv.quietHours.mode} onChange={(e) => setQuiet('mode', e.target.value as 'silent' | 'skip')}>
                    <option value="silent">Envoyer en silencieux</option><option value="skip">Ignorer</option>
                  </select>
                </Row>
                <Row title="Laisser passer les alertes critiques" hint="Erreurs serveur et échecs de connexion.">
                  <Toggle label="Alertes critiques" checked={adv.quietHours.allowCritical} onChange={(v) => setQuiet('allowCritical', v)} />
                </Row>
              </>
            )}
          </section>

          {meta && (
            <section className={`${card} text-xs text-slate-500`}>
              Clés VAPID : {meta.vapidSource === 'env' ? 'définies dans .env' : 'générées automatiquement et gardées en base de données'}.
              {meta.subjectIsDefault && <span className="mt-1 block text-amber-700">Ajoutez VAPID_SUBJECT=mailto:votre@email dans .env : certains services push (Apple) refusent l'adresse par défaut.</span>}
            </section>
          )}
        </>
      )}

      {tab === 'devices' && (
        <section className={card}>
          {devices.length === 0 ? (
            <p className="text-sm text-slate-500">Aucun appareil abonné.</p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {devices.map((d) => (
                <li key={d.id} className="flex items-start justify-between gap-3 py-3">
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-slate-900">
                      {d.label} {d.endpointId === thisId && <span className="ml-1 rounded bg-emerald-100 px-1.5 py-0.5 text-xs text-emerald-700">cet appareil</span>}
                    </div>
                    <div className="text-xs text-slate-500">{d.adminEmail ? `${d.adminEmail} · ` : ''}Ajouté le {fmt(d.createdAt)} · dernier envoi {fmt(d.lastUsedAt)}</div>
                    {d.lastError && <div className="mt-1 break-words text-xs text-red-600">Dernière erreur : {d.lastError}</div>}
                  </div>
                  <button type="button" aria-label="Retirer cet appareil" className={`${btnGhost} px-2.5`} disabled={busy}
                    onClick={() => run(async () => { if (d.endpointId === thisId) await disableOnThisDevice(); else await removeDevice(d.id); await refreshDevices(); })}>
                    <Trash2 size={16} />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {tab === 'log' && (
        <section className={`${card} overflow-x-auto`}>
          {log.length === 0 ? (
            <p className="text-sm text-slate-500">Aucun envoi pour le moment.</p>
          ) : (
            <table className="w-full text-left text-sm">
              <thead className="text-xs uppercase text-slate-500"><tr><th className="py-2 pr-3">Date</th><th className="pr-3">Type</th><th className="pr-3">Résultat</th></tr></thead>
              <tbody className="divide-y divide-slate-100">
                {log.map((l) => (
                  <tr key={l.id}>
                    <td className="whitespace-nowrap py-2 pr-3 text-slate-600">{fmt(l.createdAt)}</td>
                    <td className="pr-3 text-slate-900">{catalog.find((c) => c.key === l.event)?.label ?? (l.event === 'test' ? 'Test' : l.event)}</td>
                    <td className="pr-3 text-slate-600">{l.skipped ? (SKIP_LABEL[l.skipped] ?? l.skipped) : `${l.sent} envoyée(s)${l.failed ? `, ${l.failed} échec(s)` : ''}`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      )}

      {(tab === 'general' || tab === 'advanced') && (
        <div className="sticky bottom-0 -mx-4 flex items-center justify-end gap-3 border-t border-slate-200 bg-white/95 px-4 py-3 backdrop-blur sm:mx-0 sm:rounded-xl sm:border">
          {dirty && <span className="text-xs text-slate-500">Modifications non enregistrées</span>}
          <button type="button" className={btnPrimary} disabled={busy || !dirty} onClick={onSave}>Enregistrer</button>
        </div>
      )}
    </div>
  );
}
