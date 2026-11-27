import { test } from 'node:test';
import assert from 'node:assert/strict';
import { actor, makeService } from './helpers';
import { LmsError } from '../core/errors';

const instr = actor('instructeur', 'u-instr', 'Karim');
const conflict = (p: Promise<unknown>, re: RegExp) => assert.rejects(p, (e: unknown) => e instanceof LmsError && e.code === 'conflict' && re.test(e.message));

test('tous les quiz sont obligatoires : un quiz par chapitre + un quiz final, chacun avec au moins une question, pour publier', async () => {
  const lms = await makeService({ requireQuizzes: true });
  const c = await lms.createCourse(instr, { titre: 'Cours', description: 'd', niveau: 'debutant' });
  const ch1 = await lms.addChapter(instr, { courseId: c.id, titre: 'Chapitre 1' });
  const ch2 = await lms.addChapter(instr, { courseId: c.id, titre: 'Chapitre 2' });
  for (const ch of [ch1, ch2]) await lms.addLesson(instr, { courseId: c.id, chapterId: ch.id, titre: 'L', type: 'texte', contenu: 'x', dureeMin: 5 });
  await conflict(lms.setCourseStatut(instr, c.id, { statut: 'publie' }), /Chapitre 1.*Chapitre 2.*quiz final/);

  const q = (extra: object) => ({ courseId: c.id, ...extra });
  const ask = { enonce: 'Q ?', choix: ['A', 'B'], bonnes: [0] };
  await lms.saveQuiz(instr, q({ kind: 'chapitre', chapterId: ch1.id, titre: 'Quiz 1', seuil: 70, tentativesMax: 0 }));
  const quiz1 = (await lms.getCourse(instr, c.id)).chapters[0].quiz!;
  await lms.addQuestion(instr, q({ quizId: quiz1.id, ...ask }));
  await conflict(lms.setCourseStatut(instr, c.id, { statut: 'publie' }), /Chapitre 2.*quiz final/);

  await lms.saveQuiz(instr, q({ kind: 'chapitre', chapterId: ch2.id, titre: 'Quiz 2', seuil: 70, tentativesMax: 0 }));
  const quiz2 = (await lms.getCourse(instr, c.id)).chapters[1].quiz!;
  await lms.addQuestion(instr, q({ quizId: quiz2.id, ...ask }));
  await conflict(lms.setCourseStatut(instr, c.id, { statut: 'publie' }), /quiz final/);

  await lms.saveQuiz(instr, q({ kind: 'final', titre: 'Final', seuil: 70, tentativesMax: 0 }));
  await conflict(lms.setCourseStatut(instr, c.id, { statut: 'publie' }), /quiz final/); // quiz final sans question
  const fin = (await lms.getCourse(instr, c.id)).quiz!;
  await lms.addQuestion(instr, q({ quizId: fin.id, ...ask }));
  assert.equal((await lms.setCourseStatut(instr, c.id, { statut: 'publie' })).statut, 'publie');
});

test('inviter de nouveau la même adresse ajoute des cours à la même personne (aucun nouveau mot de passe ni e-mail)', async () => {
  const sent: string[] = [];
  const lms = await makeService({ mailer: () => ({ send: async (m: { to: string }) => { sent.push(m.to); return { id: 'x' }; } }) as never });
  const mk = async (titre: string) => {
    const c = await lms.createCourse(instr, { titre, description: 'd', niveau: 'debutant' });
    const ch = await lms.addChapter(instr, { courseId: c.id, titre: 'C' });
    await lms.addLesson(instr, { courseId: c.id, chapterId: ch.id, titre: 'L', type: 'texte', contenu: 'x', dureeMin: 5 });
    await lms.setCourseStatut(instr, c.id, { statut: 'publie' });
    return c;
  };
  const a = await mk('Cours A'), b = await mk('Cours B');
  const admin = actor('admin');
  const r1 = await lms.inviteUser(admin, { email: 'x@y.tn', nom: 'Xavier', role: 'apprenant', courseIds: [a.id] });
  assert.equal(r1.existant, false);
  const r2 = await lms.inviteUser(admin, { email: 'x@y.tn', nom: 'Xavier', role: 'apprenant', courseIds: [a.id, b.id] });
  assert.equal(r2.existant, true); assert.equal(r2.inscrits, 1); // B s'ajoute, A était déjà là
  assert.equal(sent.length, 1);
  const inv = (await lms.listInvitations(admin))[0];
  assert.deepEqual([...inv.courseIds].sort(), [a.id, b.id].sort());
});
