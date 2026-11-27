/**
 * Teste l'import d'apprenants avec de VRAIS fichiers (pas des chaînes CSV codées en dur dans un test unitaire) :
 *  - fixtures/apprenants.xlsx           : classeur Excel réel, lu avec `read-excel-file/node` puis converti en CSV
 *                                          EXACTEMENT comme le fait `fileToCsv` dans src/admin/index.tsx (même échappement).
 *  - fixtures/apprenants_semicolon.csv  : fichier CSV réel (BOM UTF-8, séparateur « ; », fins de ligne CRLF, comme un export Excel FR).
 * Exécute le VRAI service (LmsService + dépôt mémoire), pas un mock : lms.importInscriptions() tel qu'appelé par la route serveur.
 * Lancer : npx tsx scripts/test-import-real-files.ts
 * (Remplacez les fichiers dans fixtures/ par vos propres exports pour rejouer ce test avec vos données.)
 */
import { readFileSync } from 'node:fs';
import readXlsxFile from 'read-excel-file/node';
import { LmsService } from '../core/services';
import { memoryRepository } from '../core/memory';
import type { Actor } from '../core/types';

const instr: Actor = { id: 'u-instr', nom: 'Formatrice', role: 'instructeur' };

/** Copie conforme de `fileToCsv` (src/admin/index.tsx) pour la partie .xlsx : même règle d'échappement des cellules. */
function cell(v: unknown): string {
  const t = v == null ? '' : v instanceof Date ? v.toISOString().slice(0, 10) : String(v);
  return /[",;\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
}

function printReport(label: string, r: { total: number; created: number; duplicates: { line: number; email: string; reason: string }[]; errors: { line: number; message: string }[] }) {
  console.log(`\n── ${label} ──`);
  console.log(`  lignes lues : ${r.total}, créées : ${r.created}`);
  for (const d of r.duplicates) console.log(`  doublon  ligne ${d.line} (${d.email}) : ${d.reason}`);
  for (const e of r.errors) console.log(`  erreur   ligne ${e.line} : ${e.message}`);
}

async function main() {
  const lms = new LmsService(memoryRepository(), { jwtSecret: 'test', requireQuizzes: false });
  const course = await lms.createCourse(instr, { titre: 'Bureautique — Session Novembre' });
  const ch = await lms.addChapter(instr, { courseId: course.id, titre: 'Chapitre 1' });
  await lms.addLesson(instr, { courseId: course.id, chapterId: ch.id, titre: 'Introduction', type: 'texte', contenu: 'x' });
  await lms.setCourseStatut(instr, course.id, { statut: 'publie' });

  // ───────── 1) Fichier .xlsx réel ─────────
  const rows = await readXlsxFile('fixtures/apprenants.xlsx');
  const csvFromXlsx = rows.map((r) => r.map(cell).join(',')).join('\r\n');
  console.log('=== apprenants.xlsx → CSV généré par la conversion navigateur ===');
  console.log(csvFromXlsx);

  const dryXlsx = await lms.importInscriptions(instr, { courseId: course.id, csv: csvFromXlsx, dryRun: true });
  printReport('apprenants.xlsx — simulation (dryRun)', dryXlsx);
  console.log(`  (vérifié : aucune écriture — ${(await lms.listEnrollments(instr, course.id)).length} inscrit(s) après la simulation)`);
  const realXlsx = await lms.importInscriptions(instr, { courseId: course.id, csv: csvFromXlsx });
  printReport('apprenants.xlsx — import réel', realXlsx);

  // ───────── 2) Fichier .csv réel (BOM, « ; », CRLF) — avec une apprenante déjà inscrite ─────────
  await lms.enroll(instr, { courseId: course.id, apprenantNom: 'Imen Ben Youssef', apprenantEmail: 'deja.inscrite@gmail.com' });
  const csvFromFile = readFileSync('fixtures/apprenants_semicolon.csv', 'utf8');
  const dryCsv = await lms.importInscriptions(instr, { courseId: course.id, csv: csvFromFile, dryRun: true });
  printReport('apprenants_semicolon.csv — simulation (dryRun)', dryCsv);
  const realCsv = await lms.importInscriptions(instr, { courseId: course.id, csv: csvFromFile });
  printReport('apprenants_semicolon.csv — import réel', realCsv);

  // ───────── Récapitulatif final ─────────
  const list = await lms.listEnrollments(instr, course.id);
  console.log(`\n=== Inscrits au final (${list.length}) ===`);
  for (const e of list.sort((a, b) => a.apprenantNom.localeCompare(b.apprenantNom))) console.log(`  ${e.apprenantNom.padEnd(20)} ${e.apprenantEmail}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
