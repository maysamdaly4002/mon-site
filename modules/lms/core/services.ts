import crypto from 'node:crypto';
import type { z } from 'zod';
import type { LmsRepository } from './repository';
import * as S from './schemas';
import { addDays, isoDay } from './dates';
import { conflict, forbidden, invalid, LmsError, notFound } from './errors';
import { authorize, authorizeCourse, can, canManageCourse, seesAll } from './permissions';
import { generatePassword } from './password';
import { defaultInviteTemplate, hasField, invitationMessage, sanitizeEmailHtml } from './invitation-email';
import { docxParagraphs, EXTENSIONS, extOf, pptxSlides, sniff } from './files';
import type { Mailer } from './mailer';
import { certificatePdf } from './pdf';
import { parseCsv, toCsv } from './csv';
import { DUMMY_HASH, hashPassword, hashPasswordAsync, signToken, verifyPasswordAsync } from './auth';
import { CHUNK_BYTES, FILE_LIMITS, MAIN_FILE_KINDS, type Actor, type Certificat, type Chapter, type Course, type CourseStatut, type Enrollment, type FileKind, type Fichier, type Invitation, type Lesson, type Question, type Quiz, type User } from './types';

/** Habillage du certificat PDF (lu à chaque génération : les réglages du CMS peuvent changer sans redémarrage). */
export interface CertificateBranding { organisation?: string; signataire?: string; /** Adresse de la page de vérification, ex. https://site.tn/formation/verifier/ — le code est ajouté en paramètre. */ verifyBase?: string }
/** `mailer` : envoi des invitations (sans lui, inviter est refusé). `provisionAccounts` : la plateforme crée elle-même les comptes (API autonome) ;
 *  désactivé dans Snapify, où les apprenants créent leur compte sur le site (Espace client). `loginUrl` : adresse indiquée dans l'e-mail.
 *  `allowedDomains` : si renseigné, seuls ces domaines d'e-mail peuvent être invités. `scan` : antivirus facultatif appelé sur chaque fichier téléversé. */
export interface ServiceOptions {
  now?: () => Date; jwtSecret?: string; inactiveDays?: number; branding?: () => CertificateBranding;
  mailer?: () => Mailer | null; provisionAccounts?: boolean; loginUrl?: () => string; platformName?: () => string; allowedDomains?: () => string[];
  scan?: (data: Buffer, nom: string) => Promise<boolean>; inviteDays?: number; fileLimits?: Partial<Record<FileKind, number>>;
  /** Tous les quiz sont obligatoires pour publier un cours (un par chapitre + un final). Vrai par défaut ; `false` seulement pour des jeux de données de test. */
  requireQuizzes?: boolean;
}

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 32 signes, sans 0/O/1/I : 256 % 32 = 0 → tirage sans biais
const newCode = () => `CERT-${[...crypto.randomBytes(10)].map((b) => ALPHABET[b % 32]).join('')}`;
const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const certHash = (c: Pick<Certificat, 'code' | 'courseId' | 'apprenantId' | 'apprenantNom' | 'coursTitre' | 'delivreAt'>) =>
  sha(JSON.stringify([c.code, c.courseId, c.apprenantId, c.apprenantNom, c.coursTitre, c.delivreAt]));
export const guestId = (email: string) => `inv_${sha(email).slice(0, 16)}`;
const byPos = <T extends { position: number; createdAt: string }>(a: T, b: T) => a.position - b.position || a.createdAt.localeCompare(b.createdAt);

export interface ImportReport {
  total: number; created: number;
  duplicates: { line: number; email: string; reason: 'dans_le_fichier' | 'deja_inscrit' }[];
  errors: { line: number; message: string }[];
}
/** En-têtes acceptés pour l'import des apprenants (casse et accents indifférents sur les variantes courantes). */
const IMPORT_HEADERS: Record<string, 'nom' | 'prenom' | 'email'> = {
  nom: 'nom', 'nom complet': 'nom', name: 'nom', lastname: 'nom', last_name: 'nom',
  prenom: 'prenom', 'prénom': 'prenom', firstname: 'prenom', first_name: 'prenom',
  email: 'email', 'e-mail': 'email', mail: 'email', courriel: 'email',
};
const dayOf = (iso: string | null) => (iso ? iso.slice(0, 10) : '');

/** État d'un quiz pour un apprenant : `debloque` = ses prérequis sont remplis (leçons du chapitre ; pour le final : toutes les leçons + les quiz de chapitre réussis). */
export interface QuizEtat { quizId: string; kind: 'chapitre' | 'final'; chapterId: string | null; titre: string; requis: boolean; reussi: boolean; debloque: boolean; tentatives: number; meilleurScore: number | null; restantes: number | null; seuil: number }
export interface Resume {
  enrollmentId: string; courseId: string; faites: number; total: number; pourcent: number; leconsFaites: string[];
  /** Le quiz final (forme historique, conservée) ; `quizzes` = tous les quiz du cours (chapitres puis final). */
  quiz: { requis: boolean; reussi: boolean; tentatives: number; meilleurScore: number | null; restantes: number | null; seuil: number | null };
  quizzes: QuizEtat[];
  termine: boolean; termineAt: string | null; certificatId: string | null; certificatCode: string | null;
}

interface Memo { lessons: Map<string, Lesson[]>; quizzes: Map<string, { quiz: Quiz; questions: Question[] }[]> }

export class LmsService {
  private now: () => Date;
  private inactiveDays: number;
  private limits: Record<FileKind, number>;
  constructor(private repo: LmsRepository, private opts: ServiceOptions = {}) {
    this.now = opts.now ?? (() => new Date());
    this.inactiveDays = opts.inactiveDays ?? 14;
    this.limits = { ...FILE_LIMITS, ...(opts.fileLimits ?? {}) };
  }
  private today() { return isoDay(this.now()); }
  /** Journal d'audit : une ligne par action d'administration réussie. Jamais de mot de passe dans `detail`. */
  private async audit(a: Actor, action: string, cible: string, cibleId: string, courseId: string | null, detail = '') {
    await this.repo.audit.insert({ acteurId: a.id, acteurNom: a.nom, acteurRole: a.role, action, cible, cibleId, courseId, detail: detail.replace(/\s+/g, ' ').slice(0, 300) });
  }
  /** Lecture du journal : administrateur et auditeur, du plus récent au plus ancien. */
  async listAudit(a: Actor, raw: unknown) {
    authorize(a, 'audit.read');
    const q = this.parse(S.auditQuery, raw);
    const rows = await this.repo.audit.find({ ...(q.courseId ? { courseId: q.courseId } : {}), ...(q.action ? { action: q.action } : {}) });
    return rows.reverse().slice(0, q.limit); // `find` rend l'ordre d'écriture : on lit à l'envers (deux écritures dans la même milliseconde gardent leur ordre)
  }
  private parse<Z extends z.ZodTypeAny>(schema: Z, data: unknown): z.output<Z> {
    const r = schema.safeParse(data ?? {});
    if (!r.success) throw invalid(r.error.issues[0]?.message ?? 'Données invalides', r.error.issues.map((i) => ({ champ: i.path.join('.'), message: i.message })));
    return r.data;
  }
  /** Identifiants sous lesquels l'acteur apparaît comme apprenant (le sien + ses alias). */
  private ids = (a: Actor) => [a.id, ...(a.aliases ?? [])];
  private owns = (a: Actor, apprenantId: string) => this.ids(a).includes(apprenantId);
  private async mine(a: Actor, courseId?: string): Promise<Enrollment[]> {
    const out: Enrollment[] = [];
    for (const id of this.ids(a)) out.push(...(await this.repo.enrollments.find(courseId ? { courseId, apprenantId: id } : { apprenantId: id })));
    return out;
  }
  private async course(id: string): Promise<Course> { return (await this.repo.courses.get(id)) ?? (() => { throw notFound('Cours'); })(); }
  private async enrollment(id: string): Promise<Enrollment> { return (await this.repo.enrollments.get(id)) ?? (() => { throw notFound('Inscription'); })(); }

  // ───────── Visibilité ─────────
  /** Un brouillon n'existe pas pour ceux qui n'ont aucun droit dessus (« introuvable », pas « interdit »). */
  private async visible(a: Actor, c: Course): Promise<boolean> {
    if (seesAll(a) || canManageCourse(a, c) || c.statut === 'publie') return true;
    return c.statut === 'archive' && (await this.mine(a, c.id)).length > 0;
  }
  private async assertVisible(a: Actor, c: Course) { if (!(await this.visible(a, c))) throw notFound('Cours'); }
  /** La salle Meet et le formulaire d'avis ne sont donnés qu'aux inscrits et aux gestionnaires (comme le contenu des leçons) ; l'horaire reste public. */
  private liveFields(c: Course, show: boolean): Course { return { ...c, meetUrl: show ? (c.meetUrl ?? '') : '', meetHoraire: c.meetHoraire ?? '', feedbackUrl: show ? (c.feedbackUrl ?? '') : '' }; }

  // ───────── Contenu : structure ─────────
  private async chapters(courseId: string): Promise<Chapter[]> { return (await this.repo.chapters.find({ courseId })).filter((c) => !c.archive).sort(byPos); }
  /** Leçons « vivantes » : non archivées, dans un chapitre non archivé. */
  private async lessons(courseId: string): Promise<Lesson[]> {
    const ch = new Set((await this.chapters(courseId)).map((c) => c.id));
    return (await this.repo.lessons.find({ courseId })).filter((l) => !l.archive && ch.has(l.chapterId)).sort(byPos);
  }
  private async activeQuestions(quiz: Quiz): Promise<Question[]> { return (await this.repo.questions.find({ quizId: quiz.id })).filter((q) => !q.archive).sort(byPos); }
  /** Quiz « vivants » d'un cours : un par chapitre non archivé (dans l'ordre des chapitres), puis le quiz final. */
  private async liveQuizzes(courseId: string): Promise<{ quiz: Quiz; questions: Question[] }[]> {
    const chapters = await this.chapters(courseId);
    const all = await this.repo.quizzes.find({ courseId });
    const ordered: Quiz[] = [];
    for (const ch of chapters) { const q = all.find((x) => (x.kind ?? 'final') === 'chapitre' && x.chapterId === ch.id); if (q) ordered.push(q); }
    const fin = all.find((x) => (x.kind ?? 'final') === 'final');
    if (fin) ordered.push(fin);
    return Promise.all(ordered.map(async (quiz) => ({ quiz, questions: await this.activeQuestions(quiz) })));
  }
  private finalQuiz = async (courseId: string) => (await this.repo.quizzes.find({ courseId })).find((q) => (q.kind ?? 'final') === 'final') ?? null;

  // ───────── Cours ─────────
  async createCourse(a: Actor, raw: unknown) {
    authorize(a, 'course.write');
    const d = this.parse(S.courseInput, raw);
    const c = await this.repo.courses.insert({ ...d, statut: 'brouillon', instructeurId: a.id, instructeurNom: a.nom });
    await this.audit(a, 'cours.creer', 'cours', c.id, c.id, c.titre);
    return c;
  }
  async updateCourse(a: Actor, id: string, raw: unknown) {
    const c = await this.course(id);
    authorizeCourse(a, 'course.write', c);
    const patch = this.parse(S.coursePatch, raw);
    const out = (await this.repo.courses.update(id, patch))!;
    await this.audit(a, 'cours.modifier', 'cours', id, id, `champs : ${Object.keys(patch).join(', ')}`);
    return out;
  }
  /** Publier exige au moins une leçon ; repasser en brouillon est refusé dès qu'il existe des inscrits. */
  async setCourseStatut(a: Actor, id: string, raw: unknown) {
    const { statut } = this.parse(S.statutInput, raw);
    const c = await this.course(id);
    authorizeCourse(a, 'course.write', c);
    if (statut === c.statut) return c;
    if (statut === 'publie' && !(await this.lessons(id)).length) throw conflict('Ajoutez au moins une leçon avant de publier le cours');
    if (statut === 'publie' && this.opts.requireQuizzes !== false) {
      // Tous les quiz sont obligatoires : un quiz (avec au moins une question) par chapitre, plus un quiz final.
      const live = await this.liveQuizzes(id);
      const withQ = (k: 'chapitre' | 'final', chapterId?: string) => live.some((x) => (x.quiz.kind ?? 'final') === k && (k === 'final' || x.quiz.chapterId === chapterId) && x.questions.length > 0);
      const missing = (await this.chapters(id)).filter((ch) => !withQ('chapitre', ch.id)).map((ch) => `quiz du chapitre « ${ch.titre} »`);
      if (!withQ('final')) missing.push('quiz final');
      if (missing.length) throw conflict(`Tous les quiz sont obligatoires : ajoutez au moins une question au ${missing.join(', au ')} avant de publier le cours`);
    }
    if (statut === 'brouillon' && (await this.repo.enrollments.find({ courseId: id })).length) throw conflict('Ce cours a des inscrits : archivez-le plutôt que de le repasser en brouillon');
    const out = (await this.repo.courses.update(id, { statut: statut as CourseStatut }))!;
    await this.audit(a, 'cours.statut', 'cours', id, id, `${c.statut} → ${statut}`);
    return out;
  }
  async listCourses(a: Actor) {
    authorize(a, 'read');
    const own = new Map((await this.mine(a)).map((e) => [e.courseId, e]));
    const mine = new Set(own.keys());
    const m = this.memo();
    const out = [];
    for (const c of await this.repo.courses.find()) {
      if (!(seesAll(a) || canManageCourse(a, c) || c.statut === 'publie' || (c.statut === 'archive' && mine.has(c.id)))) continue;
      const lessons = m.lessons.get(c.id) ?? m.lessons.set(c.id, await this.lessons(c.id)).get(c.id)!;
      const manage = seesAll(a) || canManageCourse(a, c);
      out.push({ ...this.liveFields(c, manage || own.has(c.id)), nbLecons: lessons.length, dureeMin: lessons.reduce((s, l) => s + l.dureeMin, 0), inscription: own.has(c.id) ? await this.summary(own.get(c.id)!, m) : null, peutGerer: canManageCourse(a, c), inscrits: manage ? (await this.repo.enrollments.find({ courseId: c.id })).length : null });
    }
    return out.sort((x, y) => x.titre.localeCompare(y.titre));
  }
  /** Structure complète. Les bonnes réponses des quiz ne sortent jamais pour un apprenant ; le contenu des leçons n'est donné qu'aux inscrits et aux gestionnaires. */
  async getCourse(a: Actor, id: string) {
    authorize(a, 'read');
    const c = await this.course(id);
    await this.assertVisible(a, c);
    const manage = canManageCourse(a, c);
    const mine = (await this.mine(a, id))[0] ?? null;
    const showContent = manage || seesAll(a) || !!mine;
    const [chapters, lessons, quizzes] = [await this.chapters(id), await this.lessons(id), await this.liveQuizzes(id)];
    const files = new Map((await this.repo.fichiers.find({ courseId: id })).map((f) => [f.id, f]));
    const mediaView = (m: import('./types').LessonMedia) => (m.type === 'fichier' ? { ...m, fichier: m.fichierId && files.get(m.fichierId)?.statut === 'pret' ? this.fichierView(files.get(m.fichierId)!) : null } : m);
    const quizView = ({ quiz, questions }: { quiz: Quiz; questions: Question[] }) => ({
      ...quiz, kind: quiz.kind ?? 'final', chapterId: quiz.chapterId ?? null,
      questions: questions.map((q) => ({ id: q.id, enonce: q.enonce, choix: q.choix, position: q.position, multiple: q.bonnes.length > 1, ...(manage || seesAll(a) ? { bonnes: q.bonnes } : {}) })),
    });
    const final = quizzes.find((x) => (x.quiz.kind ?? 'final') === 'final');
    return {
      course: this.liveFields(c, showContent), peutGerer: manage,
      chapters: chapters.map((ch) => {
        const cq = quizzes.find((x) => x.quiz.chapterId === ch.id);
        return { ...ch, quiz: cq ? quizView(cq) : null, lessons: lessons.filter((l) => l.chapterId === ch.id).map((l) => ({ ...l, contenu: showContent ? l.contenu : '', fichier: showContent && l.type === 'fichier' && files.get(l.contenu)?.statut === 'pret' ? this.fichierView(files.get(l.contenu)!) : null, medias: showContent ? (l.medias ?? []).map(mediaView) : [], nbMedias: (l.medias ?? []).length })) };
      }),
      quiz: final ? quizView(final) : null,
      inscription: mine ? await this.summary(mine) : null,
    };
  }

  // ───────── Chapitres, leçons ─────────
  async addChapter(a: Actor, raw: unknown) {
    const d = this.parse(S.chapterInput, raw);
    authorizeCourse(a, 'course.write', await this.course(d.courseId));
    const last = (await this.repo.chapters.find({ courseId: d.courseId })).reduce((m, c) => Math.max(m, c.position), 0);
    return this.repo.chapters.insert({ courseId: d.courseId, titre: d.titre, position: last + 1, archive: false });
  }
  private async chapterOf(id: string) { return (await this.repo.chapters.get(id)) ?? (() => { throw notFound('Chapitre'); })(); }
  async updateChapter(a: Actor, id: string, raw: unknown) {
    const ch = await this.chapterOf(id);
    authorizeCourse(a, 'course.write', await this.course(ch.courseId));
    return (await this.repo.chapters.update(id, this.parse(S.chapterPatch, raw)))!;
  }
  async archiveChapter(a: Actor, id: string) {
    const ch = await this.chapterOf(id);
    authorizeCourse(a, 'course.write', await this.course(ch.courseId));
    const out = await this.repo.transaction(async (r) => {
      for (const l of (await r.lessons.find({ chapterId: id })).filter((x) => !x.archive)) await r.lessons.update(l.id, { archive: true });
      return (await r.chapters.update(id, { archive: true }))!;
    });
    await this.audit(a, 'chapitre.archiver', 'chapitre', id, ch.courseId, ch.titre);
    return out;
  }
  async addLesson(a: Actor, raw: unknown) {
    const d = this.parse(S.lessonInput, raw);
    authorizeCourse(a, 'course.write', await this.course(d.courseId));
    const ch = await this.chapterOf(d.chapterId);
    if (ch.courseId !== d.courseId || ch.archive) throw invalid('Chapitre inconnu pour ce cours');
    await this.checkMedias(d.courseId, d.medias);
    await this.checkMainFile(d.courseId, d.type, d.contenu);
    const last = (await this.repo.lessons.find({ chapterId: d.chapterId })).reduce((m, l) => Math.max(m, l.position), 0);
    return this.repo.lessons.insert({ ...d, position: last + 1, archive: false });
  }
  private async lessonOf(id: string) { return (await this.repo.lessons.get(id)) ?? (() => { throw notFound('Leçon'); })(); }
  async updateLesson(a: Actor, id: string, raw: unknown) {
    const l = await this.lessonOf(id);
    authorizeCourse(a, 'course.write', await this.course(l.courseId));
    const p = this.parse(S.lessonPatch, raw);
    // Le contenu est revalidé avec les médias résultants : un texte ne peut être vide que si la leçon garde au moins un média.
    const medias = p.medias ?? l.medias ?? [];
    if (p.medias) await this.checkMedias(l.courseId, p.medias);
    let contenu: string | undefined;
    if (p.contenu !== undefined || p.medias !== undefined) {
      const r = S.parseContenu(l.type, p.contenu ?? l.contenu, medias.length > 0);
      if (!r.ok) throw invalid(r.message);
      if (p.contenu !== undefined) contenu = r.data;
    }
    if (contenu !== undefined) await this.checkMainFile(l.courseId, l.type, contenu);
    return (await this.repo.lessons.update(id, { ...p, ...(contenu !== undefined ? { contenu } : {}) }))!;
  }
  async archiveLesson(a: Actor, id: string) {
    const l = await this.lessonOf(id);
    authorizeCourse(a, 'course.write', await this.course(l.courseId));
    const out = (await this.repo.lessons.update(id, { archive: true }))!;
    await this.audit(a, 'lecon.archiver', 'lecon', id, l.courseId, l.titre);
    return out;
  }

  // ───────── Quiz ─────────
  /** Crée ou met à jour un quiz : celui d'un chapitre (`chapterId`) ou le quiz final du cours (sans `chapterId`) — un seul de chaque. */
  async saveQuiz(a: Actor, raw: unknown) {
    const q = await this.saveQuizCore(a, raw);
    await this.audit(a, 'quiz.enregistrer', 'quiz', q.id, q.courseId, `${q.kind ?? 'final'} — seuil ${q.seuil} %, tentatives ${q.tentativesMax}`);
    return q;
  }
  private async saveQuizCore(a: Actor, raw: unknown) {
    const d = this.parse(S.quizInput, raw);
    authorizeCourse(a, 'course.write', await this.course(d.courseId));
    const all = await this.repo.quizzes.find({ courseId: d.courseId });
    const { courseId, chapterId, titre, ...rest } = d;
    if (chapterId) {
      const ch = await this.chapterOf(chapterId);
      if (ch.courseId !== courseId || ch.archive) throw invalid('Chapitre inconnu pour ce cours');
      const q = all.find((x) => x.chapterId === chapterId);
      if (q) return (await this.repo.quizzes.update(q.id, { ...rest, ...(titre ? { titre } : {}) }))!;
      return this.repo.quizzes.insert({ courseId, titre: titre ?? `Quiz — ${ch.titre}`.slice(0, 120), ...rest, kind: 'chapitre', chapterId });
    }
    const q = all.find((x) => (x.kind ?? 'final') === 'final');
    if (q) return (await this.repo.quizzes.update(q.id, { ...rest, ...(titre ? { titre } : {}) }))!;
    return this.repo.quizzes.insert({ courseId, titre: titre ?? 'Quiz final', ...rest, kind: 'final', chapterId: null });
  }
  /** Ajoute une question à un quiz (`quizId`) ; à défaut, au quiz final du cours (`courseId`, ancienne forme). */
  async addQuestion(a: Actor, raw: unknown) {
    const d = this.parse(S.questionInput, raw);
    const quiz = d.quizId
      ? ((await this.repo.quizzes.get(d.quizId)) ?? (() => { throw notFound('Quiz'); })())
      : ((await this.finalQuiz(d.courseId!)) ?? (() => { throw conflict('Créez d’abord le quiz du cours'); })());
    if (d.courseId && d.courseId !== quiz.courseId) throw invalid('Ce quiz n’appartient pas à ce cours');
    authorizeCourse(a, 'course.write', await this.course(quiz.courseId));
    const last = (await this.repo.questions.find({ quizId: quiz.id })).reduce((m, q) => Math.max(m, q.position), 0);
    return this.repo.questions.insert({ quizId: quiz.id, courseId: quiz.courseId, enonce: d.enonce, choix: d.choix, bonnes: [...d.bonnes].sort((x, y) => x - y), position: last + 1, archive: false });
  }
  private async questionOf(id: string) { return (await this.repo.questions.get(id)) ?? (() => { throw notFound('Question'); })(); }
  async updateQuestion(a: Actor, id: string, raw: unknown) {
    const q = await this.questionOf(id);
    authorizeCourse(a, 'course.write', await this.course(q.courseId));
    const m = this.parse(S.questionComplete, { enonce: q.enonce, choix: q.choix, bonnes: q.bonnes, ...(raw as object) });
    return (await this.repo.questions.update(id, { enonce: m.enonce, choix: m.choix, bonnes: [...m.bonnes].sort((x, y) => x - y) }))!;
  }
  async archiveQuestion(a: Actor, id: string) {
    const q = await this.questionOf(id);
    authorizeCourse(a, 'course.write', await this.course(q.courseId));
    const out = (await this.repo.questions.update(id, { archive: true }))!;
    await this.audit(a, 'question.archiver', 'question', id, q.courseId, q.enonce);
    return out;
  }

  // ───────── Inscriptions et progression ─────────
  private async resolveLearner(email: string, nom: string) {
    const u = (await this.repo.users.find({ email }))[0];
    return { id: u?.id ?? guestId(email), nom: u?.nom ?? nom, email };
  }
  /** Sans nom/e-mail : auto-inscription de l'acteur. Avec nom + e-mail : un gestionnaire du cours inscrit quelqu'un (compte existant, sinon invité). */
  async enroll(a: Actor, raw: unknown) {
    const d = this.parse(S.enrollInput, raw);
    const c = await this.course(d.courseId);
    let learner: { id: string; nom: string; email: string };
    if (d.apprenantEmail) { authorizeCourse(a, 'enroll.manage', c); learner = await this.resolveLearner(d.apprenantEmail, d.apprenantNom ?? ''); }
    else { authorize(a, 'learn'); await this.assertVisible(a, c); learner = { id: a.id, nom: a.nom, email: a.email ?? (await this.repo.users.get(a.id))?.email ?? '' }; }
    if (c.statut !== 'publie') throw conflict('Ce cours n’est pas ouvert aux inscriptions');
    if ((await this.mine({ ...a, id: learner.id, aliases: d.apprenantEmail ? [] : a.aliases }, c.id)).length) throw conflict('Déjà inscrit à ce cours');
    const enr = await this.repo.enrollments.insert({ courseId: c.id, apprenantId: learner.id, apprenantNom: learner.nom, apprenantEmail: learner.email, inscritPar: a.nom, inscritAt: this.now().toISOString(), statut: 'en_cours', termineAt: null });
    if (d.apprenantEmail) await this.audit(a, 'inscription.ajouter', 'inscription', enr.id, c.id, learner.email);
    return enr;
  }
  /** Mémo d'une requête de liste : évite de relire leçons et quiz d'un même cours pour chaque inscription. */
  private memo(): Memo { return { lessons: new Map(), quizzes: new Map() }; }
  private async summary(e: Enrollment, m?: Memo): Promise<Resume> {
    const lessons = m ? (m.lessons.get(e.courseId) ?? m.lessons.set(e.courseId, await this.lessons(e.courseId)).get(e.courseId)!) : await this.lessons(e.courseId);
    const live = new Set(lessons.map((l) => l.id));
    const done = new Set((await this.repo.progressions.find({ enrollmentId: e.id })).map((p) => p.lessonId).filter((id) => live.has(id)));
    const tries = await this.repo.tentatives.find({ enrollmentId: e.id });
    const allDone = lessons.length > 0 && done.size === lessons.length;
    const etats: QuizEtat[] = [];
    const liveQ = m ? (m.quizzes.get(e.courseId) ?? m.quizzes.set(e.courseId, await this.liveQuizzes(e.courseId)).get(e.courseId)!) : await this.liveQuizzes(e.courseId);
    for (const { quiz, questions } of liveQ) {
      const mine = tries.filter((t) => t.quizId === quiz.id);
      const kind = quiz.kind ?? 'final';
      etats.push({
        quizId: quiz.id, kind, chapterId: quiz.chapterId ?? null, titre: quiz.titre, requis: questions.length > 0, reussi: mine.some((t) => t.reussi),
        // Quiz de chapitre : débloqué quand les leçons de CE chapitre sont faites (le final est complété ci-dessous).
        debloque: kind === 'chapitre' ? lessons.filter((l) => l.chapterId === quiz.chapterId).every((l) => done.has(l.id)) : allDone,
        tentatives: mine.length, meilleurScore: mine.length ? Math.max(...mine.map((t) => t.score)) : null, seuil: quiz.seuil,
        restantes: quiz.tentativesMax > 0 ? Math.max(0, quiz.tentativesMax - mine.length) : null,
      });
    }
    // Le quiz final exige aussi que chaque quiz de chapitre (ayant des questions) soit réussi.
    const chaptersOk = etats.filter((x) => x.kind === 'chapitre' && x.requis).every((x) => x.reussi);
    for (const x of etats) if (x.kind === 'final') x.debloque = allDone && chaptersOk;
    const fin = etats.find((x) => x.kind === 'final');
    const cert = (await this.repo.certificats.find({ courseId: e.courseId, apprenantId: e.apprenantId }))[0];
    return {
      enrollmentId: e.id, courseId: e.courseId, faites: done.size, total: lessons.length, pourcent: lessons.length ? Math.floor((100 * done.size) / lessons.length) : 0, leconsFaites: [...done],
      quiz: { requis: !!fin?.requis, reussi: !!fin?.reussi, tentatives: fin?.tentatives ?? 0, meilleurScore: fin?.meilleurScore ?? null, seuil: fin?.seuil ?? null, restantes: fin?.restantes ?? null },
      quizzes: etats,
      termine: e.statut === 'termine', termineAt: e.termineAt, certificatId: cert?.id ?? null, certificatCode: cert?.code ?? null,
    };
  }
  /** Cours terminé = toutes les leçons faites ET chaque quiz (chapitres + final) réussi à son seuil (70 % par défaut ; meilleure tentative retenue).
   *  Délivre alors le certificat, une seule fois. Un apprenant déjà « terminé » le reste, même si le formateur ajoute des quiz ensuite. */
  private async refresh(e: Enrollment): Promise<Resume> {
    const s = await this.summary(e);
    if (e.statut === 'termine' || !(s.total > 0 && s.faites === s.total && s.quizzes.every((q) => !q.requis || q.reussi))) return s;
    const course = await this.course(e.courseId);
    const updated = await this.repo.transaction(async (r) => {
      const done = (await r.enrollments.update(e.id, { statut: 'termine', termineAt: this.now().toISOString() }))!;
      if (!(await r.certificats.find({ courseId: e.courseId, apprenantId: e.apprenantId })).length) {
        let code = newCode();
        while ((await r.certificats.find({ code })).length) code = newCode();
        const base = { code, courseId: e.courseId, apprenantId: e.apprenantId, apprenantNom: e.apprenantNom, coursTitre: course.titre, delivreAt: this.now().toISOString() };
        await r.certificats.insert({ ...base, hash: certHash(base) });
      }
      return done;
    });
    return this.summary(updated);
  }
  async getEnrollment(a: Actor, id: string) {
    authorize(a, 'read');
    const e = await this.enrollment(id);
    const c = await this.course(e.courseId);
    if (!(this.owns(a, e.apprenantId) || seesAll(a) || canManageCourse(a, c))) throw forbidden('Cette inscription ne fait pas partie de votre périmètre');
    return { enrollment: e, coursTitre: c.titre, resume: await this.summary(e) };
  }
  async listEnrollments(a: Actor, courseId?: string) {
    authorize(a, 'read');
    const courses = new Map((await this.repo.courses.find()).map((c) => [c.id, c]));
    const m = this.memo();
    const out = [];
    for (const e of await this.repo.enrollments.find(courseId ? { courseId } : {})) {
      const c = courses.get(e.courseId);
      if (!c || !(this.owns(a, e.apprenantId) || seesAll(a) || canManageCourse(a, c))) continue;
      out.push({ ...e, coursTitre: c.titre, resume: await this.summary(e, m) });
    }
    return out.sort((x, y) => x.coursTitre.localeCompare(y.coursTitre) || x.apprenantNom.localeCompare(y.apprenantNom));
  }
  /** Terminer une leçon : l'apprenant pour lui-même, ou un gestionnaire du cours pour lui (formation en présentiel). Idempotent. */
  async completeLesson(a: Actor, raw: unknown) {
    const d = this.parse(S.completeInput, raw);
    const e = await this.enrollment(d.enrollmentId);
    const c = await this.course(e.courseId);
    const self = this.owns(a, e.apprenantId) && can(a, 'learn');
    if (!self && !(can(a, 'enroll.manage') && canManageCourse(a, c))) throw forbidden('Vous ne pouvez pas enregistrer la progression de cet apprenant');
    const l = await this.lessonOf(d.lessonId);
    if (l.courseId !== e.courseId || !(await this.lessons(e.courseId)).some((x) => x.id === l.id)) throw invalid('Leçon inconnue pour ce cours');
    if (!(await this.repo.progressions.find({ enrollmentId: e.id, lessonId: l.id })).length) {
      try { await this.repo.progressions.insert({ enrollmentId: e.id, courseId: e.courseId, apprenantId: e.apprenantId, lessonId: l.id, faitAt: this.now().toISOString(), saisiPar: a.nom }); }
      catch (err) { if (!(err instanceof Error && err.name === 'LmsError')) throw err; } // course perdue contre un doublon : déjà enregistré
    }
    return this.refresh(e);
  }
  /** Quiz : l'apprenant répond lui-même (ou le formateur saisit ses réponses papier s'il n'a pas de compte) ; le score est calculé ici, jamais dans le navigateur. */
  async submitQuiz(a: Actor, raw: unknown) {
    const d = this.parse(S.submitInput, raw);
    const e = await this.enrollment(d.enrollmentId);
    const self = this.owns(a, e.apprenantId) && can(a, 'learn');
    if (!self && !(can(a, 'enroll.manage') && canManageCourse(a, await this.course(e.courseId)))) throw forbidden('Seul l’apprenant inscrit (ou le formateur du cours, pour un apprenant sans compte) peut passer ce quiz');
    let quiz: Quiz | null;
    if (d.quizId) { quiz = await this.repo.quizzes.get(d.quizId); if (quiz && quiz.courseId !== e.courseId) quiz = null; }
    else quiz = await this.finalQuiz(e.courseId);
    const live = quiz ? (await this.liveQuizzes(e.courseId)).find((x) => x.quiz.id === quiz!.id) : undefined;
    const questions = live?.questions ?? [];
    if (!quiz || !questions.length) throw conflict(d.quizId ? 'Ce quiz n’existe pas ou n’a pas de questions' : 'Ce cours n’a pas de quiz');
    const before = await this.summary(e);
    const etat = before.quizzes.find((x) => x.quizId === quiz!.id)!;
    if (etat.kind === 'chapitre') { if (!etat.debloque) throw conflict('Terminez toutes les leçons du chapitre avant de passer son quiz'); }
    else {
      if (before.faites < before.total) throw conflict('Terminez toutes les leçons avant de passer le quiz');
      if (!etat.debloque) throw conflict('Réussissez d’abord les quiz de chaque chapitre avant le quiz final');
    }
    const tries = (await this.repo.tentatives.find({ enrollmentId: e.id })).filter((t) => t.quizId === quiz!.id);
    if (quiz.tentativesMax > 0 && tries.length >= quiz.tentativesMax) throw conflict('Nombre maximal de tentatives atteint');
    if (d.reponses.length !== questions.length) throw invalid('Répondez à toutes les questions');
    const details = questions.map((q, i) => {
      const given = new Set(d.reponses[i]);
      if ([...given].some((x) => x >= q.choix.length)) throw invalid('Réponse hors des choix proposés');
      return { questionId: q.id, correct: given.size === q.bonnes.length && q.bonnes.every((b) => given.has(b)) };
    });
    const score = Math.round((100 * details.filter((x) => x.correct).length) / details.length);
    const reussi = score >= quiz.seuil;
    await this.repo.tentatives.insert({ quizId: quiz.id, courseId: e.courseId, enrollmentId: e.id, apprenantId: e.apprenantId, numero: tries.length + 1, passeAt: this.now().toISOString(), score, reussi, reponses: d.reponses });
    const resume = await this.refresh(e);
    return { score, reussi, seuil: quiz.seuil, tentative: tries.length + 1, details, resume, quizId: quiz.id, kind: quiz.kind ?? 'final' };
  }

  // ───────── Import / export CSV ─────────
  /** Export du suivi (dans le périmètre de l'acteur) : un cours ou tous. Les cellules commençant par = + - @ sont neutralisées (injection de formules Excel). */
  async exportInscriptionsCsv(a: Actor, courseId?: string) {
    const rows: unknown[][] = [['Apprenant', 'E-mail', 'Cours', 'Inscrit le', 'Leçons faites', 'Leçons au total', 'Progression %', 'Meilleur score quiz %', 'Statut', 'Terminé le', 'Code certificat']];
    for (const e of await this.listEnrollments(a, courseId)) {
      rows.push([e.apprenantNom, e.apprenantEmail, e.coursTitre, dayOf(e.inscritAt), e.resume.faites, e.resume.total, e.resume.pourcent, e.resume.quiz.meilleurScore ?? '', e.statut === 'termine' ? 'Terminé' : 'En cours', dayOf(e.termineAt), e.resume.certificatCode ?? '']);
    }
    return toCsv(rows);
  }
  async exportCertificatsCsv(a: Actor) {
    const rows: unknown[][] = [['Apprenant', 'Cours', 'Délivré le', 'Code', 'Intégrité']];
    for (const c of await this.listCertificats(a)) rows.push([c.apprenantNom, c.coursTitre, dayOf(c.delivreAt), c.code, c.integre ? 'Intact' : 'Altéré']);
    return toCsv(rows);
  }
  /**
   * Import d'apprenants dans un cours publié (CSV ou Excel converti en CSV côté navigateur) : colonnes Nom, Prénom (facultatif), E-mail.
   * Passe par `enroll` : mêmes règles que l'inscription manuelle (compte existant retrouvé par e-mail, sinon invité).
   * `dryRun` valide sans rien écrire. Les lignes déjà inscrites ou en double dans le fichier sont signalées, jamais réinscrites.
   */
  async importInscriptions(a: Actor, raw: unknown): Promise<ImportReport> {
    const d = this.parse(S.importInput, raw);
    const c = await this.course(d.courseId);
    authorizeCourse(a, 'enroll.manage', c);
    if (c.statut !== 'publie') throw conflict('Publiez le cours avant d’importer des inscrits');
    const grid = parseCsv(d.csv);
    if (grid.length < 2) throw invalid('Fichier vide ou sans en-tête');
    if (grid.length > 1001) throw invalid('Import limité à 1 000 lignes');
    const cols = grid[0].map((h) => IMPORT_HEADERS[h.trim().toLowerCase()]);
    if (!cols.includes('email') || !cols.includes('nom')) throw invalid('Colonnes « Nom » et « E-mail » obligatoires (« Prénom » facultative)');
    const report: ImportReport = { total: grid.length - 1, created: 0, duplicates: [], errors: [] };
    const seen = new Set<string>();
    for (let i = 1; i < grid.length; i++) {
      const line = i + 1;
      const rec: Partial<Record<'nom' | 'prenom' | 'email', string>> = {};
      grid[i].forEach((v, k) => { if (cols[k]) rec[cols[k]!] = v.trim(); });
      const email = (rec.email ?? '').toLowerCase();
      const input = { courseId: c.id, apprenantNom: [rec.prenom, rec.nom].filter(Boolean).join(' '), apprenantEmail: email };
      try {
        if (seen.has(email)) { report.duplicates.push({ line, email, reason: 'dans_le_fichier' }); continue; }
        if (d.dryRun) {
          const p = this.parse(S.enrollInput, input);
          const learner = await this.resolveLearner(p.apprenantEmail!, p.apprenantNom ?? '');
          if ((await this.mine({ ...a, id: learner.id, aliases: [] }, c.id)).length) throw conflict('Déjà inscrit à ce cours');
        } else await this.enroll(a, input);
        seen.add(email);
        report.created++;
      } catch (e) {
        if (e instanceof LmsError && e.code === 'conflict') { seen.add(email); report.duplicates.push({ line, email, reason: 'deja_inscrit' }); }
        else report.errors.push({ line, message: e instanceof LmsError ? e.message : 'Ligne invalide' });
      }
    }
    return report;
  }

  // ───────── Certificats ─────────
  private certOk = (c: Certificat) => certHash(c) === c.hash;
  async listCertificats(a: Actor) {
    authorize(a, 'read');
    const courses = new Map((await this.repo.courses.find()).map((c) => [c.id, c]));
    return (await this.repo.certificats.find())
      .filter((c) => this.owns(a, c.apprenantId) || seesAll(a) || (courses.get(c.courseId) && canManageCourse(a, courses.get(c.courseId)!)))
      .map((c) => ({ id: c.id, code: c.code, apprenantNom: c.apprenantNom, coursTitre: c.coursTitre, delivreAt: c.delivreAt, integre: this.certOk(c) }));
  }
  /** Vérification publique : renvoie seulement le nom, le cours, la date et le nom de l'organisme (réglage public du module) — jamais l'e-mail. */
  async verifyCertificat(rawCode: unknown) {
    const code = this.parse(S.codeInput, rawCode);
    const c = (await this.repo.certificats.find({ code }))[0];
    if (!(c && this.certOk(c))) return { valide: false };
    const organisation = this.opts.branding?.().organisation?.trim();
    return { valide: true, apprenantNom: c.apprenantNom, coursTitre: c.coursTitre, delivreAt: c.delivreAt, ...(organisation ? { organisation } : {}) };
  }
  async certificatPdf(a: Actor, id: string) {
    authorize(a, 'read');
    const c = (await this.repo.certificats.get(id)) ?? (() => { throw notFound('Certificat'); })();
    const course = await this.course(c.courseId);
    if (!(this.owns(a, c.apprenantId) || seesAll(a) || canManageCourse(a, course))) throw forbidden('Ce certificat ne fait pas partie de votre périmètre');
    if (!this.certOk(c)) throw conflict('Certificat altéré : son empreinte ne correspond plus');
    const b = this.opts.branding?.() ?? {};
    const base = (b.verifyBase ?? '').trim();
    const verifyUrl = /^https:\/\/[\x21-\x7e]+$/.test(base) ? `${base}${base.includes('?') ? '&' : '?'}code=${c.code}` : undefined;
    const pdf = certificatePdf({ nom: c.apprenantNom, cours: c.coursTitre, date: c.delivreAt, code: c.code, hash: c.hash, organisation: b.organisation?.trim() || undefined, signataire: b.signataire?.trim() || undefined, verifyUrl });
    return { filename: `certificat-${c.code}.pdf`, base64: pdf.toString('base64') };
  }

  // ───────── Fichiers téléversés ─────────
  /** Un média « fichier » doit être un fichier de CE cours, dont le téléversement est terminé et vérifié. */
  private async checkMedias(courseId: string, medias: { type: string; fichierId?: string }[]) {
    for (const m of medias) {
      if (m.type !== 'fichier') continue;
      const f = m.fichierId ? await this.repo.fichiers.get(m.fichierId) : null;
      if (!f || f.courseId !== courseId) throw invalid('Fichier inconnu pour ce cours');
      if (f.statut !== 'pret') throw conflict('Le téléversement de ce fichier n’est pas terminé');
    }
  }
  /** Contenu principal « fichier » : un PDF, un Word, un PowerPoint ou une vidéo de CE cours, téléversement terminé et vérifié. */
  private async checkMainFile(courseId: string, type: string, contenu: string) {
    if (type !== 'fichier') return;
    const f = await this.repo.fichiers.get(contenu);
    if (!f || f.courseId !== courseId) throw invalid('Fichier inconnu pour ce cours');
    if (!(MAIN_FILE_KINDS as readonly string[]).includes(f.kind)) throw invalid('Le contenu principal doit être un fichier PDF, Word (.docx), PowerPoint (.pptx) ou vidéo (mp4, mov, webm)');
    if (f.statut !== 'pret') throw conflict('Le téléversement de ce fichier n’est pas terminé');
  }
  private fichierView = (f: Fichier) => ({ id: f.id, nom: f.nom, kind: f.kind, mime: f.mime, taille: f.taille, nbChunks: f.nbChunks, statut: f.statut });
  private async fichierOf(id: string): Promise<Fichier> { return (await this.repo.fichiers.get(id)) ?? (() => { throw notFound('Fichier'); })(); }
  /** Lecture réservée aux gestionnaires du cours, aux auditeurs/admins et aux INSCRITS (vérifié à chaque morceau, jamais seulement à l'affichage de la page). */
  private async assertCanRead(a: Actor, courseId: string) {
    authorize(a, 'read');
    const c = await this.course(courseId);
    await this.assertVisible(a, c);
    if (!(seesAll(a) || canManageCourse(a, c) || (await this.mine(a, courseId)).length)) throw forbidden('Contenu réservé aux inscrits');
  }

  /** Étape 1 : déclare le fichier (nom, taille). Le type est déduit de l'extension ; le navigateur n'est jamais cru sur le type MIME. */
  async fichierInit(a: Actor, raw: unknown) {
    const d = this.parse(S.fichierInitInput, raw);
    authorizeCourse(a, 'course.write', await this.course(d.courseId));
    const spec = EXTENSIONS[extOf(d.nom)];
    if (!spec) throw invalid('Type de fichier non accepté (mp4, mov, webm, pdf, docx, pptx, png, jpg, gif, webp)');
    const max = this.limits[spec.kind];
    if (d.taille > max) throw invalid(`Fichier trop volumineux : ${Math.floor(max / 1024 / 1024)} Mo maximum pour ce type`);
    const nom = d.nom.replace(/[\\/\u0000-\u001f]/g, '_').slice(0, 200);
    const f = await this.repo.fichiers.insert({ courseId: d.courseId, nom, mime: spec.mime, kind: spec.kind, taille: d.taille, nbChunks: Math.ceil(d.taille / CHUNK_BYTES), statut: 'envoi', sha256: '', envoyePar: a.id, envoyeParNom: a.nom });
    return { ...this.fichierView(f), chunkBytes: CHUNK_BYTES };
  }
  /** Étape 2 (répétée) : un morceau en base64. Renvoyer un morceau l'écrase : un envoi interrompu reprend où il s'est arrêté. */
  async fichierChunk(a: Actor, raw: unknown) {
    const d = this.parse(S.fichierChunkInput, raw);
    const f = await this.fichierOf(d.id);
    authorizeCourse(a, 'course.write', await this.course(f.courseId));
    if (f.envoyePar !== a.id && a.role !== 'admin') throw forbidden('Ce téléversement a été commencé par quelqu’un d’autre');
    if (f.statut !== 'envoi') throw conflict('Ce fichier est déjà complet');
    if (d.index >= f.nbChunks) throw invalid('Morceau hors du fichier');
    const bytes = Buffer.from(d.data, 'base64').length;
    const expected = d.index < f.nbChunks - 1 ? CHUNK_BYTES : f.taille - (f.nbChunks - 1) * CHUNK_BYTES;
    if (bytes !== expected) throw invalid('Taille du morceau inattendue');
    const prev = (await this.repo.fichierChunks.find({ fichierId: f.id, idx: d.index }))[0];
    if (prev) await this.repo.fichierChunks.update(prev.id, { data: d.data }); else await this.repo.fichierChunks.insert({ fichierId: f.id, idx: d.index, data: d.data });
    return { index: d.index, nbChunks: f.nbChunks };
  }
  /** Étape 3 : assemble, VÉRIFIE LE CONTENU (signature du type annoncé), passe l'antivirus s'il est branché, calcule l'empreinte SHA-256. */
  async fichierFinish(a: Actor, raw: unknown) {
    const d = this.parse(S.fichierFinishInput, raw);
    const f = await this.fichierOf(d.id);
    authorizeCourse(a, 'course.write', await this.course(f.courseId));
    if (f.envoyePar !== a.id && a.role !== 'admin') throw forbidden('Ce téléversement a été commencé par quelqu’un d’autre');
    if (f.statut === 'pret') return this.fichierView(f);
    // Un morceau à la fois (jamais tous en mémoire ni dans une même réponse de la base) : une vidéo de 100 Mo pèse ~135 Mo en base64.
    const ext = extOf(f.nom);
    const hash = crypto.createHash('sha256');
    const keep: Buffer[] = [];
    let total = 0, received = 0;
    for (let i = 0; i < f.nbChunks; i++) {
      const c = (await this.repo.fichierChunks.find({ fichierId: f.id, idx: i }))[0];
      if (!c) continue;
      received++;
      const b = Buffer.from(c.data, 'base64'); hash.update(b); total += b.length;
      if (f.kind === 'docx' || f.kind === 'pptx' || this.opts.scan || i === 0) keep.push(b);
    }
    if (received !== f.nbChunks) throw conflict(`Téléversement incomplet : ${received} morceau(x) reçu(s) sur ${f.nbChunks}`);
    if (total !== f.taille) throw invalid('La taille reçue ne correspond pas à la taille annoncée');
    const data = Buffer.concat(keep);
    if (!sniff(data, f.kind, ext)) throw invalid('Le contenu ne correspond pas au type du fichier (extension trompeuse ou fichier corrompu)');
    if (this.opts.scan && !(await this.opts.scan(data, f.nom))) throw invalid('Fichier refusé par l’antivirus');
    return this.fichierView((await this.repo.fichiers.update(f.id, { statut: 'pret', sha256: hash.digest('hex') }))!);
  }
  /** Lit un morceau (base64) d'un fichier prêt : aux inscrits et aux gestionnaires seulement. Le navigateur réassemble et affiche. */
  async fichierRead(a: Actor, raw: unknown) {
    const d = this.parse(S.fichierReadInput, raw);
    const f = await this.fichierOf(d.id);
    await this.assertCanRead(a, f.courseId);
    if (f.statut !== 'pret') throw conflict('Ce fichier n’est pas encore prêt');
    const c = (await this.repo.fichierChunks.find({ fichierId: f.id, idx: d.index }))[0];
    if (!c) throw notFound('Morceau');
    return { ...this.fichierView(f), index: d.index, base64: c.data };
  }
  /** Aperçu d'un .docx : texte des paragraphes (mise en forme non conservée ; l'original reste téléchargeable). */
  async fichierApercu(a: Actor, raw: unknown) {
    const d = this.parse(S.fichierFinishInput, raw);
    const f = await this.fichierOf(d.id);
    await this.assertCanRead(a, f.courseId);
    if (f.statut !== 'pret') throw conflict('Ce fichier n’est pas encore prêt');
    if (f.kind !== 'docx' && f.kind !== 'pptx') throw invalid('Aperçu texte disponible pour les fichiers Word et PowerPoint uniquement');
    const parts: Buffer[] = [];
    for (let i = 0; i < f.nbChunks; i++) { const c = (await this.repo.fichierChunks.find({ fichierId: f.id, idx: i }))[0]; if (c) parts.push(Buffer.from(c.data, 'base64')); }
    const buf = Buffer.concat(parts);
    return { ...this.fichierView(f), paragraphes: f.kind === 'pptx' ? pptxSlides(buf) : docxParagraphs(buf) };
  }

  // ───────── Invitations ─────────
  private async needMailer(): Promise<Mailer> {
    return this.opts.mailer?.() ?? (() => { throw conflict('L’envoi d’e-mails n’est pas configuré : renseignez le service d’e-mail (Brevo) dans les réglages avant d’inviter'); })();
  }
  private invitationView(i: Invitation) {
    const expired = i.statut === 'envoyee' && !!i.expiresAt && i.expiresAt < this.now().toISOString();
    const etat = i.statut === 'envoyee' ? (expired ? 'expiree' : i.emailStatut === 'echec' ? 'echec' : 'envoyee') : i.statut;
    return { id: i.id, email: i.email, nom: i.nom, role: i.role, courseIds: i.courseIds, langue: i.langue, invitedByNom: i.invitedByNom, invitedAt: i.invitedAt, expiresAt: i.expiresAt, lastSentAt: i.lastSentAt, envois: i.envois, statut: i.statut, etat, emailStatut: i.emailStatut, emailErreur: i.emailErreur, activatedAt: i.activatedAt };
  }
  private async sendInvite(inv: Invitation, a: Actor, password: string | undefined, courseTitles: string[]) {
    const mailer = await this.needMailer();
    const msg = invitationMessage({ langue: inv.langue, platform: this.opts.platformName?.() || 'la plateforme de formation', nom: inv.nom, invitedBy: a.nom, loginUrl: this.opts.loginUrl?.() || '', email: inv.email, role: inv.role, password, courses: courseTitles, expireJours: this.opts.inviteDays ?? 7, custom: inv.message?.trim() ? { sujet: inv.sujet ?? '', message: inv.message } : undefined });
    try { await mailer.send(msg); return { emailStatut: 'envoye' as const, emailErreur: '' }; }
    catch (e) { return { emailStatut: 'echec' as const, emailErreur: (e instanceof Error ? e.message : 'Envoi impossible').slice(0, 200) }; }
  }
  /**
   * Invite quelqu'un par e-mail : crée le compte (statut « invité »), génère un mot de passe temporaire (aléatoire cryptographique, haché en base — seul l'e-mail le contient),
   * inscrit aux cours choisis et envoie l'invitation. Le mot de passe expire après 7 jours et doit être changé à la première connexion.
   * L'administrateur peut inviter tous les rôles ; un formateur n'invite que des apprenants, dans ses propres cours. E-mail déjà connu : on inscrit la personne, sans doublon.
   */
  async inviteUser(a: Actor, raw: unknown) {
    authorize(a, 'users.invite');
    const d = this.parse(S.inviteInput, raw);
    if (a.role !== 'admin' && d.role !== 'apprenant') throw forbidden('Seul un administrateur peut inviter un formateur, un auditeur ou un administrateur');
    if (d.role !== 'apprenant' && d.courseIds.length) throw invalid('Seuls les apprenants sont inscrits à des cours');
    const domains = (this.opts.allowedDomains?.() ?? []).map((x) => x.trim().toLowerCase().replace(/^@/, '')).filter(Boolean);
    if (domains.length && !domains.includes(d.email.split('@')[1])) throw invalid(`Seules les adresses ${domains.map((x) => `@${x}`).join(', ')} peuvent être invitées`);
    const courses: Course[] = [];
    for (const id of new Set(d.courseIds)) {
      const c = await this.course(id);
      authorizeCourse(a, 'enroll.manage', c);
      if (c.statut !== 'publie') throw conflict(`Le cours « ${c.titre} » n’est pas publié`);
      courses.push(c);
    }
    await this.needMailer();
    const provision = this.opts.provisionAccounts !== false;
    const message = sanitizeEmailHtml(d.message), sujet = d.sujet.trim();
    if (message && provision && !hasField(message, 'motdepasse')) throw invalid('Votre message doit contenir le champ {motdepasse} : sans lui, la personne ne pourrait pas se connecter');
    if (d.message.trim() && !message) throw invalid('Le message est vide après nettoyage du HTML (scripts et formulaires sont retirés)');
    const known = (await this.repo.users.find({ email: d.email }))[0];
    if (known?.statut === 'annule') throw conflict('Ce compte a été désactivé');
    // Même adresse déjà invitée (compte en attente, déjà actif, ou — dans Snapify, sans création de compte — invitation déjà envoyée) :
    // on AJOUTE seulement les nouveaux cours à ce compte ; ni nouveau compte, ni nouveau mot de passe, ni nouvel e-mail.
    const prior = (await this.repo.invitations.find({ email: d.email })).filter((i) => i.statut === 'envoyee' || i.statut === 'active').pop();
    if (known || prior) {
      let inscrits = 0;
      const nom = known?.nom ?? prior!.nom;
      for (const c of courses) { try { await this.enroll(a, { courseId: c.id, apprenantNom: nom, apprenantEmail: d.email }); inscrits++; } catch (e) { if (!(e instanceof LmsError && e.code === 'conflict')) throw e; } }
      if (prior) await this.repo.invitations.update(prior.id, { courseIds: [...new Set([...prior.courseIds, ...courses.map((c) => c.id)])] });
      return { existant: true as const, inscrits, invitation: null, emailEnvoye: false };
    }
    const now = this.now(), expiresAt = new Date(now.getTime() + (this.opts.inviteDays ?? 7) * 86_400_000).toISOString();
    const password = provision ? generatePassword() : undefined;
    const user = provision ? await this.repo.users.insert({ email: d.email, nom: d.nom, role: d.role, passwordHash: hashPassword(password!), statut: 'invite', mustChangePassword: true, passwordExpiresAt: expiresAt, invitedBy: a.id, lastLoginAt: null }) : null;
    let inv = await this.repo.invitations.insert({ email: d.email, nom: d.nom, role: d.role, courseIds: courses.map((c) => c.id), langue: d.langue, userId: user?.id ?? null, invitedBy: a.id, invitedByNom: a.nom, invitedAt: now.toISOString(), expiresAt: provision ? expiresAt : null, lastSentAt: null, statut: 'envoyee', emailStatut: 'sans_envoi', emailErreur: '', activatedAt: null, envois: 1, sujet: message ? sujet : '', message });
    for (const c of courses) await this.enroll(a, { courseId: c.id, apprenantNom: d.nom, apprenantEmail: d.email });
    const sent = await this.sendInvite(inv, a, password, courses.map((c) => c.titre));
    inv = (await this.repo.invitations.update(inv.id, { ...sent, lastSentAt: sent.emailStatut === 'envoye' ? this.now().toISOString() : null }))!;
    await this.audit(a, 'invitation.envoyer', 'invitation', inv.id, null, `${d.email} (${d.role}), e-mail : ${inv.emailStatut}`);
    return { existant: false as const, inscrits: courses.length, invitation: this.invitationView(inv), emailEnvoye: sent.emailStatut === 'envoye' };
  }
  private async invitationFor(a: Actor, id: string): Promise<Invitation> {
    authorize(a, 'users.invite');
    const inv = (await this.repo.invitations.get(id)) ?? (() => { throw notFound('Invitation'); })();
    if (a.role !== 'admin' && inv.invitedBy !== a.id) throw forbidden('Cette invitation ne fait pas partie de votre périmètre');
    return inv;
  }
  async listInvitations(a: Actor) {
    authorize(a, 'users.invite');
    return (await this.repo.invitations.find()).filter((i) => a.role === 'admin' || i.invitedBy === a.id).map((i) => this.invitationView(i)).sort((x, y) => y.invitedAt.localeCompare(x.invitedAt));
  }
  /** Renvoyer = NOUVEAU mot de passe temporaire (l'ancien est invalidé) et nouveau délai de 7 jours. Impossible une fois l'invitation acceptée ou annulée. */
  async resendInvitation(a: Actor, raw: unknown) {
    const inv = await this.invitationFor(a, this.parse(S.invitationIdInput, raw).id);
    if (inv.statut !== 'envoyee') throw conflict(inv.statut === 'active' ? 'Cette personne s’est déjà connectée' : 'Cette invitation a été annulée');
    await this.needMailer();
    const expiresAt = new Date(this.now().getTime() + (this.opts.inviteDays ?? 7) * 86_400_000).toISOString();
    let password: string | undefined;
    if (inv.userId) { password = generatePassword(); await this.repo.users.update(inv.userId, { passwordHash: hashPassword(password), mustChangePassword: true, passwordExpiresAt: expiresAt, statut: 'invite' }); }
    const titles: string[] = [];
    for (const id of inv.courseIds) titles.push((await this.repo.courses.get(id))?.titre ?? '');
    const sent = await this.sendInvite(inv, a, password, titles.filter(Boolean));
    const out = (await this.repo.invitations.update(inv.id, { ...sent, expiresAt: inv.userId ? expiresAt : null, envois: inv.envois + 1, lastSentAt: sent.emailStatut === 'envoye' ? this.now().toISOString() : inv.lastSentAt }))!;
    await this.audit(a, 'invitation.renvoyer', 'invitation', inv.id, null, `${inv.email}, e-mail : ${out.emailStatut}`);
    return { invitation: this.invitationView(out), emailEnvoye: sent.emailStatut === 'envoye' };
  }
  /** Modèle standard (objet + HTML avec champs) à modifier dans l'éditeur ; sans mot de passe quand la plateforme ne crée pas de compte (Snapify). */
  async invitationModele(a: Actor, raw: unknown) {
    authorize(a, 'users.invite');
    const d = this.parse(S.invitationModeleInput, raw);
    return defaultInviteTemplate(d.langue, this.opts.provisionAccounts !== false);
  }
  /** Aperçu exact de l'e-mail (mêmes fonctions que l'envoi) avec des valeurs d'exemple ; rien n'est envoyé ni enregistré. */
  async invitationApercu(a: Actor, raw: unknown) {
    authorize(a, 'users.invite');
    const d = this.parse(S.invitationApercuInput, raw);
    const titles: string[] = [];
    for (const id of d.courseIds) { const c = await this.repo.courses.get(id); if (c) titles.push(c.titre); }
    const provision = this.opts.provisionAccounts !== false;
    const message = sanitizeEmailHtml(d.message);
    const m = invitationMessage({ langue: d.langue, platform: this.opts.platformName?.() || 'la plateforme de formation', nom: 'Nour Ben Ali', invitedBy: a.nom, loginUrl: this.opts.loginUrl?.() || 'https://exemple.tn/compte/', email: 'nour@exemple.tn', role: d.role, password: provision ? 'Exemple-Mdp-123' : undefined, courses: titles.length ? titles : ['Nom du cours'], expireJours: this.opts.inviteDays ?? 7, custom: message ? { sujet: d.sujet, message } : undefined });
    return { sujet: m.subject, html: m.html, text: m.text, avertissement: message && provision && !hasField(message, 'motdepasse') ? 'Ce message ne contient pas {motdepasse} : l’envoi sera refusé.' : '' };
  }
  /** Annuler : le compte invité ne peut plus se connecter (les inscriptions et l'historique restent). */
  async cancelInvitation(a: Actor, raw: unknown) {
    const inv = await this.invitationFor(a, this.parse(S.invitationIdInput, raw).id);
    if (inv.statut !== 'envoyee') throw conflict('Seule une invitation en attente peut être annulée');
    if (inv.userId) await this.repo.users.update(inv.userId, { statut: 'annule' });
    const out = (await this.repo.invitations.update(inv.id, { statut: 'annulee' }))!;
    await this.audit(a, 'invitation.annuler', 'invitation', inv.id, null, inv.email);
    return this.invitationView(out);
  }

  // ───────── Tableau de bord ─────────
  /** Une requête PAR COURS (poussée au niveau du stockage via `find({ courseId })`) plutôt qu'un chargement de la table
   *  entière des inscriptions/progressions/tentatives : évite un balayage complet de la plateforme à chaque ouverture
   *  du tableau de bord quand le nombre d'inscriptions grandit (PostgreSQL traduit ça en `WHERE course_id = …`). */
  async dashboard(a: Actor) {
    authorize(a, 'read');
    const courses = (await this.repo.courses.find()).filter((c) => seesAll(a) || canManageCourse(a, c));
    const limit = addDays(this.today(), -this.inactiveDays);
    const perCourse = await Promise.all(courses.map(async (c) => {
      const [es, progs, tries, certs] = await Promise.all([
        this.repo.enrollments.find({ courseId: c.id }),
        this.repo.progressions.find({ courseId: c.id }),
        this.repo.tentatives.find({ courseId: c.id }),
        this.repo.certificats.find({ courseId: c.id }),
      ]);
      const best = es.map((e) => Math.max(-1, ...tries.filter((t) => t.enrollmentId === e.id).map((t) => t.score))).filter((s) => s >= 0);
      const inactifs = es.filter((e) => e.statut === 'en_cours' && [e.inscritAt, ...progs.filter((p) => p.enrollmentId === e.id).map((p) => p.faitAt), ...tries.filter((t) => t.enrollmentId === e.id).map((t) => t.passeAt)].sort().at(-1)!.slice(0, 10) < limit).length;
      const termines = es.filter((e) => e.statut === 'termine').length;
      return { id: c.id, titre: c.titre, statut: c.statut, inscrits: es.length, termines, tauxAchevement: es.length ? Math.round((100 * termines) / es.length) : 0, scoreMoyen: best.length ? Math.round(best.reduce((s, x) => s + x, 0) / best.length) : null, inactifs, nbCertificats: certs.length };
    }));
    const rows = perCourse.map(({ nbCertificats: _n, ...r }) => r);
    const inscr = perCourse.reduce((s, r) => s + r.inscrits, 0);
    const fin = perCourse.reduce((s, r) => s + r.termines, 0);
    return {
      global: { cours: courses.length, publies: courses.filter((c) => c.statut === 'publie').length, inscriptions: inscr, termines: fin, tauxAchevement: inscr ? Math.round((100 * fin) / inscr) : 0, certificats: perCourse.reduce((s, r) => s + r.nbCertificats, 0), inactifs: rows.reduce((s, r) => s + r.inactifs, 0) },
      parCours: rows.sort((x, y) => x.titre.localeCompare(y.titre)),
    };
  }

  // ───────── Utilisateurs et authentification ─────────
  async createUser(a: Actor, raw: unknown) {
    authorize(a, 'users.manage');
    const d = this.parse(S.userInput, raw);
    if ((await this.repo.users.find({ email: d.email })).length) throw conflict('Cet e-mail est déjà utilisé');
    const u = await this.repo.users.insert({ email: d.email, nom: d.nom, role: d.role, passwordHash: hashPassword(d.password) });
    await this.audit(a, 'utilisateur.creer', 'utilisateur', u.id, null, `${u.email} (${u.role})`);
    return { id: u.id, email: u.email, nom: u.nom, role: u.role };
  }
  /** Acteur relu en base : rôle et état À JOUR (un compte annulé ou rétrogradé perd ses droits immédiatement, sans attendre l'expiration du jeton). */
  async actorFor(userId: string): Promise<Actor> {
    const u = (await this.repo.users.get(userId)) ?? (() => { throw forbidden('Session invalide ou expirée'); })();
    if (u.statut === 'annule') throw forbidden('Session invalide ou expirée');
    return { id: u.id, nom: u.nom, role: u.role, ...(u.mustChangePassword ? { mustChangePassword: true } : {}) };
  }
  /** Même message pour e-mail inconnu, mot de passe faux et compte annulé (pas d'énumération de comptes). Un compte invité dont le mot de passe temporaire a expiré est refusé
   *  (après vérification du mot de passe). Si le changement de mot de passe est exigé, la session ne permet que de le changer. */
  async login(email: string, password: string) {
    const u = (await this.repo.users.find({ email: String(email).trim().toLowerCase() }))[0];
    // Même coût de calcul que l'e-mail existe ou non (empreinte factice) : le temps de réponse ne révèle pas les comptes.
    const okPwd = await verifyPasswordAsync(String(password).slice(0, 200), u?.passwordHash ?? DUMMY_HASH);
    if (!u || !okPwd || u.statut === 'annule') throw forbidden('Identifiants incorrects');
    if ((u.statut ?? 'actif') === 'invite' && u.passwordExpiresAt && u.passwordExpiresAt < this.now().toISOString()) throw forbidden('Ce mot de passe temporaire a expiré : demandez qu’on vous renvoie l’invitation');
    await this.repo.users.update(u.id, { lastLoginAt: this.now().toISOString() });
    const actor = await this.actorFor(u.id);
    return { token: signToken(actor, this.opts.jwtSecret ?? (() => { throw new Error('LMS_JWT_SECRET manquant'); })()), actor, mustChangePassword: !!actor.mustChangePassword };
  }
  /** Changement de mot de passe (obligatoire à la première connexion d'un invité) : le compte devient « actif » et l'invitation « acceptée ». Renvoie une session normale. */
  async changePassword(a: Actor, raw: unknown) {
    const d = this.parse(S.passwordChangeInput, raw);
    const u = (await this.repo.users.get(a.id)) ?? (() => { throw forbidden('Session invalide ou expirée'); })();
    if (u.statut === 'annule' || !(await verifyPasswordAsync(d.ancien, u.passwordHash))) throw forbidden('Mot de passe actuel incorrect');
    if (d.ancien === d.nouveau) throw invalid('Choisissez un mot de passe différent de l’actuel');
    await this.repo.users.update(u.id, { passwordHash: await hashPasswordAsync(d.nouveau), mustChangePassword: false, statut: 'actif', passwordExpiresAt: null });
    for (const inv of (await this.repo.invitations.find({ userId: u.id })).filter((i) => i.statut === 'envoyee')) await this.repo.invitations.update(inv.id, { statut: 'active', activatedAt: this.now().toISOString() });
    const actor = await this.actorFor(u.id);
    return { token: signToken(actor, this.opts.jwtSecret ?? (() => { throw new Error('LMS_JWT_SECRET manquant'); })()), actor };
  }
}
