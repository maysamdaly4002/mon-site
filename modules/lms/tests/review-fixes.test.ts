import { test } from 'node:test';
import assert from 'node:assert/strict';
import { actor, admin, makeService } from './helpers';
import { LmsError } from '../core/errors';
import type { MailMessage } from '../core/mailer';

const rejects = (p: Promise<unknown>, code: LmsError['code'], re?: RegExp) => assert.rejects(p, (e: unknown) => e instanceof LmsError && e.code === code && (!re || re.test(e.message)));
const instr = actor('instructeur', 'u-instr', 'Karim');
const other = actor('instructeur', 'u-other', 'Autre');
const MB = 1024 * 1024;

test('pptx : taille limitée (25 Mo), comme les autres types', async () => {
  const lms = await makeService();
  const c = await lms.createCourse(instr, { titre: 'Cours' });
  await rejects(lms.fichierInit(instr, { courseId: c.id, nom: 'gros.pptx', taille: 26 * MB }), 'validation', /trop volumineux/);
  const ok = await lms.fichierInit(instr, { courseId: c.id, nom: 'ok.pptx', taille: 5 * MB });
  assert.equal(ok.kind, 'pptx');
});

test('téléversement : seul son auteur (ou un administrateur) peut le terminer', async () => {
  const lms = await makeService();
  const c = await lms.createCourse(admin, { titre: 'Cours' });
  const f = await lms.fichierInit(admin, { courseId: c.id, nom: 'a.pdf', taille: 10 });
  // « other » n'est pas le formateur du cours : refusé par le périmètre ; l'auteur différent du même cours est refusé par la règle d'auteur.
  await rejects(lms.fichierFinish(other, { id: f.id }), 'forbidden');
  const mine = await lms.createCourse(instr, { titre: 'Mon cours' });
  const g = await lms.fichierInit(instr, { courseId: mine.id, nom: 'b.pdf', taille: 10 });
  await rejects(lms.fichierFinish(actor('apprenant'), { id: g.id }), 'forbidden');
});

test('connexion : même réponse pour e-mail inconnu et mot de passe faux ; un compte annulé perd sa session', async () => {
  const sent: MailMessage[] = [];
  const lms = await makeService({ mailer: () => ({ async send(m) { sent.push(m); } }), loginUrl: () => 'https://lms.exemple.tn/', allowedDomains: () => [] });
  await rejects(lms.login('inconnu@exemple.tn', 'Whatever123'), 'forbidden', /Identifiants incorrects/);
  await lms.inviteUser(admin, { email: 'nour@exemple.tn', nom: 'Nour Test', role: 'apprenant' });
  const pwd = /Mot de passe temporaire : (\S+)/.exec(sent[0].text)![1];
  await rejects(lms.login('nour@exemple.tn', 'faux-mot-de-passe1'), 'forbidden', /Identifiants incorrects/);
  const { actor: me } = await lms.login('nour@exemple.tn', pwd);
  assert.equal((await lms.actorFor(me.id)).id, me.id);
  const inv = (await lms.listInvitations(admin))[0];
  await lms.cancelInvitation(admin, { id: inv.id });
  await rejects(lms.actorFor(me.id), 'forbidden'); // la session déjà émise ne vaut plus rien
  await rejects(lms.login('nour@exemple.tn', pwd), 'forbidden', /Identifiants incorrects/);
});

test('mot de passe créé par un administrateur : une lettre et un chiffre au moins', async () => {
  const lms = await makeService();
  await rejects(lms.createUser(admin, { email: 'a@exemple.tn', nom: 'A', role: 'apprenant', password: 'uniquementlettres' }), 'validation', /chiffre/);
  await rejects(lms.createUser(admin, { email: 'b@exemple.tn', nom: 'B', role: 'apprenant', password: '1234567890' }), 'validation', /lettre/);
  assert.equal((await lms.createUser(admin, { email: 'c@exemple.tn', nom: 'C', role: 'apprenant', password: 'Motdepasse1' })).email, 'c@exemple.tn');
});

test('texte de leçon et de quiz : « a < b » conservé, vraies balises retirées ; les titres restent nettoyés strictement', async () => {
  const lms = await makeService();
  const c = await lms.createCourse(instr, { titre: 'Maths' });
  const ch = await lms.addChapter(instr, { courseId: c.id, titre: 'Chap' });
  const l = await lms.addLesson(instr, { courseId: c.id, chapterId: ch.id, titre: 'x < y', type: 'texte', contenu: 'Si a < b et x > 3 alors <b>ok</b><script>mal()</script>' });
  assert.equal(l.contenu, 'Si a < b et x > 3 alors okmal()');
  assert.equal(l.titre, 'x  y'); // titre : nettoyage strict conservé
  await lms.saveQuiz(instr, { courseId: c.id });
  const q = await lms.addQuestion(instr, { courseId: c.id, enonce: 'Que vaut 2 < 3 ?', choix: ['vrai', 'faux'], bonnes: [0] });
  assert.equal(q.enonce, 'Que vaut 2 < 3 ?');
});

test('listes : mêmes résultats avec le mémo de leçons et de quiz (plusieurs inscrits, un seul cours lu)', async () => {
  const lms = await makeService();
  const c = await lms.createCourse(instr, { titre: 'Cours' });
  const ch = await lms.addChapter(instr, { courseId: c.id, titre: 'Chap' });
  await lms.addLesson(instr, { courseId: c.id, chapterId: ch.id, titre: 'L1', type: 'texte', contenu: 'a' });
  await lms.setCourseStatut(instr, c.id, { statut: 'publie' });
  for (const n of ['a', 'b', 'c']) await lms.enroll(instr, { courseId: c.id, apprenantNom: `Apprenant ${n}`, apprenantEmail: `${n}@exemple.tn` });
  const rows = await lms.listEnrollments(instr, c.id);
  assert.equal(rows.length, 3);
  assert.ok(rows.every((r) => r.resume.total === 1 && r.resume.faites === 0 && r.resume.pourcent === 0));
});

// ───────── Aperçu sans téléchargement : texte des diapositives PowerPoint ─────────
import crypto from 'node:crypto';
import { CHUNK_BYTES } from '../core/types';
import { pptxSlides } from '../core/files';

/** .zip minimal (entrées non compressées) : assez pour le lecteur de diapositives. */
function zip(files: Record<string, string>): Buffer {
  const locals: Buffer[] = [], central: Buffer[] = []; let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const n = Buffer.from(name), d = Buffer.from(text);
    const lh = Buffer.alloc(30); lh.write('PK\x03\x04', 0, 'binary'); lh.writeUInt16LE(20, 4); lh.writeUInt32LE(d.length, 18); lh.writeUInt32LE(d.length, 22); lh.writeUInt16LE(n.length, 26);
    const ch = Buffer.alloc(46); ch.write('PK\x01\x02', 0, 'binary'); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt32LE(d.length, 20); ch.writeUInt32LE(d.length, 24); ch.writeUInt16LE(n.length, 28); ch.writeUInt32LE(offset, 42);
    locals.push(lh, n, d); central.push(ch, n); offset += 30 + n.length + d.length;
  }
  const dir = Buffer.concat(central), end = Buffer.alloc(22); end.write('PK\x05\x06', 0, 'binary');
  end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10); end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}
const slide = (...lines: string[]) => `<p:sld>${lines.map((l) => `<a:p><a:r><a:t>${l}</a:t></a:r></a:p>`).join('')}</p:sld>`;
const deck = () => zip({
  'ppt/presentation.xml': '<p:presentation/>',
  'ppt/slides/slide10.xml': slide('Dernière'),
  'ppt/slides/slide2.xml': slide('Avantages &amp; limites', 'Souplesse'),
  'ppt/slides/slide1.xml': slide('Cloud computing model'),
});

test('pptxSlides : texte de chaque diapositive, dans l’ordre numérique, entités décodées', () => {
  assert.deepEqual(pptxSlides(deck()), ['Diapositive 1', 'Cloud computing model', 'Diapositive 2', 'Avantages & limites', 'Souplesse', 'Diapositive 10', 'Dernière']);
  assert.deepEqual(pptxSlides(Buffer.from('pas un zip')), []);
});

test('aperçu : un PowerPoint s’affiche dans la page (texte des diapositives), pour un inscrit, sans passer par un téléchargement', async () => {
  const lms = await makeService();
  const c = await lms.createCourse(instr, { titre: 'Cloud' });
  const data = deck();
  const f = await lms.fichierInit(instr, { courseId: c.id, nom: 'cours.pptx', taille: data.length });
  for (let i = 0; i < f.nbChunks; i++) await lms.fichierChunk(instr, { id: f.id, index: i, data: data.subarray(i * CHUNK_BYTES, (i + 1) * CHUNK_BYTES).toString('base64') });
  await lms.fichierFinish(instr, { id: f.id });
  const r = await lms.fichierApercu(instr, { id: f.id });
  assert.equal(r.kind, 'pptx');
  assert.equal(r.paragraphes[0], 'Diapositive 1');
  // Un fichier vidéo n'a pas d'aperçu texte.
  const v = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), crypto.randomBytes(100)]);
  const g = await lms.fichierInit(instr, { courseId: c.id, nom: 'v.mp4', taille: v.length });
  await lms.fichierChunk(instr, { id: g.id, index: 0, data: v.toString('base64') });
  await lms.fichierFinish(instr, { id: g.id });
  await rejects(lms.fichierApercu(instr, { id: g.id }), 'validation');
});
