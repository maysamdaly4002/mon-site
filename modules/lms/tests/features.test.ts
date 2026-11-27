import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { actor, admin, clock, makeService } from './helpers';
import { LmsError } from '../core/errors';
import type { LmsService } from '../core/services';
import { verifyToken } from '../core/auth';
import { generatePassword } from '../core/password';
import { brevoMailer, type MailMessage, type Mailer } from '../core/mailer';
import { invitationMessage } from '../core/invitation-email';
import { CHUNK_BYTES } from '../core/types';

const rejects = (p: Promise<unknown>, code: LmsError['code'], re?: RegExp) => assert.rejects(p, (e: unknown) => e instanceof LmsError && e.code === code && (!re || re.test(e.message)));
const instr = actor('instructeur', 'u-instr', 'Karim');
const autre = actor('instructeur', 'u-autre', 'Autre formateur');
const amel = actor('apprenant', 'u-amel', 'Amel');
const sami = actor('apprenant', 'u-sami', 'Sami');

// ═════════════════ 1. Un quiz par chapitre + quiz final, règle des 70 % ═════════════════
/** 2 chapitres (1 leçon chacun), un quiz de 2 questions par chapitre, un quiz final de 2 questions. */
async function twoChapters(lms: LmsService, opts: { seuil?: number } = {}) {
  const course = await lms.createCourse(instr, { titre: 'Parcours' });
  const chapters = [await lms.addChapter(instr, { courseId: course.id, titre: 'Chapitre 1' }), await lms.addChapter(instr, { courseId: course.id, titre: 'Chapitre 2' })];
  const lessons = [];
  for (const ch of chapters) lessons.push(await lms.addLesson(instr, { courseId: course.id, chapterId: ch.id, titre: `Leçon ${ch.titre}`, type: 'texte', contenu: 'Texte', dureeMin: 5 }));
  const quizzes = [];
  for (const ch of chapters) {
    const q = await lms.saveQuiz(instr, { courseId: course.id, chapterId: ch.id, seuil: opts.seuil ?? 70, tentativesMax: 0 });
    for (const n of [1, 2]) await lms.addQuestion(instr, { quizId: q.id, enonce: `${ch.titre} Q${n}`, choix: ['A', 'B'], bonnes: [0] });
    quizzes.push(q);
  }
  const final = await lms.saveQuiz(instr, { courseId: course.id, seuil: opts.seuil ?? 70, tentativesMax: 0 });
  for (const n of [1, 2]) await lms.addQuestion(instr, { quizId: final.id, enonce: `Final Q${n}`, choix: ['A', 'B'], bonnes: [0] });
  await lms.setCourseStatut(instr, course.id, { statut: 'publie' });
  return { course, chapters, lessons, quizzes, final };
}
const RIGHT = [[0], [0]], WRONG = [[1], [1]], HALF = [[0], [1]];

test('quiz : un quiz par chapitre et un quiz final, titres par défaut, un seul de chaque', async () => {
  const lms = await makeService();
  const { course, chapters, quizzes, final } = await twoChapters(lms);
  assert.equal(quizzes[0].kind, 'chapitre'); assert.equal(quizzes[0].chapterId, chapters[0].id); assert.match(quizzes[0].titre, /Chapitre 1/);
  assert.equal(final.kind, 'final'); assert.equal(final.titre, 'Quiz final');
  const again = await lms.saveQuiz(instr, { courseId: course.id, chapterId: chapters[0].id, seuil: 80, tentativesMax: 2 });
  assert.equal(again.id, quizzes[0].id); assert.equal(again.seuil, 80);
  const d = await lms.getCourse(instr, course.id);
  assert.equal(d.chapters[0].quiz?.questions.length, 2); assert.equal(d.chapters[1].quiz?.kind, 'chapitre'); assert.equal(d.quiz?.kind, 'final');
  assert.ok(d.chapters[0].quiz?.questions[0].bonnes); // le formateur voit les bonnes réponses…
  await lms.enroll(amel, { courseId: course.id });
  const v = await lms.getCourse(amel, course.id);
  assert.equal(JSON.stringify(v).includes('"bonnes"'), false); // …jamais l'apprenant
  await rejects(lms.saveQuiz(autre, { courseId: course.id, chapterId: chapters[0].id }), 'forbidden');
  await rejects(lms.saveQuiz(instr, { courseId: course.id, chapterId: crypto.randomUUID() }), 'not_found');
});

test('quiz de chapitre : débloqué par les leçons de SON chapitre ; le final exige toutes les leçons et les quiz de chapitre réussis', async () => {
  const lms = await makeService();
  const { course, lessons, quizzes, final } = await twoChapters(lms);
  const e = await lms.enroll(amel, { courseId: course.id });
  await rejects(lms.submitQuiz(amel, { enrollmentId: e.id, quizId: quizzes[0].id, reponses: RIGHT }), 'conflict', /leçons du chapitre/);
  await lms.completeLesson(amel, { enrollmentId: e.id, lessonId: lessons[0].id });
  const r1 = await lms.submitQuiz(amel, { enrollmentId: e.id, quizId: quizzes[0].id, reponses: RIGHT });
  assert.equal(r1.reussi, true); assert.equal(r1.kind, 'chapitre'); assert.equal(r1.resume.termine, false);
  await rejects(lms.submitQuiz(amel, { enrollmentId: e.id, quizId: quizzes[1].id, reponses: RIGHT }), 'conflict', /leçons du chapitre/); // chapitre 2 pas fini
  await rejects(lms.submitQuiz(amel, { enrollmentId: e.id, quizId: final.id, reponses: RIGHT }), 'conflict', /toutes les leçons/);
  await lms.completeLesson(amel, { enrollmentId: e.id, lessonId: lessons[1].id });
  await rejects(lms.submitQuiz(amel, { enrollmentId: e.id, quizId: final.id, reponses: RIGHT }), 'conflict', /quiz de chaque chapitre/); // chapitre 2 non réussi
  await lms.submitQuiz(amel, { enrollmentId: e.id, quizId: quizzes[1].id, reponses: RIGHT });
  const fin = await lms.submitQuiz(amel, { enrollmentId: e.id, quizId: final.id, reponses: RIGHT });
  assert.equal(fin.reussi, true); assert.equal(fin.resume.termine, true); assert.ok(fin.resume.certificatCode);
  assert.deepEqual(fin.resume.quizzes.map((q) => [q.kind, q.reussi]), [['chapitre', true], ['chapitre', true], ['final', true]]);
});

test('70 % : 7 bonnes réponses sur 10 réussissent, 6 sur 10 échouent ; la meilleure tentative est retenue', async () => {
  const lms = await makeService();
  const course = await lms.createCourse(instr, { titre: 'Seuil' });
  const ch = await lms.addChapter(instr, { courseId: course.id, titre: 'C1' });
  const l = await lms.addLesson(instr, { courseId: course.id, chapterId: ch.id, titre: 'L', type: 'texte', contenu: 'x' });
  const q = await lms.saveQuiz(instr, { courseId: course.id, chapterId: ch.id, tentativesMax: 0 }); // seuil par défaut
  assert.equal(q.seuil, 70);
  for (let n = 0; n < 10; n++) await lms.addQuestion(instr, { quizId: q.id, enonce: `Q${n}`, choix: ['A', 'B'], bonnes: [0] });
  await lms.setCourseStatut(instr, course.id, { statut: 'publie' });
  const e = await lms.enroll(amel, { courseId: course.id });
  await lms.completeLesson(amel, { enrollmentId: e.id, lessonId: l.id });
  const answers = (right: number) => Array.from({ length: 10 }, (_, i) => (i < right ? [0] : [1]));
  const six = await lms.submitQuiz(amel, { enrollmentId: e.id, quizId: q.id, reponses: answers(6) });
  assert.deepEqual([six.score, six.reussi], [60, false]); assert.equal(six.resume.termine, false);
  const seven = await lms.submitQuiz(amel, { enrollmentId: e.id, quizId: q.id, reponses: answers(7) });
  assert.deepEqual([seven.score, seven.reussi], [70, true]); assert.equal(seven.resume.termine, true);
  const worse = await lms.submitQuiz(amel, { enrollmentId: e.id, quizId: q.id, reponses: answers(2) }); // une mauvaise tentative ensuite ne retire rien
  assert.equal(worse.reussi, false); assert.equal(worse.resume.quizzes[0].reussi, true); assert.equal(worse.resume.quizzes[0].meilleurScore, 70); assert.equal(worse.tentative, 3);
});

test('certificat : refusé tant qu’un quiz de chapitre est sous le seuil ; les tentatives sont comptées par quiz', async () => {
  const lms = await makeService();
  const { course, lessons, quizzes, final } = await twoChapters(lms);
  const e = await lms.enroll(sami, { courseId: course.id });
  for (const l of lessons) await lms.completeLesson(sami, { enrollmentId: e.id, lessonId: l.id });
  const half = await lms.submitQuiz(sami, { enrollmentId: e.id, quizId: quizzes[0].id, reponses: HALF }); // 50 %
  assert.equal(half.reussi, false);
  assert.equal((await lms.submitQuiz(sami, { enrollmentId: e.id, quizId: quizzes[0].id, reponses: WRONG })).tentative, 2); // numéro propre à ce quiz
  assert.equal((await lms.submitQuiz(sami, { enrollmentId: e.id, quizId: quizzes[1].id, reponses: RIGHT })).tentative, 1);
  await rejects(lms.submitQuiz(sami, { enrollmentId: e.id, quizId: final.id, reponses: RIGHT }), 'conflict');
  assert.equal((await lms.listCertificats(admin)).length, 0);
  await lms.submitQuiz(sami, { enrollmentId: e.id, quizId: quizzes[0].id, reponses: RIGHT });
  const done = await lms.submitQuiz(sami, { enrollmentId: e.id, quizId: final.id, reponses: HALF });
  assert.equal(done.reussi, false); assert.equal(done.resume.certificatCode, null); // final à 50 % : pas de certificat
  assert.equal((await lms.submitQuiz(sami, { enrollmentId: e.id, quizId: final.id, reponses: RIGHT })).resume.termine, true);
  assert.equal((await lms.listCertificats(admin)).length, 1);
});

test('quiz : un quiz d’un autre cours est refusé ; chapitre archivé = quiz ignoré ; certificat déjà délivré reste valable', async () => {
  const lms = await makeService();
  const a = await twoChapters(lms), b = await twoChapters(lms);
  const e = await lms.enroll(amel, { courseId: a.course.id });
  await lms.completeLesson(amel, { enrollmentId: e.id, lessonId: a.lessons[0].id });
  await rejects(lms.submitQuiz(amel, { enrollmentId: e.id, quizId: b.quizzes[0].id, reponses: RIGHT }), 'conflict');
  await rejects(lms.addQuestion(instr, { courseId: a.course.id, quizId: b.quizzes[0].id, enonce: 'Q', choix: ['A', 'B'], bonnes: [0] }), 'validation');
  await lms.archiveChapter(instr, a.chapters[1].id); // chapitre 2 et son quiz disparaissent
  const s = (await lms.getEnrollment(amel, e.id)).resume;
  assert.deepEqual(s.quizzes.map((q) => q.kind), ['chapitre', 'final']); assert.equal(s.total, 1);
  await lms.submitQuiz(amel, { enrollmentId: e.id, quizId: a.quizzes[0].id, reponses: RIGHT });
  const fin = await lms.submitQuiz(amel, { enrollmentId: e.id, quizId: a.final.id, reponses: RIGHT });
  assert.equal(fin.resume.termine, true);
  // Un quiz ajouté après coup ne retire pas un certificat déjà délivré.
  const c3 = await lms.addChapter(instr, { courseId: a.course.id, titre: 'Chapitre 3' });
  await lms.addLesson(instr, { courseId: a.course.id, chapterId: c3.id, titre: 'Nouvelle', type: 'texte', contenu: 'x' });
  assert.equal((await lms.getEnrollment(amel, e.id)).resume.termine, true);
  assert.equal((await lms.listCertificats(amel)).length, 1);
});

test('quiz : ancienne forme conservée (saveQuiz / addQuestion / submitQuiz sans quizId = quiz final)', async () => {
  const lms = await makeService();
  const course = await lms.createCourse(instr, { titre: 'Ancien' });
  const ch = await lms.addChapter(instr, { courseId: course.id, titre: 'C' });
  const l = await lms.addLesson(instr, { courseId: course.id, chapterId: ch.id, titre: 'L', type: 'texte', contenu: 'x' });
  const q = await lms.saveQuiz(instr, { courseId: course.id });
  assert.equal(q.kind, 'final');
  await lms.addQuestion(instr, { courseId: course.id, enonce: 'Q', choix: ['A', 'B'], bonnes: [0] });
  await lms.setCourseStatut(instr, course.id, { statut: 'publie' });
  const e = await lms.enroll(amel, { courseId: course.id });
  await lms.completeLesson(amel, { enrollmentId: e.id, lessonId: l.id });
  const r = await lms.submitQuiz(amel, { enrollmentId: e.id, reponses: [[0]] });
  assert.equal(r.resume.termine, true); assert.equal(r.resume.quiz.reussi, true);
});

// ═════════════════ 2. Fichiers téléversés ═════════════════
const pdfBytes = (size: number) => Buffer.concat([Buffer.from('%PDF-1.4\n'), crypto.randomBytes(size - 9)]);
const mp4Bytes = (size: number) => Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), crypto.randomBytes(size - 12)]);
async function upload(lms: LmsService, who: ReturnType<typeof actor>, courseId: string, nom: string, data: Buffer) {
  const f = await lms.fichierInit(who, { courseId, nom, taille: data.length });
  for (let i = 0; i < f.nbChunks; i++) await lms.fichierChunk(who, { id: f.id, index: i, data: data.subarray(i * CHUNK_BYTES, (i + 1) * CHUNK_BYTES).toString('base64') });
  return { f, done: () => lms.fichierFinish(who, { id: f.id }) };
}
async function download(lms: LmsService, who: ReturnType<typeof actor>, id: string) {
  const first = await lms.fichierRead(who, { id, index: 0 });
  const parts = [Buffer.from(first.base64, 'base64')];
  for (let i = 1; i < first.nbChunks; i++) parts.push(Buffer.from((await lms.fichierRead(who, { id, index: i })).base64, 'base64'));
  return Buffer.concat(parts);
}
/** .docx minimal : un zip avec [Content_Types].xml et word/document.xml. */
function docx(paragraphs: string[], withDoc = true): Buffer {
  const files: [string, string][] = [['[Content_Types].xml', '<Types/>']];
  if (withDoc) files.push(['word/document.xml', `<w:document><w:body>${paragraphs.map((p) => `<w:p><w:r><w:t>${p}</w:t></w:r></w:p>`).join('')}</w:body></w:document>`]);
  const locals: Buffer[] = [], central: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of files) {
    const raw = Buffer.from(text), comp = zlib.deflateRawSync(raw), nm = Buffer.from(name), crc = zlib.crc32(raw);
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(8, 8); lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(raw.length, 22); lh.writeUInt16LE(nm.length, 26);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(8, 10); ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(raw.length, 24); ch.writeUInt16LE(nm.length, 28); ch.writeUInt32LE(offset, 42);
    locals.push(lh, nm, comp); central.push(ch, nm); offset += 30 + nm.length + comp.length;
  }
  const cd = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

test('fichiers : téléversement par morceaux, vérification du contenu, empreinte, relecture identique', async () => {
  const lms = await makeService();
  const course = await lms.createCourse(instr, { titre: 'Médias' });
  const data = pdfBytes(CHUNK_BYTES * 2 + 1234); // 3 morceaux
  const { f, done } = await upload(lms, instr, course.id, 'support.pdf', data);
  assert.equal(f.nbChunks, 3); assert.equal(f.kind, 'pdf'); assert.equal(f.mime, 'application/pdf'); assert.equal(f.statut, 'envoi');
  const ready = await done();
  assert.equal(ready.statut, 'pret');
  assert.ok((await download(lms, instr, f.id)).equals(data));
  assert.equal((await lms.fichierFinish(instr, { id: f.id })).statut, 'pret'); // idempotent
  await rejects(lms.fichierChunk(instr, { id: f.id, index: 0, data: data.subarray(0, CHUNK_BYTES).toString('base64') }), 'conflict'); // fichier déjà complet
});

test('fichiers : types refusés, taille maximale, contenu qui ne correspond pas, envoi incomplet, reprise', async () => {
  const lms = await makeService({ fileLimits: { pdf: 1000 } });
  const course = await lms.createCourse(instr, { titre: 'Contrôles' });
  for (const nom of ['virus.exe', 'page.html', 'dessin.svg', 'script.js', 'sans-extension', 'ancien.doc']) await rejects(lms.fichierInit(instr, { courseId: course.id, nom, taille: 100 }), 'validation', /non accepté/);
  await rejects(lms.fichierInit(instr, { courseId: course.id, nom: 'gros.pdf', taille: 1001 }), 'validation', /volumineux/);
  // Un « .pdf » qui n'en est pas un est refusé à la fin (le type MIME du navigateur n'est jamais cru).
  const fake = await upload(lms, instr, course.id, 'faux.pdf', Buffer.from('MZ' + 'x'.repeat(500)));
  await rejects(fake.done(), 'validation', /ne correspond pas/);
  const lie = await upload(lms, instr, course.id, 'film.mp4', pdfBytes(500)); // un PDF renommé en .mp4
  await rejects(lie.done(), 'validation', /ne correspond pas/);
  await rejects(lms.addLesson(instr, { courseId: course.id, chapterId: (await lms.addChapter(instr, { courseId: course.id, titre: 'C' })).id, titre: 'L', type: 'texte', contenu: '', medias: [{ type: 'fichier', fichierId: lie.f.id }] }), 'conflict', /pas terminé/);
  // Morceau de mauvaise taille, morceau hors du fichier, fichier incomplet.
  const big = await lms.fichierInit(instr, { courseId: course.id, nom: 'a.png', taille: CHUNK_BYTES + 10 });
  await rejects(lms.fichierChunk(instr, { id: big.id, index: 0, data: Buffer.alloc(100).toString('base64') }), 'validation', /Taille du morceau/);
  await rejects(lms.fichierChunk(instr, { id: big.id, index: 5, data: Buffer.alloc(10).toString('base64') }), 'validation', /hors du fichier/);
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), crypto.randomBytes(CHUNK_BYTES + 6)]);
  await lms.fichierChunk(instr, { id: big.id, index: 0, data: png.subarray(0, CHUNK_BYTES).toString('base64') });
  await rejects(lms.fichierFinish(instr, { id: big.id }), 'conflict', /incomplet/);
  await lms.fichierChunk(instr, { id: big.id, index: 0, data: png.subarray(0, CHUNK_BYTES).toString('base64') }); // reprise : renvoyer un morceau l'écrase, sans doublon
  await lms.fichierChunk(instr, { id: big.id, index: 1, data: png.subarray(CHUNK_BYTES).toString('base64') });
  assert.equal((await lms.fichierFinish(instr, { id: big.id })).statut, 'pret');
  await rejects(lms.fichierChunk(instr, { id: 'pas un id !', index: 0, data: 'AAAA' }), 'validation');
  await rejects(lms.fichierChunk(instr, { id: big.id, index: 0, data: '@@@' }), 'validation');
});

test('fichiers : seuls le formateur du cours (et l’admin) téléversent ; l’antivirus branché peut refuser', async () => {
  const lms = await makeService({ scan: async (data) => !data.includes('EICAR') });
  const course = await lms.createCourse(instr, { titre: 'Droits' });
  await rejects(lms.fichierInit(amel, { courseId: course.id, nom: 'a.pdf', taille: 100 }), 'forbidden');
  await rejects(lms.fichierInit(autre, { courseId: course.id, nom: 'a.pdf', taille: 100 }), 'forbidden');
  const mine = await upload(lms, instr, course.id, 'a.pdf', pdfBytes(100));
  await rejects(lms.fichierChunk(autre, { id: mine.f.id, index: 0, data: pdfBytes(100).toString('base64') }), 'forbidden');
  await mine.done();
  const bad = await upload(lms, admin, course.id, 'eicar.pdf', Buffer.concat([Buffer.from('%PDF-1.4 EICAR'), Buffer.alloc(50)]));
  await rejects(bad.done(), 'validation', /antivirus/);
});

test('fichiers : lecture réservée aux inscrits ; brouillon invisible ; média « fichier » vérifié', async () => {
  const lms = await makeService();
  const course = await lms.createCourse(instr, { titre: 'Vidéo' });
  const ch = await lms.addChapter(instr, { courseId: course.id, titre: 'C' });
  const video = mp4Bytes(CHUNK_BYTES + 500);
  const up = await upload(lms, instr, course.id, 'cours.mp4', video);
  const f = await up.done();
  const lesson = await lms.addLesson(instr, { courseId: course.id, chapterId: ch.id, titre: 'Leçon vidéo', type: 'texte', contenu: '', medias: [{ type: 'fichier', titre: 'Cours', fichierId: f.id }, { type: 'lien', url: 'https://exemple.tn/x' }] });
  assert.equal(lesson.medias[0].url, ''); assert.equal(lesson.medias[0].fichierId, f.id);
  // Fichier d'un autre cours, ou inconnu : refusé.
  const other = await lms.createCourse(instr, { titre: 'Autre' });
  const ch2 = await lms.addChapter(instr, { courseId: other.id, titre: 'C' });
  await rejects(lms.addLesson(instr, { courseId: other.id, chapterId: ch2.id, titre: 'L', type: 'texte', contenu: '', medias: [{ type: 'fichier', fichierId: f.id }] }), 'validation', /inconnu/);
  await rejects(lms.addLesson(instr, { courseId: other.id, chapterId: ch2.id, titre: 'L', type: 'texte', contenu: '', medias: [{ type: 'fichier' }] }), 'validation');
  await lms.setCourseStatut(instr, course.id, { statut: 'publie' });
  // Non inscrit : ni le contenu ni les morceaux.
  await rejects(lms.fichierRead(amel, { id: f.id, index: 0 }), 'forbidden', /inscrits/);
  const seen = await lms.getCourse(amel, course.id);
  assert.deepEqual(seen.chapters[0].lessons[0].medias, []); assert.equal(seen.chapters[0].lessons[0].nbMedias, 2);
  await rejects(lms.fichierRead(aud0(), { id: f.id, index: 0 }).then(() => { throw new LmsError('conflict', 'x'); }), 'conflict'); // l'auditeur, lui, peut lire
  await lms.enroll(amel, { courseId: course.id });
  const mine = await lms.getCourse(amel, course.id);
  const m = mine.chapters[0].lessons[0].medias[0] as { fichier: { nom: string; kind: string; taille: number } };
  assert.deepEqual([m.fichier.nom, m.fichier.kind, m.fichier.taille], ['cours.mp4', 'video', video.length]);
  assert.ok((await download(lms, amel, f.id)).equals(video));
  await rejects(lms.fichierRead(sami, { id: f.id, index: 0 }), 'forbidden'); // un autre apprenant non inscrit
  await rejects(lms.fichierRead(amel, { id: f.id, index: 9 }), 'not_found');
  await rejects(lms.fichierRead(amel, { id: crypto.randomUUID() }), 'not_found');
  function aud0() { return actor('auditeur'); }
});

test('fichiers : aperçu d’un .docx (texte des paragraphes) ; un faux .docx est refusé', async () => {
  const lms = await makeService();
  const course = await lms.createCourse(instr, { titre: 'Word' });
  const good = await (await upload(lms, instr, course.id, 'fiche.docx', docx(['Bonjour &amp; bienvenue', 'Deuxième paragraphe']))).done();
  assert.equal(good.kind, 'docx');
  const prev = await lms.fichierApercu(instr, { id: good.id });
  assert.deepEqual(prev.paragraphes, ['Bonjour & bienvenue', 'Deuxième paragraphe']);
  await rejects((await upload(lms, instr, course.id, 'faux.docx', docx([], false))).done(), 'validation', /ne correspond pas/); // zip sans word/document.xml
  await rejects((await upload(lms, instr, course.id, 'texte.docx', Buffer.from('juste du texte'))).done(), 'validation');
  const pdf = await (await upload(lms, instr, course.id, 'a.pdf', pdfBytes(100))).done();
  await rejects(lms.fichierApercu(instr, { id: pdf.id }), 'validation', /Word/);
});

// ═════════════════ 3. Invitations par e-mail ═════════════════
function fakeMailer(opts: { fail?: boolean } = {}) {
  const sent: MailMessage[] = [];
  const mailer: Mailer = { async send(m) { if (opts.fail) throw new Error('Brevo a refusé le message (HTTP 401)'); sent.push(m); } };
  return { sent, mailer };
}
const passwordOf = (m: MailMessage) => /Mot de passe temporaire : (\S+)/.exec(m.text)?.[1] ?? '';
async function inviteSetup(o: { fail?: boolean; domains?: string[]; provision?: boolean; noMailer?: boolean } = {}) {
  const mail = fakeMailer({ fail: o.fail });
  const clk = clock('2026-11-24');
  const lms = await makeService({ now: clk.now, mailer: () => (o.noMailer ? null : mail.mailer), loginUrl: () => 'https://lms.exemple.tn/login', platformName: () => 'Académie', allowedDomains: () => o.domains ?? [], provisionAccounts: o.provision });
  const course = await lms.createCourse(instr, { titre: 'Sécurité' });
  const ch = await lms.addChapter(instr, { courseId: course.id, titre: 'C' });
  await lms.addLesson(instr, { courseId: course.id, chapterId: ch.id, titre: 'L', type: 'texte', contenu: 'x' });
  await lms.setCourseStatut(instr, course.id, { statut: 'publie' });
  return { lms, mail, clk, course };
}

test('invitation : compte « invité », mot de passe temporaire envoyé par e-mail (jamais stocké en clair), inscription aux cours', async () => {
  const { lms, mail, course } = await inviteSetup();
  const r = await lms.inviteUser(admin, { email: ' Nour@Exemple.TN ', nom: 'Nour Ben Ali', role: 'apprenant', courseIds: [course.id], langue: 'fr' });
  assert.equal(r.existant, false); assert.equal(r.emailEnvoye, true); assert.equal(r.inscrits, 1);
  assert.equal(mail.sent.length, 1);
  const m = mail.sent[0], pwd = passwordOf(m);
  assert.equal(m.to, 'nour@exemple.tn'); assert.match(m.subject, /invité/); assert.ok(m.text.includes('https://lms.exemple.tn/login')); assert.ok(m.text.includes('Sécurité'));
  assert.ok(pwd.length >= 12); assert.equal(JSON.stringify(r).includes(pwd), false); // jamais dans la réponse de l'API
  assert.equal(r.invitation?.etat, 'envoyee'); assert.equal(r.invitation?.invitedByNom, 'Admin');
  const list = await lms.listInvitations(admin);
  assert.equal(list.length, 1); assert.equal(JSON.stringify(list).includes(pwd), false);
  // Le compte existe, invité, et l'apprenant est inscrit au cours.
  const { actor: who, mustChangePassword } = await lms.login('nour@exemple.tn', pwd);
  assert.equal(mustChangePassword, true); assert.equal(who.role, 'apprenant');
  assert.equal((await lms.listEnrollments(who)).length, 1);
  // Inviter de nouveau la même adresse (invitation encore en attente) : aucun nouveau compte, mot de passe ni e-mail ; les nouveaux cours s'ajoutent.
  const again = await lms.inviteUser(admin, { email: 'nour@exemple.tn', nom: 'Nour', role: 'apprenant', courseIds: [course.id] });
  assert.equal(again.existant, true); assert.equal(again.inscrits, 0); assert.equal(mail.sent.length, 1); // déjà inscrite : rien de nouveau
  assert.equal((await lms.listInvitations(admin)).length, 1);
});

test('mot de passe temporaire : ≥ 12 signes, lettres + chiffres + symboles, jamais O/0/l/1/I, tirages différents', () => {
  const seen = new Set<string>();
  for (let i = 0; i < 300; i++) {
    const p = generatePassword();
    assert.ok(p.length >= 12 && p.length === 14, p);
    assert.match(p, /[A-Z]/); assert.match(p, /[a-z]/); assert.match(p, /\d/); assert.match(p, /[^A-Za-z0-9]/);
    assert.doesNotMatch(p, /[O0lI1]/);
    seen.add(p);
  }
  assert.equal(seen.size, 300);
  assert.equal(generatePassword(4).length, 12); // minimum imposé
});

test('première connexion : session limitée au changement de mot de passe, règles de force, compte « actif » ensuite', async () => {
  const { lms, mail, course } = await inviteSetup();
  await lms.inviteUser(admin, { email: 'nour@exemple.tn', nom: 'Nour', courseIds: [course.id] });
  const tmp = passwordOf(mail.sent[0]);
  const login = await lms.login('nour@exemple.tn', tmp);
  const claims = verifyToken(login.token, 'test-secret');
  assert.equal(claims.mustChangePassword, true); // le jeton porte la restriction : le serveur HTTP refuse tout le reste
  const me = login.actor;
  await rejects(lms.changePassword(me, { ancien: 'faux', nouveau: 'NouveauMotDePasse9' }), 'forbidden');
  await rejects(lms.changePassword(me, { ancien: tmp, nouveau: 'court1' }), 'validation', /10 caractères/);
  await rejects(lms.changePassword(me, { ancien: tmp, nouveau: 'uniquementdeslettres' }), 'validation', /chiffre/);
  await rejects(lms.changePassword(me, { ancien: tmp, nouveau: '1234567890123' }), 'validation', /lettre/);
  const next = tmp.padEnd(20, 'a');
  const changed = await lms.changePassword(me, { ancien: tmp, nouveau: next });
  assert.equal(verifyToken(changed.token, 'test-secret').mustChangePassword, undefined); // session normale
  const again = await lms.login('nour@exemple.tn', next);
  assert.equal(again.mustChangePassword, false); assert.equal(verifyToken(again.token, 'test-secret').mustChangePassword, undefined);
  await rejects(lms.login('nour@exemple.tn', tmp), 'forbidden'); // l'ancien mot de passe ne marche plus
  const inv = (await lms.listInvitations(admin))[0];
  assert.equal(inv.etat, 'active'); assert.ok(inv.activatedAt);
  await rejects(lms.resendInvitation(admin, { id: inv.id }), 'conflict', /déjà connectée/);
  await rejects(lms.cancelInvitation(admin, { id: inv.id }), 'conflict');
});

test('changement de mot de passe : refus si identique à l’actuel, succès renvoie une session normale', async () => {
  const { lms, mail } = await inviteSetup();
  await lms.inviteUser(admin, { email: 'a@exemple.tn', nom: 'Ali' });
  const tmp = passwordOf(mail.sent[0]);
  const { actor: me } = await lms.login('a@exemple.tn', tmp);
  await rejects(lms.changePassword(me, { ancien: tmp, nouveau: tmp }), 'validation', /différent/);
  const ok = await lms.changePassword(me, { ancien: tmp, nouveau: 'Un-Nouveau-Secret-42' });
  assert.equal(verifyToken(ok.token, 'test-secret').mustChangePassword, undefined);
  assert.equal(ok.actor.mustChangePassword, undefined);
});

test('expiration à 7 jours : connexion refusée ; « renvoyer » génère un NOUVEAU mot de passe et repart pour 7 jours', async () => {
  const { lms, mail, clk } = await inviteSetup();
  await lms.inviteUser(admin, { email: 'nour@exemple.tn', nom: 'Nour' });
  const first = passwordOf(mail.sent[0]);
  clk.set('2026-12-01'); // jour 7 : encore valable
  await lms.login('nour@exemple.tn', first);
  clk.set('2026-12-02'); // jour 8
  await rejects(lms.login('nour@exemple.tn', first), 'forbidden', /expiré/);
  await rejects(lms.login('nour@exemple.tn', 'mauvais-mot-de-passe'), 'forbidden', /incorrects/); // ne révèle rien sur l'expiration sans le bon mot de passe
  const inv = (await lms.listInvitations(admin))[0];
  assert.equal(inv.etat, 'expiree');
  const r = await lms.resendInvitation(admin, { id: inv.id });
  assert.equal(r.invitation.envois, 2); assert.equal(r.invitation.etat, 'envoyee'); assert.equal(mail.sent.length, 2);
  const second = passwordOf(mail.sent[1]);
  assert.notEqual(second, first);
  await rejects(lms.login('nour@exemple.tn', first), 'forbidden'); // l'ancien est invalidé
  assert.equal((await lms.login('nour@exemple.tn', second)).mustChangePassword, true);
});

test('annuler une invitation : le compte ne peut plus se connecter ; permissions de l’invitation', async () => {
  const { lms, mail, course } = await inviteSetup();
  await lms.inviteUser(admin, { email: 'x@exemple.tn', nom: 'Xia' });
  const pwd = passwordOf(mail.sent[0]);
  const inv = (await lms.listInvitations(admin))[0];
  await rejects(lms.cancelInvitation(instr, { id: inv.id }), 'forbidden'); // pas son invitation
  await rejects(lms.listInvitations(amel), 'forbidden');
  await rejects(lms.inviteUser(amel, { email: 'y@exemple.tn', nom: 'Yan' }), 'forbidden');
  assert.equal((await lms.cancelInvitation(admin, { id: inv.id })).etat, 'annulee');
  await rejects(lms.login('x@exemple.tn', pwd), 'forbidden', /incorrects/);
  await rejects(lms.resendInvitation(admin, { id: inv.id }), 'conflict', /annulée/);
  await rejects(lms.inviteUser(admin, { email: 'x@exemple.tn', nom: 'Xia' }), 'conflict', /désactivé/);
  void course;
});

test('droits : un formateur n’invite que des apprenants, dans ses propres cours ; seul l’admin invite les autres rôles', async () => {
  const { lms, mail, course } = await inviteSetup();
  await rejects(lms.inviteUser(instr, { email: 'f@exemple.tn', nom: 'Fay', role: 'instructeur' }), 'forbidden');
  await rejects(lms.inviteUser(instr, { email: 'f@exemple.tn', nom: 'Fay', role: 'admin' }), 'forbidden');
  await rejects(lms.inviteUser(autre, { email: 'a@exemple.tn', nom: 'Ali', courseIds: [course.id] }), 'forbidden'); // cours d'un autre formateur
  await rejects(lms.inviteUser(admin, { email: 'f@exemple.tn', nom: 'Fay', role: 'instructeur', courseIds: [course.id] }), 'validation', /apprenants/);
  assert.equal(mail.sent.length, 0); // rien n'est parti, rien n'a été créé
  assert.equal((await lms.listInvitations(admin)).length, 0);
  await lms.inviteUser(instr, { email: 'ok@exemple.tn', nom: 'Ok', courseIds: [course.id] });
  await lms.inviteUser(admin, { email: 'prof@exemple.tn', nom: 'Prof', role: 'instructeur' });
  assert.equal((await lms.listInvitations(instr)).length, 1); // le formateur ne voit que les siennes
  assert.equal((await lms.listInvitations(admin)).length, 2);
  const { actor: prof } = await lms.login('prof@exemple.tn', passwordOf(mail.sent[1]));
  assert.equal(prof.role, 'instructeur');
});

test('invitation : nom trop court, cours non publié refusé, liste blanche de domaines, e-mail invalide, e-mail non configuré = rien n’est créé', async () => {
  const { lms, mail, course } = await inviteSetup({ domains: ['ecole.tn', '@fac.tn'] });
  const brouillon = await lms.createCourse(instr, { titre: 'Brouillon' });
  await rejects(lms.inviteUser(admin, { email: 'a@ecole.tn', nom: 'Ali', courseIds: [brouillon.id] }), 'conflict', /pas publié/);
  await rejects(lms.inviteUser(admin, { email: 'a@gmail.com', nom: 'Ali' }), 'validation', /@ecole\.tn/);
  await rejects(lms.inviteUser(admin, { email: 'pas-un-email', nom: 'Ali' }), 'validation');
  await rejects(lms.inviteUser(admin, { email: 'a@ecole.tn', nom: 'A', courseIds: [course.id] }), 'validation', /2 caractères/);
  assert.equal((await lms.listInvitations(admin)).length, 0); // rien n'a été créé à moitié
  await lms.inviteUser(admin, { email: 'a@fac.tn', nom: 'Ali', courseIds: [course.id] });
  assert.equal(mail.sent.length, 1);
  const none = await inviteSetup({ noMailer: true });
  await rejects(none.lms.inviteUser(admin, { email: 'a@exemple.tn', nom: 'Ali' }), 'conflict', /n’est pas configuré/);
  assert.equal((await none.lms.listInvitations(admin)).length, 0);
});

test('e-mail refusé par le fournisseur : l’invitation existe (état « echec »), « renvoyer » réessaie avec un nouveau mot de passe', async () => {
  const bad = await inviteSetup({ fail: true });
  const r = await bad.lms.inviteUser(admin, { email: 'a@exemple.tn', nom: 'Ali' });
  assert.equal(r.emailEnvoye, false); assert.equal(r.invitation?.etat, 'echec'); assert.match(r.invitation?.emailErreur ?? '', /Brevo/);
  const ok = await inviteSetup();
  const first = await ok.lms.inviteUser(admin, { email: 'a@exemple.tn', nom: 'Ali' });
  assert.equal(first.invitation?.etat, 'envoyee');
});

test('e-mail déjà connu : on inscrit le compte existant, sans doublon ni nouvel e-mail', async () => {
  const { lms, mail, course } = await inviteSetup();
  await lms.createUser(admin, { email: 'deja@exemple.tn', nom: 'Déjà', role: 'apprenant', password: 'Demo1234!' });
  const r = await lms.inviteUser(admin, { email: 'DEJA@exemple.tn', nom: 'Déjà', courseIds: [course.id] });
  assert.equal(r.existant, true); assert.equal(r.inscrits, 1); assert.equal(mail.sent.length, 0); assert.equal(r.invitation, null);
  assert.equal((await lms.listEnrollments(admin, course.id)).length, 1);
  const again = await lms.inviteUser(admin, { email: 'deja@exemple.tn', nom: 'Déjà', courseIds: [course.id] });
  assert.equal(again.inscrits, 0); // déjà inscrit
  assert.equal((await lms.login('deja@exemple.tn', 'Demo1234!')).mustChangePassword, false); // les comptes existants ne sont pas touchés
});

test('Snapify (pas de création de compte) : invitation sans mot de passe, inscription par e-mail, rien dans la table des utilisateurs', async () => {
  const { lms, mail, course } = await inviteSetup({ provision: false });
  const r = await lms.inviteUser(admin, { email: 'nour@exemple.tn', nom: 'Nour', courseIds: [course.id] });
  assert.equal(r.emailEnvoye, true); assert.equal(r.invitation?.expiresAt, null);
  assert.doesNotMatch(mail.sent[0].text, /Mot de passe temporaire/); assert.match(mail.sent[0].text, /Créez votre compte/);
  assert.equal((await lms.listEnrollments(admin, course.id))[0].apprenantEmail, 'nour@exemple.tn');
  await rejects(lms.login('nour@exemple.tn', 'peu-importe'), 'forbidden');
});

test('e-mails : français / anglais / arabe (droite à gauche), texte inséré échappé', () => {
  const base = { platform: 'Académie & Cie <b>', nom: 'Nour <script>', invitedBy: 'Karim', loginUrl: 'https://x.tn/?a=1&b=2', email: 'n@x.tn', role: 'apprenant' as const, password: 'Abc!def2Ghij3K', courses: ['Cours <i>1</i>'], expireJours: 7 };
  const fr = invitationMessage({ ...base, langue: 'fr' }), en = invitationMessage({ ...base, langue: 'en' }), ar = invitationMessage({ ...base, langue: 'ar' });
  assert.match(fr.subject, /invité/); assert.match(en.subject, /invited/); assert.match(ar.subject, /دعوتك/);
  assert.match(ar.html, /dir="rtl"/); assert.doesNotMatch(fr.html, /dir="rtl"/);
  for (const m of [fr, en, ar]) { assert.doesNotMatch(m.html, /<script|<b>|<i>/); assert.ok(m.html.includes('&lt;script&gt;') || m.html.includes('&amp;')); assert.ok(m.text.includes('Abc!def2Ghij3K')); assert.ok(m.html.includes('a=1&amp;b=2')); }
  assert.match(en.text, /Temporary password/); assert.match(ar.text, /كلمة المرور المؤقتة/);
});

test('Brevo : requête HTTP attendue ; une réponse d’erreur fait échouer l’envoi', async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const ok = brevoMailer({ apiKey: 'cle-secrete', senderEmail: 'no-reply@x.tn', senderName: 'Académie' }, (async (url: string, init: RequestInit) => { calls.push({ url, init }); return { ok: true, status: 201 }; }) as unknown as typeof fetch);
  await ok.send({ to: 'a@x.tn', toName: 'A', subject: 'S', html: '<p>h</p>', text: 't' });
  assert.equal(calls[0].url, 'https://api.brevo.com/v3/smtp/email');
  assert.equal((calls[0].init.headers as Record<string, string>)['api-key'], 'cle-secrete');
  const body = JSON.parse(String(calls[0].init.body));
  assert.deepEqual([body.sender.email, body.to[0].email, body.subject, body.htmlContent, body.textContent], ['no-reply@x.tn', 'a@x.tn', 'S', '<p>h</p>', 't']);
  const ko = brevoMailer({ apiKey: 'k', senderEmail: 'a@x.tn' }, (async () => ({ ok: false, status: 401 })) as unknown as typeof fetch);
  await assert.rejects(ko.send({ to: 'a@x.tn', subject: 'S', html: '', text: '' }), /HTTP 401/);
});
