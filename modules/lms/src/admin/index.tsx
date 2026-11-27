/**
 * Interface d'administration du module LMS (français, mobile d'abord).
 * Composants : SDK Snapify (@snapify/sdk/admin), comme les modules CRM et ERP. Les routes serveur renvoient { ok, data | error }.
 * Cinq pages : tableau de bord, cours (éditeur), mon apprentissage (lecteur + quiz), inscriptions et suivi, certificats.
 */
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { ACCEPT, fetchFileBlob, mo, uploadFile, type FileMeta } from '../shared/files';
import { PdfPages, Protected } from '../shared/protected-view';
import { ArrowDown, ArrowUp, Award, Bold, BookOpen, Check, Code, Download, Eye, EyeOff, FileUp, GraduationCap, Heading2, Italic, Link2, List, Lock, Mail, Pencil, Plus, Redo2, RotateCcw, Search, Undo2, Upload, Users, X } from 'lucide-react';
import {
  Badge, Button, Card, defineAdminModule, EmptyState, ErrorState, errorMessage, fmtDate, Input, PageHeader, PageSkeleton,
  Pagination, Select, StatCard, Table, Td, Th, toast, useAsync, useConfirm, usePaging, type AdminPageProps,
} from '@snapify/sdk/admin';

type Env<T> = { ok: true; data: T } | { ok: false; error: { message: string } };
type Props = AdminPageProps<Record<string, never>>;
type Api = Props['api'];
const call = async <T,>(p: Promise<Env<T>>): Promise<T> => { const r = await p; if (!r.ok) throw new Error(r.error.message); return r.data; };
const get = <T,>(api: Api, path: string, params: Record<string, string | number | undefined> = {}) => {
  const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => [k, String(v)]));
  return call<T>(api.get<Env<T>>(`${path}${qs.toString() ? `?${qs}` : ''}`));
};
const post = <T,>(api: Api, path: string, body: unknown) => call<T>(api.post<Env<T>>(path, body));
const fail = (e: unknown) => toast.error(errorMessage(e));

interface QuizEtat { quizId: string; kind: 'chapitre' | 'final'; chapterId: string | null; titre: string; requis: boolean; reussi: boolean; debloque: boolean; tentatives: number; meilleurScore: number | null; restantes: number | null; seuil: number }
interface Resume { enrollmentId: string; courseId: string; faites: number; total: number; pourcent: number; leconsFaites: string[]; quizzes: QuizEtat[]; quiz: { requis: boolean; reussi: boolean; tentatives: number; meilleurScore: number | null; restantes: number | null; seuil: number | null }; termine: boolean; certificatId: string | null; certificatCode: string | null }
interface CourseRow { id: string; createdAt: string; titre: string; description: string; niveau: string; statut: string; instructeurNom: string; nbLecons: number; dureeMin: number; inscription: Resume | null; peutGerer: boolean; inscrits: number | null }
type MediaType = 'video' | 'image' | 'document' | 'lien' | 'fichier';
interface Media { type: MediaType; titre: string; url: string; fichierId?: string; fichier?: FileMeta | null }
interface Lecon { id: string; titre: string; type: 'texte' | 'video' | 'lien' | 'fichier'; contenu: string; fichier?: FileMeta | null; medias?: Media[]; nbMedias?: number; dureeMin: number }
interface Chap { id: string; titre: string; lessons: Lecon[]; quiz: Quiz | null }
interface Question { id: string; enonce: string; choix: string[]; multiple: boolean; bonnes?: number[] }
interface Quiz { id: string; titre: string; seuil: number; tentativesMax: number; kind: 'chapitre' | 'final'; chapterId: string | null; questions: Question[] }
interface Invit { id: string; email: string; nom: string; role: string; courseIds: string[]; langue: string; invitedByNom: string; invitedAt: string; expiresAt: string | null; lastSentAt: string | null; envois: number; etat: 'envoyee' | 'echec' | 'expiree' | 'active' | 'annulee'; emailErreur: string; activatedAt: string | null }
interface Detail { course: { id: string; titre: string; description: string; niveau: string; statut: string; instructeurNom: string; meetUrl?: string; meetHoraire?: string; feedbackUrl?: string }; peutGerer: boolean; chapters: Chap[]; quiz: Quiz | null; inscription: Resume | null }
interface Dash { global: { cours: number; publies: number; inscriptions: number; termines: number; tauxAchevement: number; certificats: number; inactifs: number }; parCours: { id: string; titre: string; statut: string; inscrits: number; termines: number; tauxAchevement: number; scoreMoyen: number | null; inactifs: number }[] }
interface Enr { id: string; courseId: string; apprenantNom: string; apprenantEmail: string; inscritAt: string; statut: string; coursTitre: string; resume: Resume }
interface ImportReport { total: number; created: number; duplicates: { line: number; email: string; reason: 'dans_le_fichier' | 'deja_inscrit' }[]; errors: { line: number; message: string }[] }
interface Cert { id: string; code: string; apprenantNom: string; coursTitre: string; delivreAt: string; integre: boolean }

const field = 'w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-slate-400';
const Field = ({ label, children }: { label: string; children: ReactNode }) => <label className="block text-sm"><span className="mb-1 block font-medium text-slate-700">{label}</span>{children}</label>;
const TONES = { green: 'bg-emerald-50 text-emerald-700 ring-emerald-200', amber: 'bg-amber-50 text-amber-800 ring-amber-200', red: 'bg-red-50 text-red-700 ring-red-200', slate: 'bg-slate-100 text-slate-700 ring-slate-200' };
const Pill = ({ tone = 'slate', children }: { tone?: keyof typeof TONES; children: ReactNode }) => <span className={`inline-flex items-center whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${TONES[tone]}`}>{children}</span>;
const STATUT: Record<string, [string, keyof typeof TONES]> = { brouillon: ['Brouillon', 'slate'], publie: ['Publié', 'green'], archive: ['Archivé', 'amber'] };
const NIVEAU: Record<string, string> = { debutant: 'Débutant', intermediaire: 'Intermédiaire', avance: 'Avancé' };
const LEVELS = Object.entries(NIVEAU).map(([value, label]) => ({ value, label }));
const Loading = ({ error, reload }: { error?: string | null; reload: () => void }) => (error ? <ErrorState message={error} onRetry={reload} /> : <PageSkeleton />);
const Bar = ({ pct }: { pct: number }) => <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}><div className="h-full rounded-full bg-emerald-500" style={{ width: `${pct}%` }} /></div>;
const hhmm = (min: number) => (min >= 60 ? `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')}` : `${min} min`);

function saveBase64(name: string, base64: string, mime: string) {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
  const a = document.createElement('a'); a.href = url; a.download = name; a.click(); URL.revokeObjectURL(url);
}
const download = async (api: Api, id: string) => { try { const f = await get<{ filename: string; base64: string }>(api, '/certificat/pdf', { id }); saveBase64(f.filename, f.base64, 'application/pdf'); } catch (e) { fail(e); } };
/** Adresse d'intégration : seulement YouTube et Vimeo, jamais une adresse arbitraire dans un cadre. */
function embedUrl(u: string): string | null {
  try {
    const x = new URL(u);
    const host = x.hostname.replace(/^www\./, '');
    if (host === 'youtube.com' && x.pathname === '/watch' && /^[\w-]{6,20}$/.test(x.searchParams.get('v') ?? '')) return `https://www.youtube-nocookie.com/embed/${x.searchParams.get('v')}`;
    if (host === 'youtu.be' && /^\/[\w-]{6,20}$/.test(x.pathname)) return `https://www.youtube-nocookie.com/embed${x.pathname}`;
    if (host === 'vimeo.com' && /^\/\d{5,12}$/.test(x.pathname)) return `https://player.vimeo.com/video${x.pathname}`;
  } catch { /* adresse invalide */ }
  return null;
}
/** Lecture des fichiers téléversés : le serveur contrôle l'inscription à chaque morceau (route /fichier/lire). */
const FileCtx = createContext<{ load(id: string, i: number): Promise<{ base64: string }>; preview(id: string): Promise<{ paragraphes: string[] }> } | null>(null);
function useFileApi(api: Api) {
  return { load: (id: string, i: number) => get<{ base64: string }>(api, '/fichier/lire', { id, index: i }), preview: (id: string) => get<{ paragraphes: string[] }>(api, '/fichier/apercu', { id }) };
}
/** Lecture des fichiers téléversés, SANS téléchargement : vidéo (lecteur sans bouton de téléchargement), PDF (page par page), image, Word et PowerPoint (texte).
 *  PDF, image, Word et PowerPoint s'affichent dès l'ouverture de la leçon ; la vidéo (jusqu'à 100 Mo) attend un clic. Le serveur contrôle l'accès à chaque morceau. */
function FileViewerInner({ meta, titre }: { meta: FileMeta; titre: string }) {
  const ctx = useContext(FileCtx)!;
  const [url, setUrl] = useState(''); const [bytes, setBytes] = useState<Uint8Array | null>(null); const [pct, setPct] = useState(0); const [busy, setBusy] = useState(false);
  const [paras, setParas] = useState<string[] | null>(null); const [err, setErr] = useState('');
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);
  const stop = useRef(false); // vrai : l'utilisateur a fermé / annulé la vidéo
  const blob = () => fetchFileBlob(meta, (i) => ctx.load(meta.id, i), setPct, () => stop.current);
  /** Décharge la vidéo : arrête la lecture, libère la mémoire (l'adresse du fichier est révoquée) et interrompt un chargement en cours. */
  const close = () => { stop.current = true; setUrl(''); setPct(0); setErr(''); };
  const run = async (fn: () => Promise<void>) => { setBusy(true); setErr(''); try { await fn(); } catch (e) { if (!stop.current) setErr(errorMessage(e)); } finally { setBusy(false); } };
  const show = () => run(async () => {
    stop.current = false;
    if (meta.kind === 'docx' || meta.kind === 'pptx') setParas((await ctx.preview(meta.id)).paragraphes);
    else if (meta.kind === 'pdf') setBytes(new Uint8Array(await (await blob()).arrayBuffer()));
    else { const b = await blob(); if (!stop.current) setUrl(URL.createObjectURL(b)); }
  });
  useEffect(() => { if (meta.kind !== 'video') void show(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const shown = !!(url || bytes || paras);
  const name = titre || meta.nom;
  return (
    <figure className="space-y-2">
      <figcaption className="text-sm font-medium text-slate-900">{name} <span className="font-normal text-slate-500">({mo(meta.taille)})</span></figcaption>
      <Protected>
        {url && meta.kind === 'video' ? <video src={url} controls controlsList="nodownload noplaybackrate" disablePictureInPicture disableRemotePlayback playsInline preload="metadata" onContextMenu={(e) => e.preventDefault()} className="max-h-[28rem] w-full rounded-lg bg-black" /> : null}
        {url && meta.kind === 'image' ? <img src={url} alt={name} draggable={false} className="max-h-[28rem] w-auto max-w-full rounded-lg border border-slate-200" /> : null}
        {bytes ? <PdfPages bytes={bytes} title={name} /> : null}
        {paras ? <div className="max-h-96 space-y-2 overflow-y-auto rounded-lg border border-slate-200 p-3 text-sm text-slate-800">{paras.length ? paras.map((t, i) => <p key={i} className={meta.kind === 'pptx' && /^Diapositive \d+$/.test(t) ? 'pt-2 text-xs font-semibold uppercase tracking-wide text-slate-500' : 'whitespace-pre-wrap'}>{t}</p>) : <p className="text-slate-500">Aperçu vide.</p>}<p className="text-xs text-slate-500">Aperçu du texte seulement : la mise en forme et les images ne sont pas conservées.</p></div> : null}
      </Protected>
      {busy && !shown && meta.kind !== 'video' ? <p className="text-sm text-slate-500" aria-live="polite">Chargement… {pct} %</p> : null}
      {err ? <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{err}</p> : null}
      <div className="flex flex-wrap items-center gap-2">
        {meta.kind === 'video' && !url && !busy ? <Button onClick={() => void show()}>Lire la vidéo</Button> : null}
        {meta.kind === 'video' && !url && busy ? <Button onClick={close}>Annuler le chargement ({pct} %)</Button> : null}
        {meta.kind === 'video' && url ? <Button icon={X} onClick={close}>Fermer la vidéo</Button> : null}
        {meta.kind !== 'video' && err && !shown && !busy ? <Button loading={busy} onClick={() => void show()}>Réessayer</Button> : null}
      </div>
    </figure>
  );
}
/** Remonte à chaque changement de fichier : aucun état (vidéo, page, zoom) ne passe d'une leçon à l'autre. */
const FileViewer = (p: { meta: FileMeta; titre: string }) => <FileViewerInner key={p.meta.id} {...p} />;
const MEDIA_MAX = 20;
/** Devine le type d'un média d'après son adresse (YouTube/Vimeo, extension d'image ou de document) ; le formateur peut toujours le changer à la main. */
function guessMediaType(url: string): MediaType {
  try {
    const u = url.trim();
    if (embedUrl(u)) return 'video';
    const path = new URL(u).pathname.toLowerCase();
    if (/\.(png|jpe?g|gif|webp|avif|svg)$/.test(path)) return 'image';
    if (/\.(pdf|docx?|pptx?|xlsx?|odt|ods|odp|zip)$/.test(path)) return 'document';
    if (/\.(mp4|webm|mov)$/.test(path)) return 'video';
  } catch { /* adresse incomplète */ }
  return 'lien';
}
const MEDIA_OPTIONS: { value: MediaType; label: string }[] = [{ value: 'video', label: 'Vidéo' }, { value: 'image', label: 'Image' }, { value: 'document', label: 'Document (PDF…)' }, { value: 'lien', label: 'Lien externe' }];
const MEDIA_LINK: Record<MediaType, string> = { fichier: 'Ouvrir le fichier', video: 'Ouvrir la vidéo dans un nouvel onglet', image: 'Ouvrir l’image en grand', document: 'Ouvrir le document', lien: 'Ouvrir la ressource dans un nouvel onglet' };
/** Un média complémentaire, tel que le voit l'apprenant : vidéo YouTube/Vimeo intégrée, image affichée, document et lien ouverts dans un nouvel onglet. */
function MediaItem({ media }: { media: Media }) {
  if (media.type === 'fichier') return media.fichier ? <FileViewer meta={media.fichier} titre={media.titre} /> : <p className="text-sm text-slate-500">Fichier indisponible.</p>;
  const embed = media.type === 'video' ? embedUrl(media.url) : null;
  const caption = media.titre && (media.type === 'image' || media.type === 'video') ? media.titre : '';
  const label = media.titre && (media.type === 'document' || media.type === 'lien') ? media.titre : MEDIA_LINK[media.type];
  return (
    <figure className="space-y-2">
      {caption ? <figcaption className="text-sm font-medium text-slate-900">{caption}</figcaption> : null}
      {media.type === 'image' ? <a href={media.url} target="_blank" rel="noopener noreferrer"><img src={media.url} alt={media.titre} loading="lazy" referrerPolicy="no-referrer" className="max-h-[28rem] w-auto max-w-full rounded-lg border border-slate-200" /></a> : null}
      {embed ? <div className="aspect-video w-full overflow-hidden rounded-lg"><iframe src={embed} title={media.titre || 'Vidéo'} loading="lazy" className="h-full w-full" sandbox="allow-scripts allow-same-origin allow-presentation" allowFullScreen referrerPolicy="strict-origin-when-cross-origin" /></div> : null}
      <a href={media.url} target="_blank" rel="noopener noreferrer" className="inline-block text-sm font-medium text-sky-700 underline">{label}</a>
    </figure>
  );
}
/** Contenu d'une leçon pour un inscrit : contenu principal (texte, vidéo, lien ou fichier PDF/Word) puis médias complémentaires, dans l'ordre. */
function LessonBody({ lesson }: { lesson: Lecon }) {
  const embed = lesson.type === 'video' ? embedUrl(lesson.contenu) : null;
  return (
    <div className="space-y-4">
      {lesson.type === 'texte' ? (lesson.contenu ? <div className="whitespace-pre-wrap text-sm leading-relaxed text-slate-800">{lesson.contenu}</div> : null) : lesson.type === 'fichier' ? (lesson.fichier ? <FileViewer meta={lesson.fichier} titre={lesson.titre} /> : <p className="text-sm text-slate-500">Fichier indisponible.</p>) : (<>
        {embed ? <div className="aspect-video w-full overflow-hidden rounded-lg"><iframe src={embed} title={lesson.titre} loading="lazy" className="h-full w-full" sandbox="allow-scripts allow-same-origin allow-presentation" allowFullScreen referrerPolicy="strict-origin-when-cross-origin" /></div> : null}
        <a href={lesson.contenu} target="_blank" rel="noopener noreferrer" className="inline-block text-sm font-medium text-sky-700 underline">{lesson.type === 'video' ? 'Ouvrir la vidéo dans un nouvel onglet' : 'Ouvrir la ressource dans un nouvel onglet'}</a></>)}
      {(lesson.medias ?? []).map((m, i) => <MediaItem key={i} media={m} />)}
    </div>
  );
}
/** Fait une action serveur avec message de succès, rechargement et gestion d'erreur. */
const useAct = (reload: () => Promise<void> | void) => {
  const [busy, setBusy] = useState(false);
  return { busy, act: async (fn: () => Promise<unknown>, ok?: string) => { setBusy(true); try { await fn(); if (ok) toast.success(ok); await reload(); } catch (e) { fail(e); } finally { setBusy(false); } } };
};
// ───────── Briques communes (même présentation que le module CRM) ─────────
function saveText(name: string, text: string) {
  const url = URL.createObjectURL(new Blob(['\uFEFF', text], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a'); a.href = url; a.download = name; a.click(); URL.revokeObjectURL(url);
}
/** Lit un fichier .csv ou .xlsx et renvoie son contenu au format CSV (1re feuille pour Excel). */
async function fileToCsv(file: File): Promise<string> {
  if (!/\.xlsx$/i.test(file.name)) {
    if (/\.xls$/i.test(file.name)) throw new Error('Format .xls non pris en charge : enregistrez le fichier en .xlsx ou .csv');
    return file.text();
  }
  const { default: readXlsxFile } = await import('read-excel-file');
  const cell = (v: unknown) => {
    const t = v == null ? '' : v instanceof Date ? v.toISOString().slice(0, 10) : String(v);
    return /[",;\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
  };
  let rows: unknown[][];
  // `read-excel-file` échoue sur certaines cellules vides (selon l'outil qui a produit le fichier, p. ex. une chaîne vide
  // écrite comme cellule « inlineStr » sans contenu) : message clair plutôt que l'erreur technique brute de la bibliothèque.
  try { rows = await readXlsxFile(file); }
  catch { throw new Error('Fichier Excel illisible : réenregistrez-le depuis Excel (.xlsx), ou exportez-le en .csv.'); }
  return rows.map((r) => r.map(cell).join(',')).join('\r\n');
}
const exportCsv = async (api: Api, path: string, name: string, params: Record<string, string | undefined> = {}) => {
  try { saveText(`${name}-${new Date().toISOString().slice(0, 10)}.csv`, (await get<{ csv: string }>(api, path, params)).csv); } catch (e) { fail(e); }
};
/** Recherche insensible à la casse et aux accents. */
const norm = (t: string) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const matches = (q: string, ...parts: string[]) => !q.trim() || norm(parts.join(' ')).includes(norm(q.trim()));
/** Pagination côté navigateur (les listes du module sont de taille raisonnable) ; revient à la page 1 quand les filtres changent. */
function useSlice<T>(key: string, rows: T[], resetKey: unknown) {
  const { page, setPage, pageSize, setPageSize } = usePaging(key, { resetKey });
  return { rows: rows.slice((page - 1) * pageSize, page * pageSize), total: rows.length, page, setPage, pageSize, setPageSize };
}
const ImportButton = ({ busy, onFile }: { busy: boolean; onFile: (f: File) => void }) => (
  <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-black hover:bg-slate-50">
    <Upload className="h-4 w-4" />{busy ? 'Import…' : 'Importer CSV / Excel'}
    <input type="file" accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) onFile(f); }} />
  </label>
);
/** Barre de recherche + filtres au-dessus d'un tableau (Card padded={false}). */
const Toolbar = ({ value, onChange, placeholder, children }: { value: string; onChange: (v: string) => void; placeholder: string; children?: ReactNode }) => (
  <div className="flex flex-wrap items-center gap-3 border-b border-slate-100 p-4">
    <div className="relative min-w-[220px] flex-1">
      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
      <Input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} className="pl-9" />
    </div>
    {children}
  </div>
);
const ALL = (label: string) => ({ value: '', label });

/** Défilement doux (désactivé si l'utilisateur préfère moins d'animations) ; scrollIntoView fonctionne dans le conteneur défilant du back-office comme dans la page. */
const scrollToEl = (el: HTMLElement | null) => {
  if (!el) return;
  el.scrollIntoView?.({ behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
  el.focus?.({ preventScroll: true });
};
const sub = (p: Props) => p.subpath.split('/').filter(Boolean)[0] ?? '';

// ───────────────────────── Tableau de bord ─────────────────────────
function DashboardPage({ api }: Props) {
  const d = useAsync(() => get<Dash>(api, '/dashboard'), [api]);
  if (d.error) return <ErrorState message={d.error} onRetry={d.reload} />;
  if (!d.data) return <PageSkeleton />;
  const x = d.data;
  return (
    <div className="space-y-6">
      <PageHeader title="Formation — Tableau de bord" description="Inscriptions, achèvement, résultats aux quiz et apprenants inactifs par cours." />
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
        <StatCard label="Cours publiés" value={`${x.global.publies} / ${x.global.cours}`} icon={BookOpen} tone="sky" />
        <StatCard label="Inscriptions" value={x.global.inscriptions} icon={Users} />
        <StatCard label="Taux d’achèvement" value={`${x.global.tauxAchevement} %`} icon={Check} tone="sky" />
        <StatCard label="Certificats délivrés" value={x.global.certificats} icon={Award} />
        <StatCard label="Apprenants inactifs" value={x.global.inactifs} icon={Users} tone={x.global.inactifs ? 'amber' : 'sky'} />
      </div>
      <Card padded={false}>
        {!x.parCours.length ? <EmptyState icon={BookOpen} title="Aucun cours" description="Créez votre premier cours dans la page « Cours »." /> : (
          <Table>
            <thead><tr><Th>Cours</Th><Th>Statut</Th><Th>Inscrits</Th><Th>Terminés</Th><Th>Score moyen</Th><Th>Inactifs</Th></tr></thead>
            <tbody>{x.parCours.map((c) => (
              <tr key={c.id}>
                <Td><p className="font-medium text-slate-900">{c.titre}</p></Td>
                <Td><Pill tone={STATUT[c.statut][1]}>{STATUT[c.statut][0]}</Pill></Td>
                <Td>{c.inscrits}</Td><Td>{c.termines}</Td>
                <Td>{c.scoreMoyen === null ? '—' : `${c.scoreMoyen} %`}</Td>
                <Td>{c.inactifs ? <Pill tone="amber">{c.inactifs}</Pill> : '0'}</Td>
              </tr>))}</tbody>
          </Table>)}
      </Card>
      {x.parCours.some((c) => c.inscrits > 0) && (
        <Card className="space-y-3">
          <h3 className="font-semibold text-slate-900">Achèvement par cours</h3>
          {x.parCours.filter((c) => c.inscrits > 0).map((c) => (
            <div key={c.id} className="flex items-center gap-3 text-sm">
              <span className="w-40 shrink-0 truncate text-slate-700">{c.titre}</span>
              <div className="h-3 flex-1 overflow-hidden rounded-full bg-slate-100"><div className="h-full rounded-full bg-slate-700" style={{ width: `${c.tauxAchevement}%` }} /></div>
              <span className="w-12 text-right tabular-nums text-slate-600">{c.tauxAchevement} %</span>
            </div>))}
          <p className="text-xs text-slate-500">Inactif = inscrit, cours non terminé et aucune activité depuis 14 jours.</p>
        </Card>)}
    </div>
  );
}

// ───────────────────────── Cours (liste + éditeur) ─────────────────────────
function CoursPage(props: Props) {
  const id = sub(props);
  if (id === 'nouveau') return <NewCourse {...props} />;
  return id ? <CourseEditor {...props} id={id} /> : <CourseList {...props} />;
}

function CourseList({ api, navigate }: Props) {
  const list = useAsync(() => get<CourseRow[]>(api, '/cours'), [api]);
  const [q, setQ] = useState(''); const [statut, setStatut] = useState(''); const [niveau, setNiveau] = useState('');
  const rows = (list.data ?? []).filter((c) => (!statut || c.statut === statut) && (!niveau || c.niveau === niveau) && matches(q, c.titre, c.description, c.instructeurNom));
  const pg = useSlice('lms-cours', rows, { q, statut, niveau });
  return (
    <div className="space-y-4">
      <PageHeader title="Cours" description="Créez et publiez vos cours : chapitres, leçons (vidéo, PDF, Word, PowerPoint) et quiz obligatoires." actions={
        <div className="flex flex-wrap gap-2">
          <Button icon={Download} onClick={() => void exportCsv(api, '/inscriptions/export', 'suivi-formations')}>Exporter le suivi</Button>
          <Button icon={Plus} onClick={() => navigate('/nouveau')}>Nouveau cours</Button>
        </div>} />
      <Card padded={false}>
        <Toolbar value={q} onChange={setQ} placeholder="Titre, description ou formateur…">
          <Select value={statut} onChange={setStatut} className="w-40" options={[ALL('Tous les statuts'), ...Object.entries(STATUT).map(([value, [label]]) => ({ value, label }))]} />
          <Select value={niveau} onChange={setNiveau} className="w-44" options={[ALL('Tous les niveaux'), ...LEVELS]} />
        </Toolbar>
        {list.error ? <div className="p-4"><ErrorState message={list.error} onRetry={list.reload} /></div>
          : !list.data ? <PageSkeleton />
          : !pg.total ? <EmptyState icon={BookOpen} title="Aucun cours" description={list.data.length ? 'Aucun cours ne correspond à ces filtres.' : 'Créez votre premier cours pour commencer.'} />
          : (<>
            <Table>
              <thead><tr><Th>Cours</Th><Th>Niveau</Th><Th>Statut</Th><Th>Leçons</Th><Th>Durée</Th><Th>Inscrits</Th><Th>Créé le</Th></tr></thead>
              <tbody>{pg.rows.map((c) => (
                <tr key={c.id} className={c.peutGerer ? 'cursor-pointer hover:bg-slate-50/70' : ''} onClick={c.peutGerer ? () => navigate(`/${c.id}`) : undefined}>
                  <Td><p className="font-medium text-slate-900">{c.titre}</p><p className="truncate text-xs text-slate-500">{c.instructeurNom}</p></Td>
                  <Td><Badge>{NIVEAU[c.niveau]}</Badge></Td>
                  <Td><Pill tone={STATUT[c.statut][1]}>{STATUT[c.statut][0]}</Pill></Td>
                  <Td>{c.nbLecons}</Td><Td>{hhmm(c.dureeMin)}</Td><Td>{c.inscrits ?? '—'}</Td><Td>{fmtDate(c.createdAt)}</Td>
                </tr>))}</tbody>
            </Table>
            <Pagination page={pg.page} pageSize={pg.pageSize} total={pg.total} onPage={pg.setPage} onPageSize={pg.setPageSize} noun="cours" />
          </>)}
      </Card>
    </div>
  );
}

/** `manual` : le formateur a choisi le type lui-même (on ne le devine plus d'après l'adresse) ; retiré avant l'envoi. */
interface LessonDraft { titre: string; type: string; contenu: string; fichier?: FileMeta | null; dureeMin: string; medias: (Media & { manual?: boolean })[] }
/** Aperçu d'une leçon tel que l'apprenant la verra (même rendu que le lecteur) ; jamais enregistré, jamais compté dans la progression. */
function LessonPreview({ lesson }: { lesson: Lecon }) {
  return (
    <div className="space-y-3 rounded-lg border border-sky-200 bg-sky-50/40 p-3">
      <p className="text-xs font-medium uppercase tracking-wide text-sky-800">Aperçu — tel que l’apprenant le voit</p>
      <h4 className="text-base font-semibold text-slate-900">{lesson.titre}</h4>
      <LessonBody lesson={lesson} />
      {lesson.type === 'texte' && !lesson.contenu && !(lesson.medias ?? []).length ? <p className="text-sm text-slate-500">Cette leçon n’a pas encore de contenu.</p> : null}
    </div>
  );
}
/** Contenu principal d'une leçon : un fichier d'un seul type, choisi à l'avance (plus de texte, d'adresse vidéo ni de lien comme contenu principal). */
type MainKind = 'video' | 'pdf' | 'docx' | 'pptx';
const MAIN_KINDS: Record<MainKind, { label: string; exts: string[]; max: string; word: string }> = {
  video: { label: 'Vidéo (MP4, MOV, WebM)', exts: ['mp4', 'mov', 'webm'], max: '100 Mo', word: 'une vidéo' },
  pdf: { label: 'PDF', exts: ['pdf'], max: '25 Mo', word: 'un PDF' },
  docx: { label: 'Word (.docx)', exts: ['docx'], max: '15 Mo', word: 'un document Word' },
  pptx: { label: 'PowerPoint (.pptx)', exts: ['pptx'], max: '25 Mo', word: 'une présentation PowerPoint' },
};
const LEGACY_TYPE: Record<string, string> = { texte: 'Texte (ancienne leçon)', video: 'Vidéo par adresse (ancienne leçon)', lien: 'Lien externe (ancienne leçon)' };
const emptyLesson: LessonDraft = { titre: '', type: 'fichier', contenu: '', dureeMin: '5', medias: [] };
function LessonForm({ courseId, api, initial, typeLocked, onSave, onCancel, busy }: { courseId: string; api: Api; initial: LessonDraft; typeLocked?: boolean; onSave: (l: LessonDraft) => void; onCancel: () => void; busy: boolean }) {
  const [l, setL] = useState(initial);
  const [sending, setSending] = useState<{ nom: string; pct: number } | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const mainPicker = useRef<HTMLInputElement>(null);
  const [mainSending, setMainSending] = useState<{ nom: string; pct: number } | null>(null);
  const [preview, setPreview] = useState(false);
  const [fk, setFk] = useState<MainKind>((initial.fichier?.kind && initial.fichier.kind in MAIN_KINDS ? initial.fichier.kind : 'video') as MainKind);
  const K = MAIN_KINDS[fk];
  const uploadApi = { init: (b: { courseId: string; nom: string; taille: number; mime: string }) => post<FileMeta & { chunkBytes: number }>(api, '/fichier/init', b), chunk: (b: { id: string; index: number; data: string }) => post(api, '/fichier/chunk', b), finish: (b: { id: string }) => post<FileMeta>(api, '/fichier/finish', b) };
  /** Téléverse le contenu principal de la leçon : un PDF, un Word (.docx) ou une vidéo (mp4, mov, webm), jamais un autre format. */
  const sendMain = async (file: File) => {
    if (!K.exts.includes((/\.([A-Za-z0-9]+)$/.exec(file.name)?.[1] ?? '').toLowerCase())) { fail(new Error(`Ce type de leçon attend ${K.word} (${K.exts.map((e) => `.${e}`).join(', ')}). Changez le type du contenu principal pour envoyer un autre format.`)); if (mainPicker.current) mainPicker.current.value = ''; return; }
    setMainSending({ nom: file.name, pct: 0 });
    try {
      const meta = await uploadFile(uploadApi, courseId, file, (pct) => setMainSending({ nom: file.name, pct }));
      setL((cur) => ({ ...cur, contenu: meta.id, fichier: meta, titre: cur.titre.trim() ? cur.titre : file.name.replace(/\.[^.]+$/, '') }));
      toast.success('Fichier téléversé et vérifié');
    } catch (e) { fail(e); } finally { setMainSending(null); if (mainPicker.current) mainPicker.current.value = ''; }
  };
  /** Téléverse un fichier (vidéo, PDF, DOCX, image) puis l'ajoute comme média de la leçon. */
  const send = async (file: File) => {
    setSending({ nom: file.name, pct: 0 });
    try {
      const meta = await uploadFile(uploadApi, courseId, file, (pct) => setSending({ nom: file.name, pct }));
      setL((cur) => ({ ...cur, medias: [...cur.medias, { type: 'fichier', titre: file.name.replace(/\.[^.]+$/, ''), url: '', fichierId: meta.id, fichier: meta }] }));
      toast.success('Fichier téléversé et vérifié');
    } catch (e) { fail(e); } finally { setSending(null); if (picker.current) picker.current.value = ''; }
  };
  const setMedia = (i: number, patch: Partial<Media>) => setL({ ...l, medias: l.medias.map((m, j) => {
    if (j !== i) return m;
    const next = { ...m, ...patch, ...(patch.type ? { manual: true } : {}) };
    return patch.url !== undefined && !next.manual ? { ...next, type: guessMediaType(patch.url) } : next;
  }) });
  const move = (i: number, d: -1 | 1) => { const next = [...l.medias]; [next[i], next[i + d]] = [next[i + d], next[i]]; setL({ ...l, medias: next }); };
  // Les lignes de média laissées sans adresse sont ignorées à l'enregistrement.
  const medias = l.medias.filter((m) => m.url.trim() || m.fichierId).map(({ type, titre, url, fichierId }) => ({ type, titre, url, ...(fichierId ? { fichierId } : {}) }));
  const textOptional = l.type === 'texte' && medias.length > 0; // une leçon peut n'être composée que de médias
  return (
    <div className="space-y-3 rounded-lg border border-slate-200 p-3">
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Titre de la leçon *"><Input value={l.titre} onChange={(e) => setL({ ...l, titre: e.target.value })} /></Field>
        <Field label="Type du contenu principal"><Select value={l.type === 'fichier' ? fk : l.type} onChange={(v) => { if (typeLocked || !(v in MAIN_KINDS)) return; setFk(v as MainKind); setL({ ...l, type: 'fichier', contenu: '', fichier: null }); }} options={[...(Object.keys(MAIN_KINDS) as MainKind[]).map((k) => ({ value: k, label: MAIN_KINDS[k].label })), ...(l.type !== 'fichier' ? [{ value: l.type, label: LEGACY_TYPE[l.type] ?? l.type }] : [])]} /></Field>
        <Field label="Durée (min)"><Input type="number" value={l.dureeMin} onChange={(e) => setL({ ...l, dureeMin: e.target.value })} /></Field>
      </div>
      {l.type === 'fichier' ? (
        <div className="space-y-2">
          <p className="text-sm font-medium text-slate-700">{K.label} *</p>
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-dashed border-slate-300 p-3">
            <Button icon={Upload} loading={!!mainSending} onClick={() => mainPicker.current?.click()}>{mainSending ? `Envoi de ${mainSending.nom} (${mainSending.pct} %)` : l.fichier ? 'Remplacer le fichier' : `Téléverser ${K.word}`}</Button>
            <input ref={mainPicker} type="file" accept={K.exts.map((e) => `.${e}`).join(',')} className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) void sendMain(f); }} />
            <span className="min-w-0 truncate text-sm text-slate-600">{l.fichier ? `${l.fichier.nom} (${mo(l.fichier.taille)})` : 'Aucun fichier pour le moment'}</span>
            {mainSending ? <div className="w-full space-y-1"><Bar pct={mainSending.pct} /><p className="text-xs text-slate-500">Envoi en cours… ne fermez pas la page ({mainSending.pct} %)</p></div> : null}
          </div>
          <p className="text-xs text-slate-500">Formats acceptés : {K.exts.map((e) => `.${e}`).join(', ')} · {K.max} maximum. Le contenu est vérifié à la fin de l’envoi.</p>
        </div>
      ) : (
        <Field label={l.type === 'texte' ? (textOptional ? 'Texte (facultatif quand la leçon a des médias)' : 'Contenu *') : 'Adresse https:// *'}>
          {l.type === 'texte' ? <textarea className={field} rows={5} value={l.contenu} onChange={(e) => setL({ ...l, contenu: e.target.value })} /> : <Input placeholder="https://…" value={l.contenu} onChange={(e) => setL({ ...l, contenu: e.target.value })} />}
        </Field>)}
      <div className="space-y-2">
        <p className="text-sm font-medium text-slate-700">Médias complémentaires <span className="font-normal text-slate-500">({l.medias.length} / {MEDIA_MAX})</span></p>
        {l.medias.length === 0 ? <p className="text-xs text-slate-500">Ajoutez autant de vidéos, d’images, de documents ou de liens que nécessaire : ils s’affichent à la suite du contenu, dans l’ordre ci-dessous.</p> : null}
        {l.medias.map((m, i) => (
          <div key={i} className="space-y-2 rounded-lg border border-slate-100 p-2">
            {m.type === 'fichier' ? (
              <div className="grid gap-2 sm:grid-cols-[1fr_1.5fr]">
                <Input placeholder="Titre (facultatif)" value={m.titre} onChange={(e) => setMedia(i, { titre: e.target.value })} />
                <p className="self-center truncate text-sm text-slate-600">Fichier téléversé : {m.fichier ? `${m.fichier.nom} (${mo(m.fichier.taille)})` : 'enregistré'}</p>
              </div>
            ) : (
            <div className="grid gap-2 sm:grid-cols-[10rem_1fr_1.5fr]">
              <Select value={m.type} onChange={(v) => setMedia(i, { type: v as MediaType })} options={MEDIA_OPTIONS} />
              <Input placeholder="Titre (facultatif)" value={m.titre} onChange={(e) => setMedia(i, { titre: e.target.value })} />
              <Input placeholder="https://…" value={m.url} onChange={(e) => setMedia(i, { url: e.target.value })} />
            </div>)}
            <div className="flex flex-wrap justify-end gap-2">
              <Button icon={ArrowUp} disabled={i === 0} onClick={() => move(i, -1)}>Monter</Button>
              <Button icon={ArrowDown} disabled={i === l.medias.length - 1} onClick={() => move(i, 1)}>Descendre</Button>
              <Button icon={X} onClick={() => setL({ ...l, medias: l.medias.filter((_, j) => j !== i) })}>Retirer</Button>
            </div>
          </div>))}
        <div className="flex flex-wrap items-center gap-2">
          <Button icon={Plus} disabled={l.medias.length >= MEDIA_MAX} onClick={() => setL({ ...l, medias: [...l.medias, { type: 'video', titre: '', url: '' }] })}>Ajouter un lien</Button>
          <Button icon={Upload} loading={!!sending} disabled={l.medias.length >= MEDIA_MAX} onClick={() => picker.current?.click()}>{sending ? `Envoi de ${sending.nom} (${sending.pct} %)` : 'Téléverser un fichier'}</Button>
          <input ref={picker} type="file" accept={ACCEPT} className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) void send(f); }} />
        </div>
        {sending ? <div className="space-y-1"><Bar pct={sending.pct} /><p className="text-xs text-slate-500">Envoi de {sending.nom}… ne fermez pas la page ({sending.pct} %)</p></div> : null}
        <p className="text-xs text-slate-500">Fichiers acceptés : vidéo MP4/MOV/WebM (100 Mo), PDF (25 Mo), Word .docx (15 Mo), images PNG/JPG/GIF/WebP (5 Mo). Le contenu est vérifié à la fin de l’envoi.</p>
      </div>
      {preview ? <LessonPreview lesson={{ id: 'brouillon', titre: l.titre || 'Sans titre', type: l.type as Lecon['type'], contenu: l.contenu, fichier: l.fichier, medias, dureeMin: Number(l.dureeMin) || 0 }} /> : null}
      <div className="flex flex-wrap justify-end gap-2"><Button icon={Eye} onClick={() => setPreview(!preview)}>{preview ? 'Masquer l’aperçu' : 'Aperçu'}</Button><Button onClick={onCancel}>Annuler</Button><Button loading={busy || !!mainSending || !!sending} disabled={!l.titre.trim() || (!l.contenu.trim() && !textOptional)} onClick={() => { const { fichier: _f, ...rest } = l; onSave({ ...rest, medias }); }}>Enregistrer la leçon</Button></div>
    </div>
  );
}

function QuestionForm({ quizId, api, onDone }: { quizId: string; api: Api; onDone: () => void }) {
  const [q, setQ] = useState({ enonce: '', choix: ['', ''], bonnes: [] as number[] });
  const [busy, setBusy] = useState(false);
  const toggle = (i: number) => setQ({ ...q, bonnes: q.bonnes.includes(i) ? q.bonnes.filter((x) => x !== i) : [...q.bonnes, i] });
  const submit = async () => {
    setBusy(true);
    try { await post(api, '/question/save', { quizId, enonce: q.enonce, choix: q.choix, bonnes: q.bonnes }); toast.success('Question ajoutée'); setQ({ enonce: '', choix: ['', ''], bonnes: [] }); onDone(); }
    catch (e) { fail(e); } finally { setBusy(false); }
  };
  return (
    <div className="space-y-3 rounded-lg border border-slate-200 p-3">
      <Field label="Énoncé de la question"><Input value={q.enonce} onChange={(e) => setQ({ ...q, enonce: e.target.value })} /></Field>
      <p className="text-sm font-medium text-slate-700">Choix (cochez la ou les bonnes réponses)</p>
      {q.choix.map((c, i) => (
        <div key={i} className="flex items-center gap-2">
          <input type="checkbox" className="h-4 w-4" checked={q.bonnes.includes(i)} onChange={() => toggle(i)} aria-label={`Choix ${i + 1} correct`} />
          <Input value={c} placeholder={`Choix ${i + 1}`} onChange={(e) => setQ({ ...q, choix: q.choix.map((x, j) => (j === i ? e.target.value : x)) })} />
          <Button icon={X} disabled={q.choix.length <= 2} onClick={() => setQ({ ...q, choix: q.choix.filter((_, j) => j !== i), bonnes: q.bonnes.filter((b) => b !== i).map((b) => (b > i ? b - 1 : b)) })}>Retirer</Button>
        </div>))}
      <div className="flex flex-wrap justify-between gap-2">
        <Button icon={Plus} disabled={q.choix.length >= 6} onClick={() => setQ({ ...q, choix: [...q.choix, ''] })}>Ajouter un choix</Button>
        <Button loading={busy} disabled={!q.enonce.trim() || q.choix.some((c) => !c.trim()) || !q.bonnes.length} onClick={() => void submit()}>Ajouter la question</Button>
      </div>
    </div>
  );
}

/** Éditeur d'un quiz : celui d'un chapitre (`chapterId`) ou le quiz final du cours. Seuil de réussite 70 % par défaut. */
function QuizEditor({ api, courseId, chapterId, quiz, defaultTitre, onChange, archive }: { api: Api; courseId: string; chapterId?: string; quiz: Quiz | null; defaultTitre: string; onChange: () => void; archive: (path: string, what: string, id: string) => Promise<void> }) {
  const { busy, act } = useAct(onChange);
  const [f, setF] = useState<{ titre: string; seuil: string; tentativesMax: string } | null>(null);
  const v = f ?? { titre: quiz?.titre ?? defaultTitre, seuil: String(quiz?.seuil ?? 70), tentativesMax: String(quiz?.tentativesMax ?? 3) };
  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Titre"><Input value={v.titre} onChange={(e) => setF({ ...v, titre: e.target.value })} /></Field>
        <Field label="Seuil de réussite (%)"><Input type="number" value={v.seuil} onChange={(e) => setF({ ...v, seuil: e.target.value })} /></Field>
        <Field label="Tentatives max (0 = illimité)"><Input type="number" value={v.tentativesMax} onChange={(e) => setF({ ...v, tentativesMax: e.target.value })} /></Field>
      </div>
      <div className="flex justify-end"><Button loading={busy} onClick={() => void act(async () => { await post(api, '/quiz/save', { courseId, ...(chapterId ? { chapterId } : {}), ...v }); setF(null); }, 'Quiz enregistré')}>{quiz ? 'Enregistrer le quiz' : 'Créer le quiz'}</Button></div>
      {quiz && (<>
        {quiz.questions.map((q, n) => (
          <div key={q.id} className="rounded-lg border border-slate-100 p-3 text-sm">
            <div className="flex items-start justify-between gap-2"><p className="font-medium text-slate-900">{n + 1}. {q.enonce}</p><Button icon={X} onClick={() => void archive('/question/archive', 'cette question', q.id)}>Archiver</Button></div>
            <ul className="mt-1 space-y-0.5">{q.choix.map((c, i) => <li key={i} className={q.bonnes?.includes(i) ? 'font-medium text-emerald-700' : 'text-slate-600'}>{q.bonnes?.includes(i) ? '✓' : '○'} {c}</li>)}</ul>
          </div>))}
        <QuestionForm quizId={quiz.id} api={api} onDone={onChange} />
      </>)}
    </div>
  );
}

// ───────── Assistant de création de cours : une étape ne s'ouvre que lorsque TOUTES les précédentes sont terminées ─────────
const STEPS = ['Informations', 'Contenu', 'Quiz', 'Publication'] as const;
function Stepper({ current, done, blocked, onGo }: { current: number; done: boolean[]; blocked: string | null; onGo: (i: number) => void }) {
  const firstTodo = done.findIndex((x) => !x); // -1 : tout est terminé
  const unlocked = (i: number) => done.slice(0, i).every(Boolean);
  return (
    <nav aria-label="Étapes de création du cours">
      <ol className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {STEPS.map((label, i) => {
          const isCurrent = i === current, locked = !unlocked(i), stuck = !isCurrent && !locked && !!blocked;
          const reason = locked ? `Terminez d’abord l’étape ${firstTodo + 1} : ${STEPS[firstTodo]}` : stuck ? blocked! : '';
          const tone = isCurrent ? 'border-slate-900 bg-slate-900 text-white' : locked || stuck ? 'cursor-not-allowed border-slate-200 bg-slate-50 text-slate-400' : 'border-slate-200 bg-white text-slate-800 hover:bg-slate-50';
          return (
            <li key={label}>
              <button type="button" disabled={locked || stuck} aria-current={isCurrent ? 'step' : undefined} title={reason || undefined} onClick={() => onGo(i)}
                className={`flex w-full items-center gap-2 rounded-lg border px-3 py-2 text-left text-sm font-medium ${tone}`}>
                <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs ${isCurrent ? 'bg-white text-slate-900' : done[i] ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-200 text-slate-600'}`} aria-hidden="true">
                  {locked ? <Lock className="h-3.5 w-3.5" /> : done[i] && !isCurrent ? <Check className="h-4 w-4" /> : i + 1}
                </span>
                <span className="min-w-0 truncate">{label}</span>
                {locked ? <span className="sr-only"> — verrouillée. {reason}</span> : done[i] && !isCurrent ? <span className="sr-only"> — terminée</span> : null}
              </button>
            </li>);
        })}
      </ol>
    </nav>
  );
}
function StepNav({ current, canNext, reason, blocked, onGo }: { current: number; canNext: boolean; reason: string; blocked: string | null; onGo: (i: number) => void }) {
  const last = current === STEPS.length - 1;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-4">
      <Button disabled={current === 0 || !!blocked} onClick={() => onGo(current - 1)}>Précédent</Button>
      {!last && !canNext && reason ? <p role="status" className="min-w-0 flex-1 text-center text-xs text-amber-700">{reason}</p> : <span />}
      {!last ? <Button disabled={!canNext} onClick={() => onGo(current + 1)}>Suivant</Button> : <span />}
    </div>
  );
}
/** Étape 1 d'un NOUVEAU cours : les étapes suivantes restent verrouillées tant que le cours n'est pas créé. */
function NewCourse({ api, navigate }: Props) {
  const { busy, act } = useAct(() => undefined);
  const [f, setF] = useState({ titre: '', description: '', niveau: 'debutant' });
  const ok = f.titre.trim().length > 0;
  const create = () => act(async () => { const c = await post<{ id: string }>(api, '/cours/save', f); navigate(`/${c.id}`); }, 'Cours créé');
  return (
    <div className="space-y-4">
      <PageHeader title="Nouveau cours" description="Étape 1 sur 4 : décrivez le cours. Les étapes suivantes s’ouvrent quand celle-ci est terminée." actions={<Button onClick={() => navigate('')}>Annuler</Button>} />
      <Stepper current={0} done={[false, false, false, false]} blocked={null} onGo={() => undefined} />
      <Card className="space-y-3">
        <h2 className="text-base font-semibold text-slate-900">Étape 1 — Informations</h2>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Titre *"><Input value={f.titre} onChange={(e) => setF({ ...f, titre: e.target.value })} /></Field>
          <Field label="Niveau"><Select value={f.niveau} onChange={(v) => setF({ ...f, niveau: v })} options={LEVELS} /></Field>
        </div>
        <Field label="Description"><textarea className={field} rows={3} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
      </Card>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-4">
        <span />
        {!ok ? <p role="status" className="min-w-0 flex-1 text-center text-xs text-amber-700">Donnez un titre au cours pour continuer.</p> : <span />}
        <Button loading={busy} disabled={!ok} onClick={() => void create()}>Créer et continuer</Button>
      </div>
    </div>
  );
}

function CourseEditor({ api, navigate, id }: Props & { id: string }) {
  const d = useAsync(() => get<Detail>(api, '/cours/detail', { id }), [id]);
  const { busy, act } = useAct(d.reload);
  const confirm = useConfirm();
  const [info, setInfo] = useState<{ titre: string; description: string; niveau: string; meetUrl: string; meetHoraire: string; feedbackUrl: string } | null>(null);
  const [chap, setChap] = useState('');
  const [step, setStep] = useState<number | null>(null); // étape affichée (0 à 3) ; par défaut : le contenu
  const [seen, setSeen] = useState<Set<number>>(new Set()); // étapes déjà ouvertes (le quiz est facultatif : l'ouvrir suffit)
  const [lessonFor, setLessonFor] = useState<string | null>(null); // id du chapitre (ajout) ou de la leçon (édition)
  const [shown, setShown] = useState<Set<string>>(new Set()); // aperçus ouverts : id de leçon ou de chapitre
  const flip = (key: string) => setShown((s) => { const n = new Set(s); if (n.has(key)) n.delete(key); else n.add(key); return n; });
  const files = useFileApi(api);
  if (!d.data) return <Loading error={d.error} reload={d.reload} />;
  const c = d.data.course;
  const form = info ?? { titre: c.titre, description: c.description, niveau: c.niveau, meetUrl: c.meetUrl ?? '', meetHoraire: c.meetHoraire ?? '', feedbackUrl: c.feedbackUrl ?? '' };
  const setStatut = (statut: string) => act(() => post(api, '/cours/statut', { id, statut }), 'Statut mis à jour');
  const archive = async (path: string, what: string, itemId: string) => { if (await confirm({ title: `Archiver ${what} ?`, message: 'Il disparaît du cours ; les résultats déjà enregistrés sont conservés.', confirmLabel: 'Archiver', danger: true })) await act(() => post(api, path, { id: itemId }), 'Archivé'); };
  const current = step ?? 1;
  const nbLecons = d.data.chapters.reduce((n, ch) => n + ch.lessons.length, 0);
  const hasContent = nbLecons > 0;
  // Tous les quiz sont obligatoires : un quiz (avec au moins une question) par chapitre, plus un quiz final.
  const missingQuiz = [...d.data.chapters.filter((ch) => !ch.quiz?.questions.length).map((ch) => `Quiz du chapitre « ${ch.titre} »`), ...(d.data.quiz?.questions.length ? [] : ['Quiz final'])];
  const quizzesOk = hasContent && missingQuiz.length === 0;
  const seenNow = new Set([...seen, current]);
  // Une étape est « terminée » quand ses conditions sont remplies ; l'étape suivante ne s'ouvre qu'à ce moment-là.
  const done = [!info && c.titre.trim().length > 0, hasContent, hasContent && (quizzesOk || c.statut === 'publie'), c.statut === 'publie'];
  const blocked = current === 0 && info ? 'Enregistrez les informations avant de changer d’étape.' : current === 1 && lessonFor ? 'Terminez ou annulez la leçon en cours avant de changer d’étape.' : null;
  const canNext = !blocked && (current === 2 ? quizzesOk : done[current]);
  const reason = blocked ?? (current === 0 ? 'Enregistrez les informations pour passer à l’étape suivante.' : current === 1 ? 'Ajoutez au moins un chapitre avec une leçon pour passer à l’étape suivante.' : current === 2 ? 'Tous les quiz sont obligatoires : ajoutez au moins une question à chacun pour continuer.' : '');
  const go = (i: number) => { setSeen((x) => new Set(x).add(current)); setStep(i); };
  return (
    <FileCtx.Provider value={files}>
    <div className="space-y-4">
      <PageHeader title={c.titre} description={`${NIVEAU[c.niveau]} · ${c.instructeurNom}`} actions={<div className="flex flex-wrap items-center gap-2">
        <Pill tone={STATUT[c.statut][1]}>{STATUT[c.statut][0]}</Pill>
        <Button onClick={() => navigate('')}>Retour</Button></div>} />
      <Stepper current={current} done={done} blocked={blocked} onGo={go} />

      {current === 0 ? (
        <>
          <h2 className="text-base font-semibold text-slate-900">Étape 1 — Informations</h2>
      <Card className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Titre"><Input value={form.titre} onChange={(e) => setInfo({ ...form, titre: e.target.value })} /></Field>
          <Field label="Niveau"><Select value={form.niveau} onChange={(v) => setInfo({ ...form, niveau: v })} options={LEVELS} /></Field>
        </div>
        <Field label="Description"><textarea className={field} rows={2} value={form.description} onChange={(e) => setInfo({ ...form, description: e.target.value })} /></Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Lien Google Meet (séances en direct)"><Input type="url" inputMode="url" placeholder="https://meet.google.com/abc-defg-hij" value={form.meetUrl} onChange={(e) => setInfo({ ...form, meetUrl: e.target.value })} /></Field>
          <Field label="Jours et heure des séances"><Input placeholder="Chaque mardi, 18 h (heure de Tunis)" value={form.meetHoraire} onChange={(e) => setInfo({ ...form, meetHoraire: e.target.value })} /></Field>
        </div>
        <Field label="Formulaire d’avis des apprenants (facultatif)"><Input type="url" inputMode="url" placeholder="https://forms.gle/…" value={form.feedbackUrl} onChange={(e) => setInfo({ ...form, feedbackUrl: e.target.value })} /></Field>
        <p className="text-xs text-slate-500">Le lien Meet et le formulaire d’avis ne sont visibles que par les inscrits ; l’horaire est visible de tous.</p>
        <div className="flex justify-end"><Button loading={busy} disabled={!info} onClick={() => void act(async () => { await post(api, '/cours/save', { id, ...form }); setInfo(null); }, 'Cours enregistré')}>Enregistrer</Button></div>
      </Card>
        </>) : null}

      {current === 1 ? (
        <>
          <h2 className="text-base font-semibold text-slate-900">Étape 2 — Contenu</h2>
          <p className="text-sm text-slate-600">Ajoutez au moins un chapitre avec une leçon. Les quiz se préparent à l’étape suivante.</p>
      {d.data.chapters.map((ch) => (
        <Card key={ch.id} className="space-y-3">
          <div className="flex items-center justify-between gap-2"><h3 className="font-semibold text-slate-900">{ch.titre}</h3><span className="flex gap-2"><Button icon={shown.has(ch.id) ? EyeOff : Eye} disabled={!ch.lessons.length} onClick={() => flip(ch.id)}>{shown.has(ch.id) ? 'Masquer l’aperçu' : 'Aperçu du chapitre'}</Button><Button icon={X} onClick={() => void archive('/chapitre/archive', 'ce chapitre', ch.id)}>Archiver</Button></span></div>
          {shown.has(ch.id) ? (
            <div className="space-y-3 rounded-lg border border-sky-200 bg-sky-50/40 p-3">
              <p className="text-xs font-medium uppercase tracking-wide text-sky-800">Aperçu du chapitre — {ch.lessons.length} leçon{ch.lessons.length > 1 ? 's' : ''}, dans l’ordre de l’apprenant</p>
              {ch.lessons.map((l, n) => <div key={l.id} className="space-y-2 rounded-lg border border-slate-200 bg-white p-3"><h4 className="text-base font-semibold text-slate-900">{n + 1}. {l.titre} <span className="text-sm font-normal text-slate-500">· {hhmm(l.dureeMin)}</span></h4><LessonBody lesson={l} /></div>)}
              {ch.quiz?.questions.length ? <p className="text-sm text-slate-600">Quiz du chapitre : « {ch.quiz.titre} » — {ch.quiz.questions.length} question(s), seuil {ch.quiz.seuil} %.</p> : null}
            </div>) : null}
          {ch.lessons.map((l) => lessonFor === l.id ? (
            <LessonForm key={l.id} courseId={id} api={api} typeLocked busy={busy} initial={{ titre: l.titre, type: l.type, contenu: l.contenu, fichier: l.fichier ?? null, dureeMin: String(l.dureeMin), medias: (l.medias ?? []).map((m) => ({ ...m, manual: true })) }} onCancel={() => setLessonFor(null)}
              onSave={(v) => void act(async () => { await post(api, '/lecon/save', { id: l.id, titre: v.titre, contenu: v.contenu, medias: v.medias, dureeMin: v.dureeMin }); setLessonFor(null); }, 'Leçon enregistrée')} />
          ) : (
            <div key={l.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-100 px-3 py-2 text-sm">
              <span><span className="font-medium text-slate-900">{l.titre}</span> <Pill>{l.type === 'texte' ? 'Texte' : l.type === 'video' ? 'Vidéo' : l.type === 'fichier' ? (l.fichier ? (l.fichier.kind === 'pdf' ? 'PDF' : l.fichier.kind === 'video' ? 'Vidéo' : 'Word') : 'Fichier') : 'Lien'}</Pill>{(l.medias ?? []).length ? <> <Pill tone="green">+ {(l.medias ?? []).length} média{(l.medias ?? []).length > 1 ? 's' : ''}</Pill></> : null} <span className="text-slate-500">{hhmm(l.dureeMin)}</span></span>
              <span className="flex gap-2"><Button icon={shown.has(l.id) ? EyeOff : Eye} onClick={() => flip(l.id)}>{shown.has(l.id) ? 'Masquer' : 'Aperçu'}</Button><Button onClick={() => setLessonFor(l.id)}>Modifier</Button><Button icon={X} onClick={() => void archive('/lecon/archive', 'cette leçon', l.id)}>Archiver</Button></span>
              {shown.has(l.id) ? <div className="w-full"><LessonPreview lesson={l} /></div> : null}
            </div>))}
          {lessonFor === `new-${ch.id}` ? (
            <LessonForm courseId={id} api={api} busy={busy} initial={emptyLesson} onCancel={() => setLessonFor(null)} onSave={(v) => void act(async () => { await post(api, '/lecon/save', { courseId: id, chapterId: ch.id, ...v }); setLessonFor(null); }, 'Leçon ajoutée')} />
          ) : <Button icon={Plus} onClick={() => setLessonFor(`new-${ch.id}`)}>Ajouter une leçon</Button>}
        </Card>))}
      <Card className="flex flex-wrap items-end gap-2">
        <div className="min-w-0 flex-1"><Field label="Nouveau chapitre"><Input value={chap} placeholder="Titre du chapitre" onChange={(e) => setChap(e.target.value)} /></Field></div>
        <Button icon={Plus} loading={busy} disabled={!chap.trim()} onClick={() => void act(async () => { await post(api, '/chapitre/save', { courseId: id, titre: chap }); setChap(''); }, 'Chapitre ajouté')}>Ajouter</Button>
      </Card>
        </>) : null}

      {current === 2 ? (
        <>
          <h2 className="text-base font-semibold text-slate-900">Étape 3 — Quiz <span className="text-sm font-normal text-red-700">(obligatoires)</span></h2>
          <p className="text-sm text-slate-600">Chaque chapitre a son quiz et le cours a un quiz final : tous sont obligatoires, avec au moins une question chacun. L’apprenant doit les réussir tous pour obtenir le certificat.</p>
          {missingQuiz.length ? <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900"><p className="font-medium">Il reste à compléter :</p><ul className="ml-5 list-disc">{missingQuiz.map((m) => <li key={m}>{m}</li>)}</ul></div> : <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800"><Check className="h-4 w-4" aria-hidden="true" />Tous les quiz sont prêts.</div>}
          {d.data.chapters.map((ch) => (
            <Card key={ch.id} className="space-y-3">
              <h3 className="font-semibold text-slate-900">{ch.titre}</h3>
          <details className="rounded-lg border border-slate-200 p-3" open={!ch.quiz?.questions.length}>
            <summary className="cursor-pointer text-sm font-medium text-slate-800">Quiz du chapitre <span className="text-red-700">(obligatoire)</span> {ch.quiz?.questions.length ? `· ${ch.quiz.questions.length} question(s)` : '· à compléter'}</summary>
            <p className="mb-3 mt-1 text-xs text-slate-500">Débloqué quand l’apprenant a terminé les leçons de ce chapitre. Il doit l’atteindre au seuil pour obtenir le certificat.</p>
            <QuizEditor api={api} courseId={id} chapterId={ch.id} quiz={ch.quiz} defaultTitre={`Quiz — ${ch.titre}`} onChange={() => void d.reload()} archive={archive} />
          </details>
            </Card>))}
          <Card className="space-y-3">
            <h3 className="font-semibold text-slate-900">Quiz final <span className="text-sm font-normal text-red-700">(obligatoire)</span></h3>
            <p className="text-xs text-slate-500">Débloqué après toutes les leçons et tous les quiz de chapitre réussis. Le certificat est délivré quand chaque quiz (chapitres + final) atteint son seuil — 70 % par défaut.</p>
            <QuizEditor api={api} courseId={id} quiz={d.data.quiz} defaultTitre="Quiz final" onChange={() => void d.reload()} archive={archive} />
          </Card>
        </>) : null}

      {current === 3 ? (
        <>
          <h2 className="text-base font-semibold text-slate-900">Étape 4 — Publication</h2>
          <Card className="space-y-4">
            <ul className="space-y-1.5 text-sm text-slate-800">
              <li className="flex items-center gap-2"><Check className="h-4 w-4 text-emerald-600" aria-hidden="true" />Informations enregistrées : « {c.titre} » ({NIVEAU[c.niveau]})</li>
              <li className="flex items-center gap-2"><Check className="h-4 w-4 text-emerald-600" aria-hidden="true" />Contenu : {d.data.chapters.length} chapitre{d.data.chapters.length > 1 ? 's' : ''}, {nbLecons} leçon{nbLecons > 1 ? 's' : ''}</li>
              <li className="flex items-center gap-2">{quizzesOk ? <Check className="h-4 w-4 text-emerald-600" aria-hidden="true" /> : <X className="h-4 w-4 text-red-600" aria-hidden="true" />}Quiz obligatoires : {quizzesOk ? 'tous prêts (un par chapitre + le quiz final)' : `il manque ${missingQuiz.join(', ')}`}</li>
            </ul>
            <div className="flex flex-wrap items-center gap-2">
              <Pill tone={STATUT[c.statut][1]}>{STATUT[c.statut][0]}</Pill>
              {c.statut !== 'publie' ? <Button loading={busy} disabled={!quizzesOk} onClick={() => void setStatut('publie')}>Publier le cours</Button> : <Button loading={busy} onClick={() => void setStatut('archive')}>Archiver le cours</Button>}
            </div>
            <p className="text-xs text-slate-500">Un cours publié devient visible dans le catalogue ; les inscriptions s’ouvrent. Vous pouvez revenir aux étapes précédentes à tout moment.</p>
          </Card>
        </>) : null}

      <StepNav current={current} canNext={canNext} reason={reason} blocked={blocked} onGo={go} />
    </div>
    </FileCtx.Provider>
  );
}

// ───────────────────────── Mon apprentissage (catalogue + lecteur + quiz) ─────────────────────────
function ApprentissagePage(props: Props) {
  const id = sub(props);
  return id ? <Player {...props} id={id} /> : <Catalogue {...props} />;
}

function Catalogue({ api, navigate }: Props) {
  const list = useAsync(() => get<CourseRow[]>(api, '/cours'), [api]);
  const { busy, act } = useAct(list.reload);
  if (!list.data) return <Loading error={list.error} reload={list.reload} />;
  const mine = list.data.filter((c) => c.inscription);
  const open = list.data.filter((c) => !c.inscription && c.statut === 'publie');
  return (
    <div className="space-y-4">
      <PageHeader title="Mon apprentissage" description="Suivez vos cours, validez les leçons, passez les quiz et téléchargez vos certificats." />
      <h2 className="text-base font-semibold text-slate-900">Mes formations</h2>
      {!mine.length ? <Card><EmptyState icon={GraduationCap} title="Aucune inscription" description="Inscrivez-vous à un cours ci-dessous." /></Card> : (
        <div className="grid gap-3 sm:grid-cols-2">{mine.map((c) => (
          <Card key={c.id} className="space-y-2">
            <div className="flex items-start justify-between gap-2"><h3 className="font-semibold text-slate-900">{c.titre}</h3>{c.inscription!.termine ? <Pill tone="green">Terminé</Pill> : <Pill tone="amber">En cours</Pill>}</div>
            <Bar pct={c.inscription!.pourcent} />
            <p className="text-xs text-slate-500">{c.inscription!.faites} / {c.inscription!.total} leçons · {c.inscription!.pourcent} %</p>
            <div className="flex flex-wrap gap-2"><Button onClick={() => navigate(`/${c.id}`)}>{c.inscription!.termine ? 'Revoir' : 'Continuer'}</Button>
              {c.inscription!.certificatId ? <Button icon={Download} onClick={() => void download(api, c.inscription!.certificatId!)}>Certificat</Button> : null}</div>
          </Card>))}</div>)}
      <h2 className="text-base font-semibold text-slate-900">Cours disponibles</h2>
      {!open.length ? <p className="text-sm text-slate-500">Aucun autre cours publié pour le moment.</p> : (
        <div className="grid gap-3 sm:grid-cols-2">{open.map((c) => (
          <Card key={c.id} className="space-y-2">
            <h3 className="font-semibold text-slate-900">{c.titre}</h3>
            <p className="text-sm text-slate-600">{c.description}</p>
            <p className="text-xs text-slate-500">{NIVEAU[c.niveau]} · {c.nbLecons} leçon(s) · {hhmm(c.dureeMin)} · {c.instructeurNom}</p>
            <Button loading={busy} onClick={() => void act(() => post(api, '/inscription/add', { courseId: c.id }), 'Inscription enregistrée')}>S’inscrire</Button>
          </Card>))}</div>)}
    </div>
  );
}

/** Un quiz (de chapitre ou final) passé par l'apprenant : verrouillé tant que ses prérequis ne sont pas remplis, noté par le serveur. */
function QuizPanel({ api, quiz, etat, enrollmentId, onDone }: { api: Api; quiz: Quiz; etat: QuizEtat; enrollmentId: string; onDone: () => void }) {
  const { busy, act } = useAct(onDone);
  const resultRef = useRef<HTMLDivElement>(null);
  const [answers, setAnswers] = useState<number[][]>([]);
  const [result, setResult] = useState<{ score: number; reussi: boolean; seuil: number; tentative: number; details: { questionId: string; correct: boolean }[] } | null>(null);
  const questions = quiz.questions;
  const ans = (qi: number) => answers[qi] ?? [];
  const pick = (qi: number, ci: number, multiple: boolean) => setAnswers((prev) => { const next = [...prev]; const cur = next[qi] ?? []; next[qi] = multiple ? (cur.includes(ci) ? cur.filter((x) => x !== ci) : [...cur, ci]) : [ci]; return next; });
  const submit = () => act(async () => { setResult(await post(api, '/quiz/soumettre', { enrollmentId, quizId: quiz.id, reponses: questions.map((_, i) => ans(i)) })); setAnswers([]); }, undefined).then(() => requestAnimationFrame(() => scrollToEl(resultRef.current)));
  const lock = etat.kind === 'chapitre' ? 'Terminez les leçons de ce chapitre pour débloquer son quiz.' : 'Terminez toutes les leçons et réussissez les quiz de chapitre pour débloquer le quiz final.';
  return (
    <Card className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="text-base font-semibold text-slate-900">{quiz.titre} <Pill>{etat.kind === 'final' ? 'Quiz final' : 'Quiz de chapitre'}</Pill> <Pill tone="red">Obligatoire</Pill></h3>
        <span className="text-xs text-slate-500">Seuil {quiz.seuil} % · {etat.restantes === null ? 'tentatives illimitées' : `${etat.restantes} tentative(s) restante(s)`}{etat.meilleurScore !== null ? ` · meilleur score ${etat.meilleurScore} %` : ''}</span></div>
      {!etat.debloque ? <p className="text-sm text-slate-600">{lock}</p> : etat.reussi ? <Pill tone="green">Quiz réussi ({etat.meilleurScore} %)</Pill> : etat.restantes === 0 ? <Pill tone="red">Plus de tentative disponible : contactez votre formateur.</Pill> : (<>
        {questions.map((q, qi) => (
          <fieldset key={q.id} className="space-y-1 rounded-lg border border-slate-100 p-3 text-sm">
            <legend className="px-1 font-medium text-slate-900">{qi + 1}. {q.enonce}{q.multiple ? ' (plusieurs réponses)' : ''}</legend>
            {q.choix.map((c, ci) => (
              <label key={ci} className="flex cursor-pointer items-center gap-2 py-0.5"><input type={q.multiple ? 'checkbox' : 'radio'} name={`${quiz.id}-${q.id}`} className="h-4 w-4" checked={ans(qi).includes(ci)} onChange={() => pick(qi, ci, q.multiple)} />{c}</label>))}
          </fieldset>))}
        <div className="flex justify-end"><Button loading={busy} disabled={questions.some((_, i) => !ans(i).length)} onClick={() => void submit()}>Valider mes réponses</Button></div>
      </>)}
      {result && (
        <div ref={resultRef} tabIndex={-1} className={`scroll-mt-4 rounded-lg p-3 text-sm outline-none ${result.reussi ? 'bg-emerald-50 text-emerald-800' : 'bg-red-50 text-red-800'}`}>
          <p className="font-semibold">Score : {result.score} % — {result.reussi ? 'réussi 🎉' : `insuffisant (seuil ${result.seuil} %)`} · tentative {result.tentative}</p>
          <p className="mt-1">{questions.map((q, i) => `${i + 1}. ${result.details.find((x) => x.questionId === q.id)?.correct ? '✓' : '✗'}`).join('   ')}</p>
        </div>)}
    </Card>
  );
}

function Player({ api, navigate, id }: Props & { id: string }) {
  const d = useAsync(() => get<Detail>(api, '/cours/detail', { id }), [id]);
  const { busy, act } = useAct(d.reload);
  const [sel, setSel] = useState('');
  const panelRef = useRef<HTMLDivElement>(null), navRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const nav = navRef.current, el = nav?.querySelector<HTMLElement>('[aria-current="true"]');
    if (!nav || !el) return;
    if (el.offsetTop < nav.scrollTop || el.offsetTop + el.offsetHeight > nav.scrollTop + nav.clientHeight) nav.scrollTop = Math.max(0, el.offsetTop - nav.clientHeight / 2);
  }, [sel, d.data]);
  const files = useFileApi(api);
  if (!d.data) return <Loading error={d.error} reload={d.reload} />;
  const { course, chapters, quiz, inscription: ins } = d.data;
  const all = chapters.flatMap((c) => c.lessons);
  const cur = all.find((l) => l.id === sel) ?? all.find((l) => !ins?.leconsFaites.includes(l.id)) ?? all[0];
  const done = (lid: string) => !!ins?.leconsFaites.includes(lid);
  const quizzes = [...chapters.map((c) => c.quiz), quiz].filter((q): q is Quiz => !!q && q.questions.length > 0);
  const choose = (lid: string) => { setSel(lid); requestAnimationFrame(() => scrollToEl(panelRef.current)); };
  return (
    <FileCtx.Provider value={files}>
    <div className="space-y-4">
      <PageHeader title={course.titre} description={course.description} />
      <div className="flex flex-wrap items-center gap-2"><Button onClick={() => navigate('')}>← Mes formations</Button>
        {ins?.certificatId ? <Button icon={Download} onClick={() => void download(api, ins.certificatId!)}>Télécharger mon certificat</Button> : null}</div>
      {!ins ? (
        <Card className="space-y-2"><p className="text-sm text-slate-700">Inscrivez-vous pour accéder au contenu des leçons.</p>
          {course.statut === 'publie' ? <Button loading={busy} onClick={() => void act(() => post(api, '/inscription/add', { courseId: id }), 'Inscription enregistrée')}>S’inscrire</Button> : null}</Card>
      ) : <Card className="space-y-1"><Bar pct={ins.pourcent} /><p className="text-xs text-slate-500">{ins.faites} / {ins.total} leçons · {ins.pourcent} %{ins.termine ? ' · cours terminé 🎉' : ''}</p></Card>}
      <div className="grid gap-4 lg:grid-cols-[18rem_1fr]">
        <div ref={navRef} className="relative max-h-72 self-start overflow-y-auto overscroll-contain lg:sticky lg:top-4 lg:max-h-[calc(100vh-2rem)]"><Card className="space-y-3">{chapters.map((ch) => (
          <div key={ch.id}><p className="mb-1 text-sm font-semibold text-slate-900">{ch.titre}</p>
            <ul className="space-y-1">{ch.lessons.map((l) => (
              <li key={l.id}><button type="button" onClick={() => choose(l.id)} aria-current={cur?.id === l.id ? 'true' : undefined} className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm ${cur?.id === l.id ? 'bg-slate-100 font-medium' : 'hover:bg-slate-50'}`}>
                <span className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[10px] ${done(l.id) ? 'bg-emerald-500 text-white' : 'border border-slate-300'}`}>{done(l.id) ? '✓' : ''}</span>{l.titre}</button></li>))}</ul>
          </div>))}</Card></div>
        <div ref={panelRef} tabIndex={-1} className="scroll-mt-4 outline-none"><Card className="space-y-3">
          {!cur ? <EmptyState icon={BookOpen} title="Aucune leçon" description="Ce cours n’a pas encore de contenu." /> : (<>
            <h3 className="text-lg font-semibold text-slate-900">{cur.titre}</h3>
            {!ins ? <p className="text-sm text-slate-500">Contenu réservé aux inscrits{cur.nbMedias ? ` (${cur.nbMedias} média${cur.nbMedias > 1 ? 's' : ''} complémentaire${cur.nbMedias > 1 ? 's' : ''})` : ''}.</p> : <LessonBody lesson={cur} />}
            {ins ? (done(cur.id) ? <Pill tone="green">Leçon terminée</Pill> : <div><Button icon={Check} loading={busy} onClick={() => void act(() => post(api, '/lecon/terminer', { enrollmentId: ins.enrollmentId, lessonId: cur.id }), 'Leçon terminée')}>Marquer comme terminée</Button></div>) : null}
          </>)}
        </Card></div>
      </div>
      {ins ? quizzes.map((q) => { const etat = ins.quizzes.find((x) => x.quizId === q.id); return etat ? <QuizPanel key={q.id} api={api} quiz={q} etat={etat} enrollmentId={ins.enrollmentId} onDone={() => void d.reload()} /> : null; }) : null}
    </div>
    </FileCtx.Provider>
  );
}

// ───────────────────────── Inscriptions et suivi ─────────────────────────
function InscriptionsPage({ api }: Props) {
  const courses = useAsync(() => get<CourseRow[]>(api, '/cours'), [api]);
  const [cid, setCid] = useState('');
  const managed = (courses.data ?? []).filter((c) => c.peutGerer);
  const courseId = managed.some((c) => c.id === cid) ? cid : managed[0]?.id ?? '';
  const list = useAsync(() => (courseId ? get<Enr[]>(api, '/inscriptions', { courseId }) : Promise.resolve([] as Enr[])), [courseId]);
  const detail = useAsync(() => (courseId ? get<Detail>(api, '/cours/detail', { id: courseId }) : Promise.resolve(null)), [courseId]);
  const { busy, act } = useAct(async () => { await list.reload(); });
  const [open, setOpen] = useState('');
  const [q, setQ] = useState(''); const [etat, setEtat] = useState('');
  const [importing, setImporting] = useState(false);
  const [report, setReport] = useState<ImportReport | null>(null);
  const detailRef = useRef<HTMLDivElement>(null);
  const rows = (list.data ?? []).filter((e) => (!etat || e.statut === etat) && matches(q, e.apprenantNom, e.apprenantEmail));
  const pg = useSlice('lms-inscriptions', rows, { courseId, q, etat });
  if (!courses.data) return <Loading error={courses.error} reload={courses.reload} />;
  const cur = list.data?.find((e) => e.id === open);

  const toggle = (id: string) => { setOpen(open === id ? '' : id); if (open !== id) requestAnimationFrame(() => scrollToEl(detailRef.current)); };
  const importFile = async (file: File) => {
    setImporting(true);
    try {
      const r = await post<ImportReport>(api, '/inscriptions/import', { courseId, csv: await fileToCsv(file) });
      setReport(r);
      toast.success(`${r.created} inscrit(s), ${r.duplicates.length} doublon(s) ignoré(s), ${r.errors.length} erreur(s)`);
      await list.reload();
    } catch (e) { fail(e); } finally { setImporting(false); }
  };
  return (
    <div className="space-y-4">
      <PageHeader title="Inscriptions et suivi" description="Suivez la progression de chaque apprenant et enregistrez-la si besoin (formation présentielle). Pour inscrire quelqu’un, utilisez la page Invitations : une personne qui a déjà un compte reçoit simplement l’accès à ses nouveaux cours." actions={
        <div className="flex flex-wrap gap-2">
          {courseId ? <ImportButton busy={importing} onFile={(file) => void importFile(file)} /> : null}
          <Button icon={Download} disabled={!courseId} onClick={() => void exportCsv(api, '/inscriptions/export', 'inscriptions', { courseId })}>Exporter</Button>
        </div>} />
      {report && (
        <Card className="space-y-2">
          <div className="flex items-start justify-between gap-2">
            <h3 className="font-semibold text-slate-900">Résultat de l’import</h3>
            <Button icon={X} onClick={() => setReport(null)}>Fermer</Button>
          </div>
          <p className="text-sm text-slate-700">{report.total} ligne(s) lue(s) : <strong>{report.created}</strong> inscrit(s), {report.duplicates.length} doublon(s) ignoré(s), {report.errors.length} erreur(s).</p>
          {[...report.errors.map((e) => `Ligne ${e.line} : ${e.message}`), ...report.duplicates.map((d) => `Ligne ${d.line} : ${d.email} — ${d.reason === 'deja_inscrit' ? 'déjà inscrit' : 'en double dans le fichier'}`)].slice(0, 10).map((t) => <p key={t} className="text-xs text-slate-500">{t}</p>)}
        </Card>)}
      <Card padded={false}>
        <Toolbar value={q} onChange={setQ} placeholder="Nom ou e-mail de l’apprenant…">
          <Select value={courseId} onChange={setCid} className="w-full sm:w-64" options={managed.length ? managed.map((c) => ({ value: c.id, label: c.titre })) : [{ value: '', label: 'Aucun cours à gérer' }]} />
          <Select value={etat} onChange={setEtat} className="w-40" options={[ALL('Tous les états'), { value: 'en_cours', label: 'En cours' }, { value: 'termine', label: 'Terminé' }]} />
        </Toolbar>
        {list.error ? <div className="p-4"><ErrorState message={list.error} onRetry={list.reload} /></div>
          : !list.data ? <PageSkeleton />
          : !pg.total ? <EmptyState icon={Users} title="Aucun inscrit" description={list.data.length ? 'Aucun inscrit ne correspond à ces filtres.' : 'Inscrivez un apprenant ou importez un fichier CSV / Excel (colonnes Nom, Prénom, E-mail).'} />
          : (<>
            <Table>
              <thead><tr><Th>Apprenant</Th><Th>Progression</Th><Th>Quiz</Th><Th>État</Th><Th>Inscrit le</Th></tr></thead>
              <tbody>{pg.rows.map((e) => (
                <tr key={e.id} className={`cursor-pointer hover:bg-slate-50/70 ${open === e.id ? 'bg-slate-50' : ''}`} onClick={() => toggle(e.id)}>
                  <Td><p className="font-medium text-slate-900">{e.apprenantNom}</p><p className="truncate text-xs text-slate-500">{e.apprenantEmail || '—'}</p></Td>
                  <Td><div className="w-32"><Bar pct={e.resume.pourcent} /><span className="text-xs text-slate-500">{e.resume.faites}/{e.resume.total} leçons</span></div></Td>
                  <Td>{!e.resume.quiz.requis ? '—' : e.resume.quiz.reussi ? <Pill tone="green">{e.resume.quiz.meilleurScore} %</Pill> : e.resume.quiz.tentatives ? <Pill tone="red">{e.resume.quiz.meilleurScore} %</Pill> : <Badge>À passer</Badge>}</Td>
                  <Td>{e.statut === 'termine' ? <Pill tone="green">Terminé</Pill> : <Pill tone="amber">En cours</Pill>}</Td>
                  <Td>{fmtDate(e.inscritAt)}</Td>
                </tr>))}</tbody>
            </Table>
            <Pagination page={pg.page} pageSize={pg.pageSize} total={pg.total} onPage={pg.setPage} onPageSize={pg.setPageSize} noun="inscrits" />
          </>)}
      </Card>
      <div ref={detailRef} tabIndex={-1} className="scroll-mt-4 outline-none">
        {cur && detail.data && (
          <Card className="space-y-2">
            <h3 className="font-semibold text-slate-900">Progression de {cur.apprenantNom}</h3>
            {detail.data.chapters.map((ch) => (<div key={ch.id}><p className="text-sm font-medium text-slate-700">{ch.titre}</p>
              <ul className="mt-1 space-y-1">{ch.lessons.map((l) => { const ok = cur.resume.leconsFaites.includes(l.id); return (
                <li key={l.id} className="flex items-center justify-between gap-2 rounded-lg border border-slate-100 px-3 py-1.5 text-sm"><span>{ok ? '✓' : '○'} {l.titre}</span>
                  {ok ? <Pill tone="green">Fait</Pill> : <Button loading={busy} onClick={() => void act(() => post(api, '/lecon/terminer', { enrollmentId: cur.id, lessonId: l.id }), 'Progression enregistrée')}>Marquer fait</Button>}</li>); })}</ul></div>))}
          </Card>)}
      </div>
    </div>
  );
}


// ───────────────────────── Éditeur de l'e-mail d'invitation ─────────────────────────
const MAIL_FIELDS: [string, string][] = [['nom', 'Nom'], ['email', 'E-mail'], ['motdepasse', 'Mot de passe'], ['lien', 'Lien de connexion'], ['cours', 'Liste des cours'], ['plateforme', 'Plateforme'], ['invitepar', 'Invité par'], ['role', 'Rôle'], ['expiration', 'Jours de validité']];
const escHtml = (t: string) => t.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
/** Fichier importé → HTML : .txt devient des paragraphes ; .html : on garde le contenu de <body> (et les blocs <style> de l'en-tête). */
function fileToEmailHtml(name: string, text: string): string {
  if (/\.txt$/i.test(name)) return text.replace(/\r/g, '').split(/\n{2,}/).filter((x) => x.trim()).map((para) => `<p>${escHtml(para).replace(/\n/g, '<br>')}</p>`).join('\n');
  const doc = new DOMParser().parseFromString(text, 'text/html');
  const styles = [...doc.head.querySelectorAll('style')].map((x) => x.outerHTML).join('\n');
  return `${styles}${styles ? '\n' : ''}${doc.body.innerHTML}`.trim();
}
type MailTab = 'visuel' | 'html' | 'apercu';
/** Trois façons d'écrire le message : éditeur normal (gras, titres, listes, liens), code HTML, ou fichier importé (.html / .txt). Aperçu fidèle fourni par le serveur. */
function EmailEditor({ api, langue, role, courseIds, sujet, message, version, onChange }: { api: Api; langue: string; role: string; courseIds: string[]; sujet: string; message: string; version: number; onChange: (p: { sujet?: string; message?: string }, external?: boolean) => void }) {
  const [tab, setTab] = useState<MailTab>('visuel');
  const visual = useRef<HTMLDivElement>(null);
  const code = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const msg = useRef(message); msg.current = message;
  const [view, setView] = useState<{ sujet: string; html: string; avertissement: string } | null>(null);
  const [loading, setLoading] = useState(false);
  // L'éditeur visuel n'est réécrit que sur un changement venu de l'extérieur (modèle, import, changement d'onglet) : jamais pendant la frappe (le curseur resterait au début).
  useEffect(() => { if (tab === 'visuel' && visual.current) visual.current.innerHTML = msg.current; }, [tab, version]);
  useEffect(() => {
    if (tab !== 'apercu') return;
    let off = false; setLoading(true);
    const t = setTimeout(() => { post<{ sujet: string; html: string; avertissement: string }>(api, '/invitation/apercu', { langue, role, courseIds, sujet, message }).then((r) => { if (!off) setView(r); }).catch((e) => { if (!off) { setView(null); fail(e); } }).finally(() => { if (!off) setLoading(false); }); }, 250);
    return () => { off = true; clearTimeout(t); };
  }, [tab, langue, role, sujet, message, courseIds.join(',')]);
  const sync = () => { if (visual.current) onChange({ message: visual.current.innerHTML }); };
  const exec = (cmd: string, val?: string) => { visual.current?.focus(); document.execCommand(cmd, false, val); sync(); };
  const link = () => { const url = window.prompt('Adresse du lien (https://… ou {lien} pour le lien de connexion)', '{lien}'); if (url) exec('createLink', url); };
  const insertField = (key: string) => {
    const token = `{${key}}`;
    if (tab === 'html' && code.current) {
      const t = code.current, a = t.selectionStart ?? msg.current.length, b = t.selectionEnd ?? a;
      onChange({ message: msg.current.slice(0, a) + token + msg.current.slice(b) });
      requestAnimationFrame(() => { t.focus(); t.setSelectionRange(a + token.length, a + token.length); });
    } else if (tab === 'visuel' && visual.current) {
      const el = visual.current;
      if (document.activeElement !== el) { el.focus(); const r = document.createRange(); r.selectNodeContents(el); r.collapse(false); const sel = window.getSelection(); sel?.removeAllRanges(); sel?.addRange(r); }
      document.execCommand('insertText', false, token); sync();
    }
  };
  const importFile = async (file: File) => {
    try {
      if (file.size > 300 * 1024) throw new Error('Fichier trop volumineux (300 Ko maximum) : utilisez des images hébergées en ligne plutôt qu’intégrées');
      if (!/\.(html?|txt)$/i.test(file.name)) throw new Error('Choisissez un fichier .html, .htm ou .txt');
      const html = fileToEmailHtml(file.name, await file.text());
      if (!html.trim()) throw new Error('Ce fichier est vide');
      onChange({ message: html }, true); setTab('visuel');
      toast.success(`« ${file.name} » importé : relisez le message, puis insérez les champs {nom}, {motdepasse}…`);
    } catch (e) { fail(e); } finally { if (picker.current) picker.current.value = ''; }
  };
  const tabBtn = (id: MailTab, label: string, icon: typeof Pencil) => { const I = icon; return <button type="button" onClick={() => setTab(id)} className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium ${tab === id ? 'bg-slate-900 text-white' : 'text-slate-700 hover:bg-slate-100'}`}><I className="h-4 w-4" aria-hidden="true" />{label}</button>; };
  const tool = 'inline-flex h-8 w-8 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-700 hover:bg-slate-50';
  const noFocusLoss = (e: { preventDefault(): void }) => e.preventDefault(); // garde la sélection dans l'éditeur quand on clique un bouton
  return (
    <div className="space-y-3 rounded-lg border border-slate-200 p-3">
      <Field label="Objet de l’e-mail"><Input value={sujet} onChange={(e) => onChange({ sujet: e.target.value })} /></Field>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1" role="tablist" aria-label="Façon d’écrire le message">{tabBtn('visuel', 'Éditeur', Pencil)}{tabBtn('html', 'HTML', Code)}{tabBtn('apercu', 'Aperçu', Eye)}</div>
        <div><Button icon={FileUp} onClick={() => picker.current?.click()}>Importer un fichier</Button><input ref={picker} type="file" accept=".html,.htm,.txt,text/html,text/plain" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) void importFile(f); }} /></div>
      </div>
      {tab !== 'apercu' ? (
        <div className="flex flex-wrap items-center gap-1.5" onMouseDown={noFocusLoss}>
          <span className="mr-1 text-xs text-slate-600">Insérer :</span>
          {MAIL_FIELDS.map(([k, label]) => <button key={k} type="button" title={`{${k}}`} onClick={() => insertField(k)} className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 text-xs font-medium text-slate-800 hover:bg-slate-100">{label}</button>)}
        </div>) : null}
      {tab === 'visuel' ? (
        <>
          <div className="flex flex-wrap gap-1" onMouseDown={noFocusLoss}>
            <button type="button" className={tool} title="Gras" aria-label="Gras" onClick={() => exec('bold')}><Bold className="h-4 w-4" /></button>
            <button type="button" className={tool} title="Italique" aria-label="Italique" onClick={() => exec('italic')}><Italic className="h-4 w-4" /></button>
            <button type="button" className={tool} title="Titre" aria-label="Titre" onClick={() => exec('formatBlock', 'h2')}><Heading2 className="h-4 w-4" /></button>
            <button type="button" className={tool} title="Liste à puces" aria-label="Liste à puces" onClick={() => exec('insertUnorderedList')}><List className="h-4 w-4" /></button>
            <button type="button" className={tool} title="Lien" aria-label="Lien" onClick={link}><Link2 className="h-4 w-4" /></button>
            <button type="button" className={tool} title="Annuler" aria-label="Annuler" onClick={() => exec('undo')}><Undo2 className="h-4 w-4" /></button>
            <button type="button" className={tool} title="Rétablir" aria-label="Rétablir" onClick={() => exec('redo')}><Redo2 className="h-4 w-4" /></button>
          </div>
          <div ref={visual} contentEditable suppressContentEditableWarning role="textbox" aria-multiline="true" aria-label="Message de l’e-mail" onInput={sync} onBlur={sync}
            className="min-h-[14rem] max-h-[28rem] overflow-y-auto rounded-lg border border-slate-200 bg-white p-3 text-sm text-slate-900 outline-none focus:border-slate-400" />
        </>) : null}
      {tab === 'html' ? <textarea ref={code} spellCheck={false} className={`${field} min-h-[14rem] font-mono text-xs`} rows={14} value={message} onChange={(e) => onChange({ message: e.target.value })} aria-label="Code HTML du message" /> : null}
      {tab === 'apercu' ? (
        <div className="space-y-2">
          {view?.avertissement ? <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">{view.avertissement}</p> : null}
          <p className="text-sm text-slate-700"><span className="font-medium">Objet :</span> {loading && !view ? '…' : view?.sujet}</p>
          <iframe title="Aperçu de l’e-mail" sandbox="" srcDoc={view ? `<base target="_blank"><body style="margin:12px;background:#fff">${view.html}</body>` : ''} className="h-96 w-full rounded-lg border border-slate-200 bg-white" />
          <p className="text-xs text-slate-500">Aperçu avec des valeurs d’exemple (Nour Ben Ali…). Rien n’est envoyé.</p>
        </div>) : null}
      <p className="text-xs text-slate-500">Champs remplacés à l’envoi : {MAIL_FIELDS.map(([k]) => `{${k}}`).join(' ')}. Gardez <code>{'{motdepasse}'}</code> : sans lui la personne ne peut pas se connecter. Les scripts et formulaires sont retirés automatiquement.</p>
    </div>
  );
}

// ───────────────────────── Invitations par e-mail ─────────────────────────
const ETAT_INVIT: Record<Invit['etat'], [string, 'green' | 'amber' | 'red' | 'slate']> = { envoyee: ['Envoyée', 'amber'], echec: ['E-mail non envoyé', 'red'], expiree: ['Expirée', 'red'], active: ['Acceptée', 'green'], annulee: ['Annulée', 'slate'] };
function InvitationsPage({ api }: Props) {
  const list = useAsync(() => get<Invit[]>(api, '/invitations'), [api]);
  const courses = useAsync(() => get<CourseRow[]>(api, '/cours'), [api]);
  const { busy, act } = useAct(async () => { await list.reload(); });
  const empty = { email: '', nom: '', role: 'apprenant', langue: 'fr', courseIds: [] as string[], sujet: '', message: '' };
  const [f, setF] = useState(empty);
  const [custom, setCustom] = useState(false); // message personnalisé (sinon : message standard automatique)
  const [ver, setVer] = useState(0); // +1 à chaque changement venu de l'extérieur de l'éditeur (modèle, import)
  const lastDefault = useRef('');
  const confirm = useConfirm();
  const loadModele = (langue: string) => get<{ sujet: string; message: string }>(api, '/invitation/modele', { langue }).then((m) => { lastDefault.current = m.message; setF((x) => ({ ...x, sujet: m.sujet, message: m.message })); setVer((v) => v + 1); }).catch(fail);
  // Première ouverture, ou changement de langue tant que le message n'a pas été modifié : on (re)charge le modèle standard de cette langue.
  useEffect(() => { if (custom && (!f.message || f.message === lastDefault.current)) void loadModele(f.langue); }, [custom, f.langue]);
  const [adding, setAdding] = useState(false);
  const [q, setQ] = useState('');
  const open = (courses.data ?? []).filter((c) => c.peutGerer && c.statut === 'publie');
  const draftCount = (courses.data ?? []).filter((c) => c.peutGerer && c.statut !== 'publie').length;
  const rows = (list.data ?? []).filter((i) => matches(q, i.nom, i.email));
  const pg = useSlice('lms-invitations', rows, { q });
  const toggle = (id: string) => setF({ ...f, courseIds: f.courseIds.includes(id) ? f.courseIds.filter((x) => x !== id) : [...f.courseIds, id] });
  const invite = () => act(async () => {
    const r = await post<{ existant: boolean; inscrits: number; emailEnvoye: boolean }>(api, '/invitation/add', { ...f, ...(custom ? {} : { sujet: '', message: '' }) });
    if (r.existant) toast.success(`Cette personne a déjà un compte : ${r.inscrits} inscription(s) ajoutée(s)`);
    else if (r.emailEnvoye) toast.success('Invitation envoyée');
    else toast.error('Compte créé, mais l’e-mail n’a pas pu être envoyé : utilisez « Renvoyer »');
    setF(empty); setCustom(false); lastDefault.current = ''; setAdding(false);
  });
  if (list.error && !list.data) return <Loading error={list.error} reload={list.reload} />;
  return (
    <div className="space-y-4">
      <PageHeader title="Invitations" description="Invitez des apprenants (ou des formateurs) par e-mail : un compte est créé avec un mot de passe temporaire, valable 7 jours, à changer à la première connexion. Pour ajouter une personne déjà invitée à d’autres cours, invitez-la de nouveau avec le même e-mail et cochez les nouveaux cours : son compte est conservé, aucun nouveau mot de passe." actions={<Button icon={Mail} onClick={() => setAdding(true)}>Inviter quelqu’un</Button>} />
      {adding && (
        <Card className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Nom *"><Input value={f.nom} onChange={(e) => setF({ ...f, nom: e.target.value })} /></Field>
            <Field label="E-mail *"><Input type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
            <Field label="Rôle"><Select value={f.role} onChange={(v) => setF({ ...f, role: v, courseIds: v === 'apprenant' ? f.courseIds : [] })} options={[{ value: 'apprenant', label: 'Apprenant' }, { value: 'instructeur', label: 'Formateur (administrateur seulement)' }, { value: 'auditeur', label: 'Auditeur (administrateur seulement)' }, { value: 'admin', label: 'Administrateur (administrateur seulement)' }]} /></Field>
            <Field label="Langue de l’e-mail"><Select value={f.langue} onChange={(v) => setF({ ...f, langue: v })} options={[{ value: 'fr', label: 'Français' }, { value: 'en', label: 'English' }, { value: 'ar', label: 'العربية' }]} /></Field>
          </div>
          {f.role === 'apprenant' ? (
            <fieldset className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <legend className="text-sm font-medium text-slate-700">Cours à ouvrir <span className="font-normal text-slate-500">(facultatif)</span></legend>
                {open.length ? <span className="flex items-center gap-3 text-xs">
                  <span className="text-slate-500">{f.courseIds.length} / {open.length} sélectionné(s)</span>
                  <button type="button" className="font-medium text-slate-700 underline" onClick={() => setF({ ...f, courseIds: f.courseIds.length === open.length ? [] : open.map((c) => c.id) })}>{f.courseIds.length === open.length ? 'Tout désélectionner' : 'Tout sélectionner'}</button>
                </span> : null}
              </div>
              {!courses.data ? <p className="text-xs text-slate-500">Chargement des cours…</p> : open.length ? (
                <ul className="max-h-60 divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-200 bg-white">
                  {open.map((c) => {
                    const on = f.courseIds.includes(c.id);
                    return (
                      <li key={c.id}>
                        <label className={`flex cursor-pointer items-start gap-3 px-3 py-2.5 ${on ? 'bg-emerald-50' : 'hover:bg-slate-50'}`}>
                          <input type="checkbox" className="mt-0.5 h-4 w-4 shrink-0" checked={on} onChange={() => toggle(c.id)} />
                          <span className="min-w-0 flex-1">
                            <span className="block text-sm font-medium text-slate-900">{c.titre}</span>
                            <span className="block text-xs text-slate-600">{NIVEAU[c.niveau] ?? c.niveau} · {c.nbLecons} leçon(s){c.dureeMin ? ` · ${hhmm(c.dureeMin)}` : ''}{c.instructeurNom ? ` · ${c.instructeurNom}` : ''}</span>
                          </span>
                          {on ? <Check className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" /> : null}
                        </label>
                      </li>);
                  })}
                </ul>
              ) : (
                <p className="rounded-lg border border-dashed border-slate-300 px-3 py-3 text-sm text-slate-600">
                  {(courses.data ?? []).some((c) => c.peutGerer) ? 'Vos cours sont encore en brouillon : publiez-en un (page Cours) pour pouvoir l’ouvrir à la personne invitée.' : 'Aucun cours à ouvrir pour le moment. Vous pourrez inscrire la personne plus tard.'}
                </p>)}
              {draftCount ? <p className="text-xs text-slate-500">{draftCount} cours en brouillon ne sont pas proposés : seuls les cours publiés peuvent être ouverts.</p> : null}
            </fieldset>) : null}
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium text-slate-700">Message de l’e-mail</legend>
            <div className="flex flex-wrap gap-4 text-sm text-slate-800">
              <label className="flex cursor-pointer items-center gap-2"><input type="radio" name="mail-mode" className="h-4 w-4" checked={!custom} onChange={() => setCustom(false)} />Message standard</label>
              <label className="flex cursor-pointer items-center gap-2"><input type="radio" name="mail-mode" className="h-4 w-4" checked={custom} onChange={() => setCustom(true)} />Personnaliser le message</label>
            </div>
            {custom ? (
              <>
                <EmailEditor api={api} langue={f.langue} role={f.role} courseIds={f.courseIds} sujet={f.sujet} message={f.message} version={ver}
                  onChange={(p, external) => { setF((x) => ({ ...x, ...p })); if (external) setVer((v) => v + 1); }} />
                <div className="flex justify-end"><Button icon={RotateCcw} onClick={() => void (async () => { if (await confirm({ title: 'Rétablir le modèle standard ?', message: 'Votre texte actuel sera remplacé.', confirmLabel: 'Rétablir', danger: true })) await loadModele(f.langue); })()}>Rétablir le modèle standard</Button></div>
              </>) : <p className="text-xs text-slate-500">L’e-mail standard est envoyé automatiquement dans la langue choisie. Choisissez « Personnaliser » pour écrire le vôtre (éditeur, HTML ou fichier importé).</p>}
          </fieldset>
          <div className="flex justify-end gap-2"><Button onClick={() => setAdding(false)}>Annuler</Button><Button loading={busy} disabled={f.nom.trim().length < 2 || !f.email.includes('@') || (custom && !f.message.replace(/<[^>]*>/g, '').trim())} onClick={() => void invite()}>Envoyer l’invitation</Button></div>
        </Card>)}
      <Card padded={false}>
        <Toolbar value={q} onChange={setQ} placeholder="Nom ou e-mail…" />
        {!list.data ? <PageSkeleton /> : !pg.total ? <EmptyState icon={Mail} title="Aucune invitation" description="Invitez une première personne pour commencer." /> : (<>
          <Table>
            <thead><tr><Th>Personne</Th><Th>Rôle</Th><Th>État</Th><Th>Invitée par</Th><Th>Envoyée le</Th><Th>Expire le</Th><Th>Actions</Th></tr></thead>
            <tbody>{pg.rows.map((i) => (
              <tr key={i.id}>
                <Td><p className="font-medium text-slate-900">{i.nom}</p><p className="text-xs text-slate-500">{i.email}</p></Td>
                <Td><Badge>{i.role}</Badge></Td>
                <Td><Pill tone={ETAT_INVIT[i.etat][1]}>{ETAT_INVIT[i.etat][0]}</Pill>{i.etat === 'echec' ? <p className="mt-1 max-w-[16rem] text-xs text-red-700">{i.emailErreur}</p> : null}{i.envois > 1 ? <p className="text-xs text-slate-500">{i.envois} envois</p> : null}</Td>
                <Td>{i.invitedByNom}</Td><Td>{fmtDate(i.lastSentAt ?? i.invitedAt)}</Td><Td>{i.etat === 'active' ? `Connectée le ${fmtDate(i.activatedAt ?? '')}` : i.expiresAt ? fmtDate(i.expiresAt) : '—'}</Td>
                <Td>{i.etat === 'active' || i.etat === 'annulee' ? '—' : <span className="flex gap-2"><Button loading={busy} onClick={() => void act(async () => { const r = await post<{ emailEnvoye: boolean }>(api, '/invitation/renvoyer', { id: i.id }); r.emailEnvoye ? toast.success('Invitation renvoyée avec un nouveau mot de passe') : toast.error('L’e-mail n’a pas pu être envoyé'); })}>Renvoyer</Button><Button icon={X} loading={busy} onClick={() => void act(() => post(api, '/invitation/annuler', { id: i.id }), 'Invitation annulée')}>Annuler</Button></span>}</Td>
              </tr>))}</tbody>
          </Table>
          <Pagination page={pg.page} pageSize={pg.pageSize} total={pg.total} onPage={pg.setPage} onPageSize={pg.setPageSize} noun="invitation" />
        </>)}
      </Card>
    </div>
  );
}

// ───────────────────────── Certificats ─────────────────────────
function CertificatsPage({ api }: Props) {
  const list = useAsync(() => get<Cert[]>(api, '/certificats'), [api]);
  const [code, setCode] = useState('');
  const [q, setQ] = useState('');
  const [res, setRes] = useState<{ valide: boolean; apprenantNom?: string; coursTitre?: string; delivreAt?: string } | null>(null);
  const rows = (list.data ?? []).filter((c) => matches(q, c.apprenantNom, c.coursTitre, c.code));
  const pg = useSlice('lms-certificats', rows, { q });
  const check = async () => { try { setRes(await get(api, '/certificat/verifier', { code })); } catch (e) { setRes(null); fail(e); } };
  return (
    <div className="space-y-4">
      <PageHeader title="Certificats" description="Délivrés automatiquement quand toutes les leçons sont terminées et le quiz réussi. Chaque certificat porte un code et une empreinte vérifiables." actions={
        <Button icon={Download} onClick={() => void exportCsv(api, '/certificats/export', 'certificats')}>Exporter</Button>} />
      <Card className="space-y-2">
        <p className="text-sm font-medium text-slate-700">Vérifier un certificat</p>
        <div className="flex flex-wrap items-center gap-2"><div className="min-w-0 flex-1"><Input placeholder="CERT-XXXXXXXXXX" value={code} onChange={(e) => setCode(e.target.value)} /></div><Button disabled={code.trim().length < 5} onClick={() => void check()}>Vérifier</Button></div>
        {res && (res.valide ? <p className="rounded-lg bg-emerald-50 p-2 text-sm text-emerald-800">✓ Authentique : {res.apprenantNom} — {res.coursTitre} ({res.delivreAt ? fmtDate(res.delivreAt.slice(0, 10)) : ''})</p> : <p className="rounded-lg bg-red-50 p-2 text-sm text-red-800">✗ Code inconnu ou certificat altéré.</p>)}
      </Card>
      <Card padded={false}>
        <Toolbar value={q} onChange={setQ} placeholder="Apprenant, cours ou code…" />
        {list.error ? <div className="p-4"><ErrorState message={list.error} onRetry={list.reload} /></div>
          : !list.data ? <PageSkeleton />
          : !pg.total ? <EmptyState icon={Award} title="Aucun certificat" description={list.data.length ? 'Aucun certificat ne correspond à la recherche.' : 'Terminez un cours pour obtenir votre certificat.'} />
          : (<>
            <Table>
              <thead><tr><Th>Apprenant</Th><Th>Cours</Th><Th>Code</Th><Th>Intégrité</Th><Th>Délivré le</Th><Th> </Th></tr></thead>
              <tbody>{pg.rows.map((c) => (
                <tr key={c.id}>
                  <Td><p className="font-medium text-slate-900">{c.apprenantNom}</p></Td><Td>{c.coursTitre}</Td>
                  <Td><Badge>{c.code}</Badge></Td>
                  <Td>{c.integre ? <Pill tone="green">Intact</Pill> : <Pill tone="red">Altéré</Pill>}</Td>
                  <Td>{fmtDate(c.delivreAt)}</Td>
                  <Td><Button icon={Download} disabled={!c.integre} onClick={() => void download(api, c.id)}>PDF</Button></Td>
                </tr>))}</tbody>
            </Table>
            <Pagination page={pg.page} pageSize={pg.pageSize} total={pg.total} onPage={pg.setPage} onPageSize={pg.setPageSize} noun="certificats" />
          </>)}
      </Card>
    </div>
  );
}

export default defineAdminModule<Record<string, never>>({
  pages: { dashboard: DashboardPage, cours: CoursPage, apprentissage: ApprentissagePage, inscriptions: InscriptionsPage, invitations: InvitationsPage, certificats: CertificatsPage },
});
