/**
 * Pages PUBLIQUES du module LMS (site visiteur) : /formation/*
 *   /formation/                  catalogue + « Mes formations »
 *   /formation/cours/<id>/       lecteur de cours (leçons, quiz, certificat)
 *   /formation/certificats/      mes certificats (PDF)
 *   /formation/verifier/         vérification publique d'un certificat
 * Connexion / inscription : module « Espace client » (/compte/). Toutes les données passent par les routes publiques du module,
 * qui n'accordent que le rôle « apprenant » (voir src/public-api.ts).
 */
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { fetchFileBlob, mo, type FileMeta } from '../shared/files';
import { PdfPages, Protected } from '../shared/protected-view';
import { definePublicModule, isModuleActive, type ModuleApi, type PublicPageProps } from '@snapify/sdk';

type Settings = { catalogTitle?: string; catalogIntro?: string; openEnrollment?: boolean };
type Props = PublicPageProps<Settings>;
interface QuizEtat { quizId: string; kind: 'chapitre' | 'final'; chapterId: string | null; titre: string; requis: boolean; reussi: boolean; debloque: boolean; tentatives: number; meilleurScore: number | null; restantes: number | null; seuil: number }
interface Resume { enrollmentId: string; quizzes: QuizEtat[]; faites: number; total: number; pourcent: number; leconsFaites: string[]; quiz: { requis: boolean; reussi: boolean; tentatives: number; meilleurScore: number | null; restantes: number | null; seuil: number | null }; termine: boolean; certificatId: string | null }
interface Course { id: string; titre: string; description: string; niveau: string; statut: string; instructeurNom: string; nbLecons: number; dureeMin: number; inscription: Resume | null; meetUrl?: string; meetHoraire?: string; feedbackUrl?: string }
type MediaType = 'video' | 'image' | 'document' | 'lien' | 'fichier';
interface Media { type: MediaType; titre: string; url: string; fichierId?: string; fichier?: FileMeta | null }
interface Lecon { id: string; titre: string; type: 'texte' | 'video' | 'lien' | 'fichier'; contenu: string; fichier?: FileMeta | null; medias?: Media[]; nbMedias?: number; dureeMin: number }
interface QuizView { id: string; titre: string; seuil: number; tentativesMax: number; kind: 'chapitre' | 'final'; questions: { id: string; enonce: string; choix: string[]; multiple: boolean }[] }
interface Detail { course: Course; chapters: { id: string; titre: string; lessons: Lecon[]; quiz: QuizView | null }[]; quiz: QuizView | null; inscription: Resume | null }
interface Me { customer: { id: string; nom: string } | null; accountsAvailable: boolean; openEnrollment: boolean }
interface Cert { id: string; code: string; coursTitre: string; apprenantNom: string; delivreAt: string; integre: boolean }
interface QuizResult { score: number; reussi: boolean; seuil: number; tentative: number; details: { questionId: string; correct: boolean }[] }

const BASE = '/formation/';
const NIVEAU: Record<string, string> = { debutant: 'Débutant', intermediaire: 'Intermédiaire', avance: 'Avancé' };
const btn = 'inline-flex items-center justify-center rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-700 disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900';
const btn2 = 'inline-flex items-center justify-center rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900';
const card = 'rounded-xl border border-slate-200 bg-white p-5 shadow-sm';
const hhmm = (min: number) => (min >= 60 ? `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')}` : `${min} min`);
const day = (iso: string) => new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });
const msg = (e: unknown) => (e instanceof Error ? e.message : 'Une erreur est survenue');

function useLoad<T>(fn: () => Promise<T>, deps: unknown[]) {
  const [s, set] = useState<{ data?: T; error?: string; loading: boolean }>({ loading: true });
  const load = () => { set((p) => ({ ...p, error: undefined, loading: true })); return fn().then((data) => set({ data, loading: false }), (e) => set({ error: msg(e), loading: false })); };
  useEffect(() => { let on = true; fn().then((data) => on && set({ data, loading: false }), (e) => on && set({ error: msg(e), loading: false })); return () => { on = false; }; }, deps); // eslint-disable-line react-hooks/exhaustive-deps
  return { ...s, reload: load };
}
const Bar = ({ pct }: { pct: number }) => <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Progression"><div className="h-full rounded-full bg-emerald-500" style={{ width: `${pct}%` }} /></div>;
const Alert = ({ children }: { children: ReactNode }) => <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{children}</p>;
const Pill = ({ ok, children }: { ok?: boolean; children: ReactNode }) => <span className={`inline-block rounded-full px-2 py-0.5 text-xs font-medium ${ok ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-800'}`}>{children}</span>;

/** Défilement doux, désactivé pour qui préfère les animations réduites ; le focus suit pour les lecteurs d'écran et le clavier. */
const reduceMotion = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
function scrollToEl(el: HTMLElement | null) {
  if (!el) return;
  el.scrollIntoView?.({ behavior: reduceMotion() ? 'auto' : 'smooth', block: 'start' });
  el.focus?.({ preventScroll: true });
}

function saveBase64(name: string, base64: string) {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
  const a = document.createElement('a'); a.href = url; a.download = name; a.click(); URL.revokeObjectURL(url);
}
/** Vidéos : seuls YouTube et Vimeo sont intégrés (jamais une adresse arbitraire dans un cadre). */
function embedUrl(u: string): string | null {
  try {
    const x = new URL(u); const host = x.hostname.replace(/^www\./, '');
    if (host === 'youtube.com' && x.pathname === '/watch' && /^[\w-]{6,20}$/.test(x.searchParams.get('v') ?? '')) return `https://www.youtube-nocookie.com/embed/${x.searchParams.get('v')}`;
    if (host === 'youtu.be' && /^\/[\w-]{6,20}$/.test(x.pathname)) return `https://www.youtube-nocookie.com/embed${x.pathname}`;
    if (host === 'vimeo.com' && /^\/\d{5,12}$/.test(x.pathname)) return `https://player.vimeo.com/video${x.pathname}`;
  } catch { /* adresse invalide */ }
  return null;
}

/** Lecture des fichiers téléversés : le serveur vérifie l'inscription à chaque morceau. */
const FileCtx = createContext<{ load(id: string, i: number): Promise<{ base64: string }>; preview(id: string): Promise<{ paragraphes: string[] }> } | null>(null);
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
  const run = async (fn: () => Promise<void>) => { setBusy(true); setErr(''); try { await fn(); } catch (e) { if (!stop.current) setErr(msg(e)); } finally { setBusy(false); } };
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
      {err ? <Alert>{err}</Alert> : null}
      <div className="flex flex-wrap items-center gap-2">
        {meta.kind === 'video' && !url && !busy ? <button type="button" className={btn} onClick={() => void show()}>Lire la vidéo</button> : null}
        {meta.kind === 'video' && !url && busy ? <button type="button" className={btn2} onClick={close}>Annuler le chargement ({pct} %)</button> : null}
        {meta.kind === 'video' && url ? <button type="button" className={btn2} onClick={close}>Fermer la vidéo</button> : null}
        {meta.kind !== 'video' && err && !shown && !busy ? <button type="button" className={btn} disabled={busy} onClick={() => void show()}>Réessayer</button> : null}
      </div>
    </figure>
  );
}
/** Remonte à chaque changement de fichier : aucun état (vidéo, page, zoom) ne passe d'une leçon à l'autre. */
const FileViewer = (p: { meta: FileMeta; titre: string }) => <FileViewerInner key={p.meta.id} {...p} />;
const MEDIA_LINK: Record<MediaType, string> = { fichier: 'Ouvrir le fichier', video: 'Ouvrir la vidéo dans un nouvel onglet', image: 'Ouvrir l’image en grand', document: 'Ouvrir le document', lien: 'Ouvrir la ressource dans un nouvel onglet' };
/** Un média complémentaire : vidéo YouTube/Vimeo intégrée, image affichée, document et lien ouverts dans un nouvel onglet. */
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

function Shell({ p, me, title, children }: { p: Props; me: Me | undefined; title: string; children: ReactNode }) {
  const link = (href: string, label: string) => <a href={href} onClick={(e) => { e.preventDefault(); p.navigate(href); }} className="font-medium text-slate-700 underline-offset-4 hover:underline">{label}</a>;
  return (
    <main className="mx-auto max-w-5xl space-y-6 px-4 py-10">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3 text-sm">
        <nav aria-label="Formation" className="flex flex-wrap gap-4">{link(BASE, 'Catalogue')}{link(`${BASE}certificats/`, 'Mes certificats')}{link(`${BASE}verifier/`, 'Vérifier un certificat')}</nav>
        <div className="text-slate-600">{me?.customer ? <>Connecté : <strong>{me.customer.nom}</strong></> : me?.accountsAvailable ? <a className="font-medium text-slate-900 underline" href="/compte/" onClick={() => rememberPage(p)}>Se connecter / créer un compte</a> : null}</div>
      </div>
      <h1 className="text-2xl font-bold text-slate-900">{title}</h1>
      {children}
    </main>
  );
}
/** « Retour après connexion » : avant d'aller sur /compte/, on retient la page de formation en cours ; une fois connecté,
 *  la première page de formation ouverte y ramène (une seule fois, et seulement vers /formation/…, jamais vers une autre adresse). */
const RETURN_KEY = 'lms-retour';
const rememberPage = (p: Props) => { try { sessionStorage.setItem(RETURN_KEY, `${p.path}${p.search ? (p.search.startsWith('?') ? p.search : `?${p.search}`) : ''}`); } catch { /* stockage indisponible : on ne retient rien */ } };
const safeReturn = (v: string | null) => (v && /^\/formation\/[A-Za-z0-9_\-\/?=&.%]*$/.test(v) && !v.includes('//') ? v : null);
function useReturnAfterLogin(p: Props, connected: boolean) {
  useEffect(() => {
    if (!connected) return;
    let target: string | null = null;
    try { target = safeReturn(sessionStorage.getItem(RETURN_KEY)); sessionStorage.removeItem(RETURN_KEY); } catch { /* ignoré */ }
    if (target && target !== `${p.path}${p.search ?? ''}`) p.navigate(target);
  }, [connected]); // eslint-disable-line react-hooks/exhaustive-deps
}
const useMe = (api: ModuleApi) => useLoad(() => api.get<Me>('/public/me'), [api]);
const LoginPrompt = ({ me, p }: { me: Me | undefined; p: Props }) => (
  <div className={card}><p className="text-sm text-slate-700">{me?.accountsAvailable === false ? 'Les comptes apprenants ne sont pas activés sur ce site : contactez le formateur pour être inscrit.' : 'Connectez-vous ou créez un compte pour vous inscrire et suivre ce cours.'}</p>
    {me?.accountsAvailable !== false ? <a className={`${btn} mt-3`} href="/compte/" onClick={() => rememberPage(p)}>Se connecter / créer un compte</a> : null}</div>
);

// ───────────── Catalogue ─────────────
function Catalogue(p: Props) {
  const me = useMe(p.api), list = useLoad(() => p.api.get<Course[]>('/public/cours'), [p.api]);
  useEffect(() => { p.setMeta({ title: 'Formations', description: p.settings.catalogIntro }); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const go = (id: string) => p.navigate(`${BASE}cours/${id}/`);
  const mine = (list.data ?? []).filter((c) => c.inscription), open = (list.data ?? []).filter((c) => !c.inscription && c.statut === 'publie');
  return (
    <Shell p={p} me={me.data} title={p.settings.catalogTitle || 'Nos formations'}>
      {p.settings.catalogIntro ? <p className="text-slate-600">{p.settings.catalogIntro}</p> : null}
      {list.error ? <><Alert>{list.error}</Alert><button type="button" className={btn2} onClick={() => void list.reload()}>Réessayer</button></> : list.loading ? <p className="text-slate-500" aria-live="polite">Chargement…</p> : (<>
        {mine.length > 0 && (<section aria-labelledby="mes"><h2 id="mes" className="mb-3 text-lg font-semibold text-slate-900">Mes formations</h2>
          <div className="grid gap-4 sm:grid-cols-2">{mine.map((c) => (
            <article key={c.id} className={`${card} space-y-2`}><div className="flex items-start justify-between gap-2"><h3 className="font-semibold text-slate-900">{c.titre}</h3>{c.inscription!.termine ? <Pill ok>Terminé</Pill> : <Pill>En cours</Pill>}</div>
              <Bar pct={c.inscription!.pourcent} /><p className="text-xs text-slate-500">{c.inscription!.faites} / {c.inscription!.total} leçons · {c.inscription!.pourcent} %</p>
              <button type="button" className={btn} onClick={() => go(c.id)}>{c.inscription!.termine ? 'Revoir le cours' : 'Continuer'}</button></article>))}</div></section>)}
        <section aria-labelledby="dispo"><h2 id="dispo" className="mb-3 text-lg font-semibold text-slate-900">{mine.length ? 'Autres formations' : 'Formations disponibles'}</h2>
          {!open.length ? <p className="rounded-xl border border-dashed border-slate-300 p-6 text-center text-slate-500">{mine.length ? 'Vous suivez déjà toutes les formations proposées.' : 'Aucune formation n’est publiée pour le moment. Revenez bientôt !'}</p> : (
            <div className="grid gap-4 sm:grid-cols-2">{open.map((c) => (
              <article key={c.id} className={`${card} space-y-2`}><h3 className="font-semibold text-slate-900">{c.titre}</h3><p className="text-sm text-slate-600">{c.description}</p>
                <p className="text-xs text-slate-500">{NIVEAU[c.niveau]} · {c.nbLecons} leçon(s) · {hhmm(c.dureeMin)} · {c.instructeurNom}</p>
                <button type="button" className={btn2} onClick={() => go(c.id)}>Voir le programme</button></article>))}</div>)}</section>
      </>)}
    </Shell>
  );
}

/** Un quiz (de chapitre ou final) : verrouillé tant que ses prérequis ne sont pas remplis ; noté par le serveur. */
function QuizPanel({ p, quiz, etat, ins, onDone, onCert }: { p: Props; quiz: QuizView; etat: QuizEtat; ins: Resume; onDone: () => Promise<unknown>; onCert: () => void }) {
  const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  const [answers, setAnswers] = useState<number[][]>([]); const [result, setResult] = useState<QuizResult | null>(null);
  const resultRef = useRef<HTMLDivElement>(null);
  const qs = quiz.questions;
  const ans = (i: number) => answers[i] ?? [];
  const pick = (qi: number, ci: number, multiple: boolean) => setAnswers((prev) => { const n = [...prev]; const c = n[qi] ?? []; n[qi] = multiple ? (c.includes(ci) ? c.filter((x) => x !== ci) : [...c, ci]) : [ci]; return n; });
  const submit = async () => {
    setBusy(true); setErr('');
    try { setResult(await p.api.post<QuizResult>('/public/quiz/soumettre', { enrollmentId: ins.enrollmentId, quizId: quiz.id, reponses: qs.map((_, i) => ans(i)) })); setAnswers([]); await onDone(); requestAnimationFrame(() => scrollToEl(resultRef.current)); }
    catch (e) { setErr(msg(e)); } finally { setBusy(false); }
  };
  const lock = etat.kind === 'chapitre' ? 'Terminez les leçons de ce chapitre pour débloquer son quiz.' : 'Terminez toutes les leçons et réussissez les quiz de chapitre pour débloquer le quiz final.';
  return (
    <section className={`${card} scroll-mt-4 space-y-3`} aria-label={quiz.titre}>
      <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-lg font-semibold text-slate-900">{quiz.titre} <span className="ml-1 rounded-full bg-slate-100 px-2 py-0.5 align-middle text-xs font-normal text-slate-600">{etat.kind === 'final' ? 'Quiz final' : 'Quiz de chapitre'}</span> <span className="ml-1 rounded-full bg-red-50 px-2 py-0.5 align-middle text-xs font-medium text-red-700">Obligatoire</span></h2>
        <span className="text-xs text-slate-500">Seuil {quiz.seuil} % · {etat.restantes === null ? 'tentatives illimitées' : `${etat.restantes} tentative(s) restante(s)`}{etat.meilleurScore !== null ? ` · meilleur score ${etat.meilleurScore} %` : ''}</span></div>
      {err ? <Alert>{err}</Alert> : null}
      {!etat.debloque ? <p className="text-sm text-slate-600">{lock}</p> : etat.reussi ? <Pill ok>Quiz réussi ({etat.meilleurScore} %)</Pill> : etat.restantes === 0 ? <Alert>Vous n’avez plus de tentative : contactez votre formateur.</Alert> : (<>
        {qs.map((q, qi) => (
          <fieldset key={q.id} className="space-y-1 rounded-lg border border-slate-100 p-3 text-sm"><legend className="px-1 font-medium text-slate-900">{qi + 1}. {q.enonce}{q.multiple ? ' (plusieurs réponses)' : ''}</legend>
            {q.choix.map((c, ci) => <label key={ci} className="flex cursor-pointer items-center gap-2 py-0.5"><input type={q.multiple ? 'checkbox' : 'radio'} name={`${quiz.id}-${q.id}`} className="h-4 w-4" checked={ans(qi).includes(ci)} onChange={() => pick(qi, ci, q.multiple)} />{c}</label>)}
          </fieldset>))}
        <button type="button" className={btn} disabled={busy || qs.some((_, i) => !ans(i).length)} onClick={() => void submit()}>Valider mes réponses</button>
      </>)}
      {result && <div ref={resultRef} tabIndex={-1} role="status" className={`scroll-mt-4 rounded-lg p-3 text-sm outline-none ${result.reussi ? 'bg-emerald-50 text-emerald-800' : 'bg-red-50 text-red-800'}`}><p className="font-semibold">Score : {result.score} % — {result.reussi ? 'réussi 🎉' : `insuffisant (seuil ${result.seuil} %)`} · tentative {result.tentative}</p>
        <p className="mt-1">{qs.map((q, i) => `${i + 1}. ${result.details.find((x) => x.questionId === q.id)?.correct ? '✓' : '✗'}`).join('   ')}</p>{result.reussi && ins.certificatId ? <button type="button" className={`${btn} mt-3`} onClick={onCert}>Télécharger mon certificat (PDF)</button> : null}</div>}
    </section>
  );
}

// ───────────── Cours ─────────────
function CoursePage({ p, id }: { p: Props; id: string }) {
  const me = useMe(p.api), d = useLoad(() => p.api.get<Detail>(`/public/cours/detail?id=${encodeURIComponent(id)}`), [id]);
  const [sel, setSel] = useState(''); const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  const panelRef = useRef<HTMLElement>(null), quizRef = useRef<HTMLDivElement>(null), navRef = useRef<HTMLElement>(null);
  // Dans un programme long (liste défilante), la leçon active reste visible.
  useEffect(() => {
    const nav = navRef.current, el = nav?.querySelector<HTMLElement>('[aria-current="true"]');
    if (!nav || !el) return;
    if (el.offsetTop < nav.scrollTop || el.offsetTop + el.offsetHeight > nav.scrollTop + nav.clientHeight) nav.scrollTop = Math.max(0, el.offsetTop - nav.clientHeight / 2);
  }, [sel, d.data]);
  useEffect(() => { if (d.data) p.setMeta({ title: d.data.course.titre, description: d.data.course.description }); }, [d.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const act = async (fn: () => Promise<unknown>) => { setBusy(true); setErr(''); try { await fn(); await d.reload(); } catch (e) { setErr(msg(e)); } finally { setBusy(false); } };
  if (d.error) return <Shell p={p} me={me.data} title="Cours introuvable"><Alert>{d.error}</Alert><p className="text-sm text-slate-600">Ce cours n’existe pas, n’est plus proposé ou n’est pas encore publié.</p><button type="button" className={btn2} onClick={() => p.navigate(BASE)}>Retour au catalogue</button></Shell>;
  if (!d.data) return <Shell p={p} me={me.data} title="Chargement…"><p className="text-slate-500" aria-live="polite">Chargement du cours…</p></Shell>;
  const { course, chapters, quiz, inscription: ins } = d.data;
  const all = chapters.flatMap((c) => c.lessons);
  const cur = all.find((l) => l.id === sel) ?? all.find((l) => !ins?.leconsFaites.includes(l.id)) ?? all[0];
  const done = (lid: string) => !!ins?.leconsFaites.includes(lid);
  const quizzes = [...chapters.map((c) => c.quiz), quiz].filter((q): q is QuizView => !!q && q.questions.length > 0);
  const files = { load: (fid: string, i: number) => p.api.get<{ base64: string }>(`/public/fichier/lire?id=${encodeURIComponent(fid)}&index=${i}`), preview: (fid: string) => p.api.get<{ paragraphes: string[] }>(`/public/fichier/apercu?id=${encodeURIComponent(fid)}`) };
  const choose = (lid: string) => { setSel(lid); requestAnimationFrame(() => scrollToEl(panelRef.current)); };
  const idx = cur ? all.findIndex((l) => l.id === cur.id) : -1;
  const prev = idx > 0 ? all[idx - 1] : null, next = idx >= 0 && idx < all.length - 1 ? all[idx + 1] : null;
  /** Valide la leçon puis passe à la prochaine non terminée ; s'il n'y en a plus, amène au quiz. */
  const finish = () => {
    const upcoming = [...all.slice(idx + 1), ...all.slice(0, Math.max(idx, 0))].find((l) => !done(l.id) && l.id !== cur!.id);
    void act(() => p.api.post('/public/lecon/terminer', { enrollmentId: ins!.enrollmentId, lessonId: cur!.id })).then(() => {
      if (upcoming) choose(upcoming.id); else if (quizzes.length) requestAnimationFrame(() => scrollToEl(quizRef.current));
    });
  };
  const cert = async () => { try { const f = await p.api.get<{ filename: string; base64: string }>(`/public/certificat/pdf?id=${encodeURIComponent(ins!.certificatId!)}`); saveBase64(f.filename, f.base64); } catch (e) { setErr(msg(e)); } };
  return (
    <FileCtx.Provider value={files}>
    <Shell p={p} me={me.data} title={course.titre}>
      <p className="text-slate-600">{course.description}</p>
      {err ? <Alert>{err}</Alert> : null}
      {!ins ? (me.data?.customer ? (
        <div className={card}>{course.statut === 'publie' && me.data.openEnrollment ? <><p className="mb-3 text-sm text-slate-700">Inscrivez-vous pour accéder au contenu des leçons.</p><button type="button" className={btn} disabled={busy} onClick={() => void act(() => p.api.post('/public/inscription', { courseId: id }))}>S’inscrire à ce cours</button></> : <p className="text-sm text-slate-700">Les inscriptions à ce cours sont gérées par le formateur.</p>}</div>
      ) : <LoginPrompt me={me.data} p={p} />) : (
        <div className={`${card} space-y-2`}><Bar pct={ins.pourcent} /><p className="text-sm text-slate-600">{ins.faites} / {ins.total} leçons · {ins.pourcent} %{ins.termine ? ' · cours terminé 🎉' : ''}</p>
          {ins.certificatId ? <button type="button" className={btn} onClick={() => void cert()}>Télécharger mon certificat (PDF)</button> : null}</div>)}
      {ins && (course.meetUrl || course.meetHoraire) ? (
        <div className={`${card} space-y-2`}><p className="text-sm font-semibold text-slate-900">Séances en direct</p>
          {course.meetHoraire ? <p className="text-sm text-slate-600">🗓 {course.meetHoraire}</p> : null}
          {course.meetUrl ? <a className={btn} href={course.meetUrl} target="_blank" rel="noopener noreferrer">Rejoindre la séance (Google Meet)</a> : null}</div>) : !ins && course.meetHoraire ? <p className="text-sm text-slate-600">🗓 Séances en direct : {course.meetHoraire}</p> : null}
      {ins && ins.termine && course.feedbackUrl ? <div className={`${card} space-y-2`}><p className="text-sm text-slate-700">Votre avis nous aide à améliorer ce cours (2 minutes).</p><a className={btn} href={course.feedbackUrl} target="_blank" rel="noopener noreferrer">Donner mon avis</a></div> : null}
      <div className="grid gap-4 lg:grid-cols-[17rem_1fr]">
        <nav ref={navRef} aria-label="Programme du cours" className={`${card} relative max-h-72 space-y-3 overflow-y-auto overscroll-contain lg:sticky lg:top-4 lg:max-h-[calc(100vh-2rem)] lg:self-start`}>{chapters.map((ch) => (
          <div key={ch.id}><p className="mb-1 text-sm font-semibold text-slate-900">{ch.titre}</p>
            <ul className="space-y-1">{ch.lessons.map((l) => (
              <li key={l.id}><button type="button" onClick={() => choose(l.id)} aria-current={cur?.id === l.id ? 'true' : undefined} className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm ${cur?.id === l.id ? 'bg-slate-100 font-medium' : 'hover:bg-slate-50'}`}>
                <span aria-hidden className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[10px] ${done(l.id) ? 'bg-emerald-500 text-white' : 'border border-slate-300'}`}>{done(l.id) ? '✓' : ''}</span>{l.titre}{done(l.id) ? <span className="sr-only"> (terminée)</span> : null}</button></li>))}</ul></div>))}</nav>
        <section ref={panelRef} tabIndex={-1} className={`${card} scroll-mt-4 space-y-3 outline-none`} aria-live="polite">
          {!cur ? <p className="text-slate-500">Ce cours n’a pas encore de contenu.</p> : (<>
            <h2 className="text-lg font-semibold text-slate-900">{cur.titre}</h2>
            {!ins ? <p className="text-sm text-slate-500">Le contenu est réservé aux inscrits{cur.nbMedias ? ` (${cur.nbMedias} média${cur.nbMedias > 1 ? 's' : ''} complémentaire${cur.nbMedias > 1 ? 's' : ''})` : ''}.</p> : <LessonBody lesson={cur} />}
            {ins ? (done(cur.id) ? <Pill ok>Leçon terminée</Pill> : <div><button type="button" className={btn} disabled={busy} onClick={finish}>Marquer comme terminée</button></div>) : null}
            {all.length > 1 ? <div className="flex flex-wrap justify-between gap-2 border-t border-slate-100 pt-3">{prev ? <button type="button" className={btn2} onClick={() => choose(prev.id)}>← {prev.titre}</button> : <span />}{next ? <button type="button" className={btn2} onClick={() => choose(next.id)}>{next.titre} →</button> : null}</div> : null}
          </>)}
        </section>
      </div>
      {ins && quizzes.length ? <div ref={quizRef} tabIndex={-1} className="scroll-mt-4 space-y-4 outline-none">{quizzes.map((q) => { const etat = ins.quizzes.find((x) => x.quizId === q.id); return etat ? <QuizPanel key={q.id} p={p} quiz={q} etat={etat} ins={ins} onDone={() => d.reload()} onCert={() => void cert()} /> : null; })}</div> : null}
    </Shell>
    </FileCtx.Provider>
  );
}

// ───────────── Certificats ─────────────
function Certificats(p: Props) {
  const me = useMe(p.api), list = useLoad(() => p.api.get<Cert[]>('/public/certificats').catch((e) => { if ((e as { status?: number }).status === 401) return [] as Cert[]; throw e; }), [p.api]);
  const [err, setErr] = useState('');
  useEffect(() => { p.setMeta({ title: 'Mes certificats' }); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const dl = async (id: string) => { try { const f = await p.api.get<{ filename: string; base64: string }>(`/public/certificat/pdf?id=${encodeURIComponent(id)}`); saveBase64(f.filename, f.base64); } catch (e) { setErr(msg(e)); } };
  return (
    <Shell p={p} me={me.data} title="Mes certificats">
      {err ? <Alert>{err}</Alert> : null}
      {me.data && !me.data.customer ? <LoginPrompt me={me.data} p={p} /> : list.error ? <Alert>{list.error}</Alert> : !list.data ? <p className="text-slate-500">Chargement…</p> : !list.data.length ? <p className="text-slate-500">Terminez un cours pour obtenir votre certificat.</p> : (
        <ul className="space-y-3">{list.data.map((c) => (
          <li key={c.id} className={`${card} flex flex-wrap items-center justify-between gap-3`}><div><p className="font-semibold text-slate-900">{c.coursTitre}</p><p className="text-sm text-slate-600">Délivré le {day(c.delivreAt)} · code <code className="text-xs">{c.code}</code></p></div>
            <button type="button" className={btn} disabled={!c.integre} onClick={() => void dl(c.id)}>Télécharger (PDF)</button></li>))}</ul>)}
    </Shell>
  );
}

// ───────────── Vérification publique ─────────────
const CODE_RE = /^CERT-[A-Z0-9]{10}$/;
interface Verdict { valide: boolean; apprenantNom?: string; coursTitre?: string; delivreAt?: string; organisation?: string }
function Verifier(p: Props) {
  const me = useMe(p.api);
  const fromUrl = (new URLSearchParams(p.search).get('code') ?? '').trim().toUpperCase();
  const [code, setCode] = useState(fromUrl);
  const [res, setRes] = useState<{ code: string; v: Verdict } | null>(null); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  useEffect(() => { p.setMeta({ title: 'Vérifier un certificat', description: 'Contrôlez l’authenticité d’un certificat à partir de son code ou de son QR code.' }); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const check = async (raw: string) => {
    const c = raw.trim().toUpperCase();
    setErr(''); setRes(null);
    if (!CODE_RE.test(c)) { setErr('Ce code n’a pas le bon format : « CERT- » suivi de 10 lettres ou chiffres.'); return; }
    setBusy(true);
    try { setRes({ code: c, v: await p.api.get<Verdict>(`/public/certificat/verifier?code=${encodeURIComponent(c)}`) }); } catch (e) { setErr(msg(e)); } finally { setBusy(false); }
  };
  // Arrivée par le QR code du certificat (?code=…) : la vérification se fait toute seule, sans rien saisir.
  useEffect(() => { if (fromUrl) { setCode(fromUrl); void check(fromUrl); } }, [fromUrl]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Shell p={p} me={me.data} title="Vérifier un certificat">
      <div className={`${card} space-y-3`}>
        <label className="block text-sm font-medium text-slate-700" htmlFor="code">Code du certificat</label>
        <div className="flex flex-wrap gap-2"><input id="code" className="min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm" placeholder="CERT-XXXXXXXXXX" autoComplete="off" value={code} onChange={(e) => setCode(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && code.trim().length >= 5 && !busy) void check(code); }} /><button type="button" className={btn} disabled={code.trim().length < 5 || busy} onClick={() => void check(code)}>{busy ? 'Vérification…' : 'Vérifier'}</button></div>
        <p className="text-xs text-slate-500">Le code figure en bas à droite du certificat, sous le QR code.</p>
        <div aria-live="polite" className="space-y-3">
          {busy ? <p className="text-sm text-slate-500">Vérification en cours…</p> : null}
          {err ? <Alert>{err}</Alert> : null}
          {res && (res.v.valide ? (
            <div role="status" className="space-y-1 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-emerald-900">
              <p className="text-base font-semibold">✓ Certificat authentique</p>
              <p className="text-sm"><strong>{res.v.apprenantNom}</strong> a terminé avec succès la formation « {res.v.coursTitre} »{res.v.delivreAt ? <> le {day(res.v.delivreAt)}</> : null}.</p>
              {res.v.organisation ? <p className="text-sm">Délivré par <strong>{res.v.organisation}</strong>.</p> : null}
              <p className="text-xs text-emerald-800">Code : {res.code}</p>
            </div>
          ) : (
            <div role="status" className="space-y-1 rounded-xl border border-red-200 bg-red-50 p-4 text-red-900">
              <p className="text-base font-semibold">✗ Certificat non reconnu</p>
              <p className="text-sm">Ce code est inconnu, ou le certificat a été modifié. Vérifiez que vous l’avez recopié sans erreur, ou contactez l’organisme de formation.</p>
            </div>
          ))}
        </div>
      </div>
    </Shell>
  );
}

function LmsPage(props: Props) {
  const segs = props.path.split('/').filter(Boolean); // ['formation', 'cours', '<id>']
  const sub = segs[1] ?? '';
  // Changer de page (catalogue → cours…) repart en haut, au lieu de garder la position de la page précédente.
  useEffect(() => { window.scrollTo?.({ top: 0, behavior: reduceMotion() ? 'auto' : 'smooth' }); }, [props.path]);
  // Sans module « Espace client » : message de repli dans les écrans qui exigent un compte (voir LoginPrompt).
  void isModuleActive;
  const who = useMe(props.api);
  useReturnAfterLogin(props, !!who.data?.customer);
  if (sub === 'cours' && segs[2]) return <CoursePage key={segs[2]} p={props} id={decodeURIComponent(segs[2])} />;
  if (sub === 'certificats') return <Certificats {...props} />;
  if (sub === 'verifier') return <Verifier {...props} />;
  return <Catalogue {...props} />;
}

export default definePublicModule<Settings>({ page: LmsPage });
