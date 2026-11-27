import { z } from 'zod';
import { CHUNK_BYTES, COURSE_STATUTS, INVITE_LANGS, LESSON_TYPES, MEDIA_MAX, MEDIA_TYPES, NIVEAUX, ROLES } from './types';

/** Supprime balises HTML et caractères de contrôle : défense en profondeur contre le XSS stocké
 *  (React échappe déjà à l'affichage ; les sauts de ligne sont conservés pour le texte des leçons). */
export const stripHtml = (s: string) =>
  s.replace(/<[^>]*>/g, '').replace(/[<>]/g, '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');

/** Texte long (leçons, questions) : seules les VRAIES balises HTML (`<b>`, `</p>`, `<img …>`, `<!-- -->`) et les caractères de contrôle sont retirés ;
 *  « a < b » ou « x > 3 » restent intacts (l'affichage échappe déjà tout). Les champs courts (titres, noms) gardent le nettoyage strict. */
export const stripTags = (s: string) =>
  s.replace(/<\/?[A-Za-z][^<>]*>|<![^<>]*>|<\?[^<>]*>/g, '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');

const text = (max: number) => z.string().transform(stripHtml).pipe(z.string().trim().max(max));
const req = (max: number, label: string) => text(max).pipe(z.string().min(1, `${label} obligatoire`));
const id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, 'Identifiant invalide');
const email = z.preprocess((v) => (typeof v === 'string' ? v.trim().toLowerCase() : v), z.string().email('E-mail invalide').max(254));
const int = (min: number, max: number, label: string) => z.coerce.number({ invalid_type_error: `${label} : nombre requis` }).int(`${label} : entier requis`).min(min, `${label} : minimum ${min}`).max(max, `${label} : maximum ${max}`);

// ───────── Cours, chapitres, leçons ─────────
/** Salle Google Meet : https://meet.google.com/abc-defg-hij (ou un lien « lookup »), jamais une autre adresse. Vide = pas de séance en direct. */
export const meetUrlInput = z.string().trim().regex(/^(|https:\/\/meet\.google\.com\/[A-Za-z0-9_\/-]{3,80}(\?[^\s<>"'`]{0,200})?)$/, 'Lien Google Meet attendu (https://meet.google.com/…)');
/** Formulaire d'avis (Google Forms, etc.) : adresse https:// ou vide. */
export const feedbackUrlInput = z.string().trim().regex(/^(|https:\/\/[^\s<>"'`]{4,480})$/, 'Adresse https:// valide requise pour le formulaire d’avis');
export const courseInput = z.object({
  titre: req(120, 'Titre'), description: text(2000).default(''), niveau: z.enum(NIVEAUX).default('debutant'),
  meetUrl: meetUrlInput.default(''), meetHoraire: text(200).default(''), feedbackUrl: feedbackUrlInput.default(''),
});
export const coursePatch = courseInput.partial();
export const statutInput = z.object({ statut: z.enum(COURSE_STATUTS) });
export const chapterInput = z.object({ courseId: id, titre: req(120, 'Titre') });
export const chapterPatch = z.object({ titre: req(120, 'Titre').optional(), position: int(0, 1000, 'Position').optional() });

/** Contenu d'une leçon : texte (retours à la ligne conservés) ou adresse https:// (vidéo ou ressource externe). Jamais d'autre schéma d'URL. */
export const contenuTexte = z.string().transform(stripTags).pipe(z.string().trim().min(1, 'Contenu obligatoire').max(20_000, 'Texte trop long (20 000 caractères max)'));
export const contenuUrl = z.string().trim().regex(/^https:\/\/[^\s<>"'`]{4,480}$/, 'Adresse https:// valide requise');
/** Contenu principal « fichier » : identifiant d'un fichier téléversé (PDF, Word, PowerPoint ou vidéo, vérifié par le service). */
export const contenuFichier = z.string().trim().regex(/^[A-Za-z0-9_-]{1,64}$/, 'Téléversez un fichier PDF, Word, PowerPoint ou vidéo');
export const contenuFor = (type: (typeof LESSON_TYPES)[number]) => (type === 'texte' ? contenuTexte : type === 'fichier' ? contenuFichier : contenuUrl);
/** Texte d'une leçon qui a des médias : peut rester vide (la leçon est alors composée uniquement de médias). */
const contenuTexteFacultatif = z.string().transform(stripTags).pipe(z.string().trim().max(20_000, 'Texte trop long (20 000 caractères max)'));
/** Valide le contenu principal d'une leçon. Un texte ne peut être vide que si la leçon porte au moins un média. */
export function parseContenu(type: (typeof LESSON_TYPES)[number], contenu: string, hasMedias: boolean): { ok: true; data: string } | { ok: false; message: string } {
  const r = (type === 'texte' && hasMedias ? contenuTexteFacultatif : contenuFor(type)).safeParse(contenu);
  return r.success ? { ok: true, data: r.data } : { ok: false, message: r.error.issues[0].message };
}

/** Média complémentaire : une adresse https:// (même règle que le contenu principal, jamais d'autre schéma) OU un fichier téléversé (`type: 'fichier'` + `fichierId`). */
export const mediaInput = z.object({ type: z.enum(MEDIA_TYPES), titre: text(120).default(''), url: z.string().optional(), fichierId: id.optional() })
  .superRefine((m, ctx) => {
    if (m.type === 'fichier') { if (!m.fichierId) ctx.addIssue({ code: 'custom', path: ['fichierId'], message: 'Fichier téléversé obligatoire' }); return; }
    const r = contenuUrl.safeParse(m.url ?? '');
    if (!r.success) ctx.addIssue({ code: 'custom', path: ['url'], message: r.error.issues[0].message });
  })
  .transform((m): { type: (typeof MEDIA_TYPES)[number]; titre: string; url: string; fichierId?: string } => (m.type === 'fichier' ? { type: m.type, titre: m.titre, url: '', fichierId: m.fichierId! } : { type: m.type, titre: m.titre, url: (m.url ?? '').trim() }));
export const mediasInput = z.array(mediaInput).max(MEDIA_MAX, `${MEDIA_MAX} médias maximum par leçon`);

export const lessonInput = z.object({
  courseId: id, chapterId: id, titre: req(120, 'Titre'), type: z.enum(LESSON_TYPES), contenu: z.string(), medias: mediasInput.default([]), dureeMin: int(0, 600, 'Durée').default(0),
}).superRefine((l, ctx) => {
  const r = parseContenu(l.type, l.contenu, l.medias.length > 0);
  if (!r.ok) ctx.addIssue({ code: 'custom', path: ['contenu'], message: r.message });
}).transform((l) => ({ ...l, contenu: (parseContenu(l.type, l.contenu, l.medias.length > 0) as { ok: true; data: string }).data }));
export const lessonPatch = z.object({ titre: req(120, 'Titre').optional(), contenu: z.string().optional(), medias: mediasInput.optional(), dureeMin: int(0, 600, 'Durée').optional(), position: int(0, 1000, 'Position').optional() });

// ───────── Quiz ─────────
/** `chapterId` absent = quiz final du cours ; présent = quiz de ce chapitre. Titre par défaut choisi par le service. */
export const quizInput = z.object({ courseId: id, chapterId: id.optional(), titre: req(120, 'Titre').optional(), seuil: int(1, 100, 'Seuil').default(70), tentativesMax: int(0, 20, 'Tentatives').default(3) });
const rich = (max: number, label: string) => z.string().transform(stripTags).pipe(z.string().trim().min(1, `${label} obligatoire`).max(max));
const questionBase = z.object({ enonce: rich(500, 'Énoncé'), choix: z.array(rich(200, 'Choix')).min(2, '2 choix minimum').max(6, '6 choix maximum'), bonnes: z.array(int(0, 5, 'Réponse')).min(1, 'Indiquez au moins une bonne réponse').max(6) });
const checkChoices = (q: { choix: string[]; bonnes: number[] }, ctx: z.RefinementCtx) => {
  if (q.bonnes.some((i) => i >= q.choix.length)) ctx.addIssue({ code: 'custom', path: ['bonnes'], message: 'Une bonne réponse ne correspond à aucun choix' });
  if (new Set(q.bonnes).size !== q.bonnes.length) ctx.addIssue({ code: 'custom', path: ['bonnes'], message: 'Bonnes réponses en double' });
  if (new Set(q.choix.map((c) => c.toLowerCase())).size !== q.choix.length) ctx.addIssue({ code: 'custom', path: ['choix'], message: 'Deux choix identiques' });
  if (q.bonnes.length === q.choix.length) ctx.addIssue({ code: 'custom', path: ['bonnes'], message: 'Tous les choix ne peuvent pas être corrects' });
};
/** `quizId` (quiz d'un chapitre ou final) ; à défaut `courseId` = quiz final du cours (ancienne forme, conservée). */
export const questionInput = questionBase.extend({ courseId: id.optional(), quizId: id.optional() })
  .refine((q) => !!q.courseId || !!q.quizId, { message: 'Quiz ou cours obligatoire', path: ['quizId'] })
  .superRefine(checkChoices);
export const questionPatch = questionBase.partial();
export const questionComplete = questionBase.superRefine(checkChoices);

// ───────── Inscriptions, progression ─────────
export const enrollInput = z.object({ courseId: id, apprenantNom: text(100).optional(), apprenantEmail: email.optional() })
  .refine((e) => (e.apprenantNom === undefined || e.apprenantNom === '') === (e.apprenantEmail === undefined), { message: 'Nom et e-mail de l’apprenant sont tous deux obligatoires' })
  .refine((e) => e.apprenantEmail === undefined || (e.apprenantNom ?? '').length >= 2, { path: ['apprenantNom'], message: 'Nom de l’apprenant obligatoire' });
export const importInput = z.object({ courseId: id, csv: z.string().min(1, 'Fichier vide').max(1_000_000, 'Fichier trop volumineux (1 Mo maximum)'), dryRun: z.boolean().optional() });
export const completeInput = z.object({ enrollmentId: id, lessonId: id });
export const submitInput = z.object({ enrollmentId: id, quizId: id.optional(), reponses: z.array(z.array(int(0, 5, 'Réponse')).max(6)).max(200) });
export const codeInput = z.string().trim().toUpperCase().regex(/^CERT-[A-Z0-9]{10}$/, 'Code de certificat invalide');

export const userInput = z.object({ email, nom: req(100, 'Nom'), role: z.enum(ROLES), password: z.string().min(8, '8 caractères minimum').max(200).regex(/[A-Za-z]/, 'Mot de passe : au moins une lettre').regex(/\d/, 'Mot de passe : au moins un chiffre') });

// ───────── Fichiers téléversés ─────────
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
export const fichierInitInput = z.object({ courseId: id, nom: req(200, 'Nom du fichier'), taille: int(1, 2_000_000_000, 'Taille'), mime: text(100).default('') });
export const fichierChunkInput = z.object({ id, index: int(0, 5000, 'Morceau'), data: z.string().max(Math.ceil(CHUNK_BYTES / 3) * 4 + 8, 'Morceau trop volumineux').regex(BASE64, 'Morceau invalide (base64 attendu)').min(1, 'Morceau vide') });
export const fichierFinishInput = z.object({ id });
export const fichierReadInput = z.object({ id, index: int(0, 5000, 'Morceau').default(0) });

// ───────── Invitations et mots de passe ─────────
export const inviteInput = z.object({ email, nom: req(100, 'Nom').pipe(z.string().min(2, 'Nom : 2 caractères minimum')), role: z.enum(ROLES).default('apprenant'), courseIds: z.array(id).max(50, '50 cours maximum').default([]), langue: z.enum(INVITE_LANGS).default('fr'),
  /** Message personnalisé (HTML avec champs {nom}, {motdepasse}…) ; vide = message standard. */
  sujet: z.string().max(200, 'Objet : 200 caractères maximum').default(''), message: z.string().max(30_000, 'Message : 30 000 caractères maximum').default('') });
export const invitationModeleInput = z.object({ langue: z.enum(INVITE_LANGS).default('fr') });
export const invitationApercuInput = z.object({ langue: z.enum(INVITE_LANGS).default('fr'), role: z.enum(ROLES).default('apprenant'), courseIds: z.array(id).max(50).default([]), sujet: z.string().max(200).default(''), message: z.string().max(30_000, 'Message : 30 000 caractères maximum').default('') });
export const invitationIdInput = z.object({ id });
export const auditQuery = z.object({ courseId: id.optional(), action: z.string().trim().min(1).max(40).optional(), limit: int(1, 500, 'Limite').default(100) });
/** Nouveau mot de passe choisi par la personne : 10 caractères minimum, au moins une lettre et un chiffre. */
export const newPassword = z.string().min(10, 'Mot de passe : 10 caractères minimum').max(200).regex(/[A-Za-z]/, 'Mot de passe : au moins une lettre').regex(/\d/, 'Mot de passe : au moins un chiffre');
export const passwordChangeInput = z.object({ ancien: z.string().min(1, 'Mot de passe actuel obligatoire').max(200), nouveau: newPassword });
