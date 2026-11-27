import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { actor, makeService } from './helpers';
import { LmsError } from '../core/errors';
import type { LmsService } from '../core/services';
import { CHUNK_BYTES } from '../core/types';

const rejects = (p: Promise<unknown>, code: LmsError['code'], re?: RegExp) => assert.rejects(p, (e: unknown) => e instanceof LmsError && e.code === code && (!re || re.test(e.message)));
const instr = actor('instructeur', 'u-instr', 'Karim');
const amel = actor('apprenant', 'u-amel', 'Amel');
const pdf = (size = 500) => Buffer.concat([Buffer.from('%PDF-1.4\n'), crypto.randomBytes(size - 9)]);
const mp4 = (size = 500) => Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), crypto.randomBytes(size - 12)]);
const png = (size = 500) => Buffer.concat([Buffer.from([0x89]), Buffer.from('PNG'), crypto.randomBytes(size - 4)]);

async function upload(lms: LmsService, courseId: string, nom: string, data: Buffer, finish = true) {
  const f = await lms.fichierInit(instr, { courseId, nom, taille: data.length });
  for (let i = 0; i < f.nbChunks; i++) await lms.fichierChunk(instr, { id: f.id, index: i, data: data.subarray(i * CHUNK_BYTES, (i + 1) * CHUNK_BYTES).toString('base64') });
  return finish ? lms.fichierFinish(instr, { id: f.id }) : f;
}
async function setup() {
  const lms = await makeService();
  const course = await lms.createCourse(instr, { titre: 'Cours fichier' });
  const ch = await lms.addChapter(instr, { courseId: course.id, titre: 'Chapitre 1' });
  return { lms, course, ch };
}

test('leçon « fichier » : le contenu principal est un PDF téléversé, relu par l’inscrit avec ses métadonnées', async () => {
  const { lms, course, ch } = await setup();
  const f = await upload(lms, course.id, 'support.pdf', pdf());
  const l = await lms.addLesson(instr, { courseId: course.id, chapterId: ch.id, titre: 'Support PDF', type: 'fichier', contenu: f.id, dureeMin: 10 });
  assert.equal(l.type, 'fichier'); assert.equal(l.contenu, f.id);
  await lms.setCourseStatut(instr, course.id, { statut: 'publie' });
  await lms.enroll(amel, { courseId: course.id });
  const d = await lms.getCourse(amel, course.id);
  const lesson = d.chapters[0].lessons[0];
  assert.equal(lesson.fichier?.nom, 'support.pdf'); assert.equal(lesson.fichier?.kind, 'pdf');
  assert.equal((await lms.fichierRead(amel, { id: f.id, index: 0 })).index, 0);
});

test('leçon « fichier » : un non-inscrit ne voit ni le contenu ni le fichier', async () => {
  const { lms, course, ch } = await setup();
  const f = await upload(lms, course.id, 'secret.pdf', pdf());
  await lms.addLesson(instr, { courseId: course.id, chapterId: ch.id, titre: 'L', type: 'fichier', contenu: f.id });
  await lms.setCourseStatut(instr, course.id, { statut: 'publie' });
  const lesson = (await lms.getCourse(amel, course.id)).chapters[0].lessons[0];
  assert.equal(lesson.contenu, ''); assert.equal(lesson.fichier, null);
  await rejects(lms.fichierRead(amel, { id: f.id, index: 0 }), 'forbidden');
});

test('leçon « fichier » : refuse un fichier inconnu, d’un autre cours, inachevé, ou qui n’est ni PDF ni Word', async () => {
  const { lms, course, ch } = await setup();
  const base = { courseId: course.id, chapterId: ch.id, titre: 'L', type: 'fichier' as const };
  await rejects(lms.addLesson(instr, { ...base, contenu: '' }), 'validation');
  await rejects(lms.addLesson(instr, { ...base, contenu: 'inconnu' }), 'validation', /inconnu/);
  await rejects(lms.addLesson(instr, { ...base, contenu: 'https://exemple.tn/a.pdf' }), 'validation');
  const autre = await lms.createCourse(instr, { titre: 'Autre' });
  const ailleurs = await upload(lms, autre.id, 'a.pdf', pdf());
  await rejects(lms.addLesson(instr, { ...base, contenu: ailleurs.id }), 'validation', /inconnu/);
  const partiel = await upload(lms, course.id, 'b.pdf', pdf(), false);
  await rejects(lms.addLesson(instr, { ...base, contenu: partiel.id }), 'conflict', /pas terminé/);
  const image = await upload(lms, course.id, 'c.png', png());
  await rejects(lms.addLesson(instr, { ...base, contenu: image.id }), 'validation', /PDF, Word/);
});

test('leçon « fichier » : on peut remplacer le fichier à la modification, et les liens restent des liens', async () => {
  const { lms, course, ch } = await setup();
  const a = await upload(lms, course.id, 'v1.pdf', pdf()), b = await upload(lms, course.id, 'v2.pdf', pdf());
  const l = await lms.addLesson(instr, { courseId: course.id, chapterId: ch.id, titre: 'L', type: 'fichier', contenu: a.id });
  const maj = await lms.updateLesson(instr, l.id, { contenu: b.id });
  assert.equal(maj.contenu, b.id);
  const image = await upload(lms, course.id, 'x.png', png());
  await rejects(lms.updateLesson(instr, l.id, { contenu: image.id }), 'validation', /PDF, Word/);
  const lien = await lms.addLesson(instr, { courseId: course.id, chapterId: ch.id, titre: 'Lien', type: 'lien', contenu: 'https://exemple.tn' });
  await rejects(lms.updateLesson(instr, lien.id, { contenu: 'pas-une-adresse' }), 'validation');
});

test('leçon « fichier » : une vidéo téléversée (mp4) est acceptée comme contenu principal', async () => {
  const { lms, course, ch } = await setup();
  const v = await upload(lms, course.id, 'cours.mp4', mp4());
  const l = await lms.addLesson(instr, { courseId: course.id, chapterId: ch.id, titre: 'Vidéo', type: 'fichier', contenu: v.id });
  await lms.setCourseStatut(instr, course.id, { statut: 'publie' });
  await lms.enroll(amel, { courseId: course.id });
  assert.equal((await lms.getCourse(amel, course.id)).chapters[0].lessons[0].fichier?.kind, 'video');
  assert.equal(l.contenu, v.id);
});

test('leçon « fichier » : un PowerPoint (.pptx) est accepté, un faux .pptx est refusé', async () => {
  const { lms, course, ch } = await setup();
  const zip = (name: string) => { const nm = Buffer.from(name), lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(26, 26 - 0 + 0); const raw = Buffer.from('x'); lh.writeUInt16LE(nm.length, 26); lh.writeUInt32LE(raw.length, 18); lh.writeUInt32LE(raw.length, 22);
    const ch2 = Buffer.alloc(46); ch2.writeUInt32LE(0x02014b50, 0); ch2.writeUInt32LE(raw.length, 20); ch2.writeUInt32LE(raw.length, 24); ch2.writeUInt16LE(nm.length, 28);
    const off = 30 + nm.length + raw.length, cd = Buffer.concat([ch2, nm]), end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
    return Buffer.concat([lh, nm, raw, cd, end]); };
  const good = await upload(lms, course.id, 'cours.pptx', zip('ppt/presentation.xml'));
  const l = await lms.addLesson(instr, { courseId: course.id, chapterId: ch.id, titre: 'Diapos', type: 'fichier', contenu: good.id });
  assert.equal(l.contenu, good.id);
  await rejects(upload(lms, course.id, 'faux.pptx', zip('word/document.xml')), 'validation', /ne correspond pas/);
});
