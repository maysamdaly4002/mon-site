import { test } from 'node:test';
import assert from 'node:assert/strict';
import { actor, admin, makeService } from './helpers';
import { LmsError } from '../core/errors';
import type { MailMessage, Mailer } from '../core/mailer';

const rejects = (p: Promise<unknown>, code: LmsError['code']) => assert.rejects(p, (e: unknown) => e instanceof LmsError && e.code === code);
const instr = actor('instructeur', 'u-instr', 'Karim');
const auditeur = actor('auditeur', 'u-aud', 'Audit');
const amel = actor('apprenant', 'u-amel', 'Amel');

async function setup() {
  const sent: MailMessage[] = [];
  const mailer: Mailer = { async send(m) { sent.push(m); } };
  const lms = await makeService({ mailer: () => mailer, loginUrl: () => 'https://lms.exemple.tn/login', platformName: () => 'Académie', provisionAccounts: true });
  return { lms, sent };
}

test('audit : création, modification, publication, archivage et quiz laissent une trace (qui, quoi, quand)', async () => {
  const { lms } = await setup();
  const c = await lms.createCourse(instr, { titre: 'Excel avancé' });
  await lms.updateCourse(instr, c.id, { description: 'Tableaux croisés' });
  const ch = await lms.addChapter(instr, { courseId: c.id, titre: 'Chapitre 1' });
  const l = await lms.addLesson(instr, { courseId: c.id, chapterId: ch.id, titre: 'Leçon 1', type: 'texte', contenu: 'Bonjour' });
  await lms.saveQuiz(instr, { courseId: c.id, chapterId: ch.id, seuil: 70, tentativesMax: 3 });
  await lms.setCourseStatut(instr, c.id, { statut: 'publie' });
  await lms.archiveLesson(instr, l.id);
  const log = await lms.listAudit(admin, {});
  const actions = log.map((e) => e.action).sort();
  assert.deepEqual(actions, ['cours.creer', 'cours.modifier', 'cours.statut', 'lecon.archiver', 'quiz.enregistrer']);
  const statut = log.find((e) => e.action === 'cours.statut')!;
  assert.equal(statut.acteurId, 'u-instr'); assert.equal(statut.acteurNom, 'Karim'); assert.equal(statut.acteurRole, 'instructeur');
  assert.equal(statut.courseId, c.id); assert.match(statut.detail, /brouillon → publie/);
  assert.match(log.find((e) => e.action === 'quiz.enregistrer')!.detail, /chapitre — seuil 70 %/);
  assert.ok(log.every((e) => /^\d{4}-\d\d-\d\dT/.test(e.createdAt)));
});

test('audit : une action refusée ou sans effet ne laisse aucune trace', async () => {
  const { lms } = await setup();
  const c = await lms.createCourse(instr, { titre: 'Cours' });
  const avant = (await lms.listAudit(admin, {})).length;
  await rejects(lms.setCourseStatut(instr, c.id, { statut: 'publie' }), 'conflict');          // aucune leçon
  await rejects(lms.updateCourse(amel, c.id, { titre: 'Piraté' }), 'forbidden');              // pas son cours
  await lms.setCourseStatut(instr, c.id, { statut: 'brouillon' });                             // déjà brouillon : rien ne change
  assert.equal((await lms.listAudit(admin, {})).length, avant);
});

test('audit : invitations, comptes et inscriptions faites par un formateur ; jamais de mot de passe dans le journal', async () => {
  const { lms, sent } = await setup();
  const c = await lms.createCourse(instr, { titre: 'Cours' });
  const ch = await lms.addChapter(instr, { courseId: c.id, titre: 'Ch' });
  await lms.addLesson(instr, { courseId: c.id, chapterId: ch.id, titre: 'L', type: 'texte', contenu: 'x' });
  await lms.setCourseStatut(instr, c.id, { statut: 'publie' });
  const r = await lms.inviteUser(admin, { email: 'nour@exemple.tn', nom: 'Nour Ben Ali', role: 'apprenant', courseIds: [c.id] });
  await lms.resendInvitation(admin, { id: r.invitation!.id });
  await lms.cancelInvitation(admin, { id: r.invitation!.id });
  await lms.createUser(admin, { email: 'aud@exemple.tn', nom: 'Auditeur Test', role: 'auditeur', password: 'Motdepasse-Solide-42' });
  const log = await lms.listAudit(admin, {});
  const actions = log.map((e) => e.action);
  for (const a of ['invitation.envoyer', 'invitation.renvoyer', 'invitation.annuler', 'utilisateur.creer', 'inscription.ajouter']) assert.ok(actions.includes(a), a);
  const dump = JSON.stringify(log);
  for (const m of sent) { const pwd = /(?:Mot de passe|Password)[^:]*:\s*(\S+)/i.exec(m.text)?.[1]; if (pwd) assert.equal(dump.includes(pwd), false); }
  assert.equal(dump.includes('Motdepasse-Solide-42'), false);
});

test('audit : lecture réservée à l’administrateur et à l’auditeur ; filtres par cours et par action ; limite', async () => {
  const { lms } = await setup();
  const a = await lms.createCourse(instr, { titre: 'A' });
  const b = await lms.createCourse(instr, { titre: 'B' });
  await lms.updateCourse(instr, a.id, { description: 'x' });
  await rejects(lms.listAudit(instr, {}), 'forbidden');
  await rejects(lms.listAudit(amel, {}), 'forbidden');
  assert.equal((await lms.listAudit(auditeur, {})).length, 3);
  assert.equal((await lms.listAudit(admin, { courseId: b.id })).length, 1);
  assert.equal((await lms.listAudit(admin, { action: 'cours.modifier' })).length, 1);
  const un = await lms.listAudit(admin, { limit: '1' });                 // paramètre de requête : texte
  assert.equal(un.length, 1); assert.equal(un[0].action, 'cours.modifier'); // le plus récent d'abord
  await rejects(lms.listAudit(admin, { limit: 0 }), 'validation');
});
