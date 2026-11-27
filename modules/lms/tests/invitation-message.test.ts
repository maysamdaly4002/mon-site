import { test } from 'node:test';
import assert from 'node:assert/strict';
import { actor, makeService } from './helpers';
import { LmsError } from '../core/errors';
import { defaultInviteTemplate, htmlToText, renderTemplate, sanitizeEmailHtml } from '../core/invitation-email';
import type { MailMessage } from '../core/mailer';

const admin = actor('admin');
const instr = actor('instructeur', 'u-instr', 'Karim');
async function setup(opts: { provisionAccounts?: boolean } = {}) {
  const sent: MailMessage[] = [];
  const lms = await makeService({ ...opts, mailer: () => ({ send: async (m: MailMessage) => { sent.push(m); } }), platformName: () => 'Académie', loginUrl: () => 'https://lms.exemple.tn/login' });
  const c = await lms.createCourse(instr, { titre: 'Sécurité & incendie', description: 'd', niveau: 'debutant' });
  const ch = await lms.addChapter(instr, { courseId: c.id, titre: 'C' });
  await lms.addLesson(instr, { courseId: c.id, chapterId: ch.id, titre: 'L', type: 'texte', contenu: 'x', dureeMin: 5 });
  await lms.setCourseStatut(instr, c.id, { statut: 'publie' });
  return { lms, sent, course: c };
}

test('nettoyage du HTML : scripts, cadres, formulaires, onclick et javascript: retirés ; style et liens conservés', () => {
  const out = sanitizeEmailHtml('<p onclick="x()">Salut</p><script>alert(1)</script><iframe src="https://e.vil"></iframe><a href="javascript:alert(1)">piège</a><a href="https://ok.tn" style="color:red">ok</a><style>p{color:red}</style><form><input name=a></form>');
  assert.ok(!/script|iframe|onclick|javascript:|<form|<input/i.test(out), out);
  assert.ok(out.includes('href="https://ok.tn"') && out.includes('<style>p{color:red}</style>') && out.includes('Salut'));
});

test('champs : valeurs échappées dans le HTML, brutes dans l’objet ; modèle standard avec tous les champs', () => {
  const d = { langue: 'fr' as const, platform: 'A&B', nom: '<b>Nour</b>', invitedBy: 'Admin', loginUrl: 'https://x.tn', email: 'n@x.tn', role: 'apprenant' as const, password: 'Pa<ss>', courses: ['Cours <1>'], expireJours: 7 };
  const html = renderTemplate('<p>{nom} {plateforme} {motdepasse}</p>{cours}', d, true);
  assert.ok(!html.includes('<b>Nour') && html.includes('&lt;b&gt;Nour') && html.includes('A&amp;B') && html.includes('Pa&lt;ss&gt;') && html.includes('<li>Cours &lt;1&gt;</li>'));
  assert.equal(renderTemplate('Bienvenue sur {plateforme}', d, false), 'Bienvenue sur A&B');
  const tpl = defaultInviteTemplate('en', true);
  for (const f of ['{nom}', '{lien}', '{email}', '{motdepasse}', '{cours}', '{invitepar}', '{plateforme}']) assert.ok(tpl.message.includes(f), f);
  assert.ok(!defaultInviteTemplate('fr', false).message.includes('{motdepasse}'));
  assert.match(htmlToText('<p>Bonjour</p><ul><li>A</li></ul><a href="https://x.tn">Ici</a>'), /Bonjour\n- A\n+Ici : https:\/\/x\.tn/);
});

test('invitation avec message personnalisé : envoyé tel quel (champs remplis), conservé et réutilisé par « Renvoyer »', async () => {
  const { lms, sent, course } = await setup();
  const message = '<h2>Bienvenue {nom} !</h2><p>Mot de passe : {motdepasse}</p>{cours}<script>alert(1)</script>';
  const r = await lms.inviteUser(admin, { email: 'nour@exemple.tn', nom: 'Nour', role: 'apprenant', courseIds: [course.id], sujet: 'Bienvenue sur {plateforme}', message });
  assert.equal(r.emailEnvoye, true); assert.equal(sent.length, 1);
  assert.equal(sent[0].subject, 'Bienvenue sur Académie');
  assert.ok(sent[0].html.includes('Bienvenue Nour !') && !sent[0].html.includes('<script') && sent[0].html.includes('Sécurité &amp; incendie'));
  const pwd = /Mot de passe : ([^\s<]+)/.exec(sent[0].text)![1];
  assert.ok(pwd.length >= 12 && (await lms.login('nour@exemple.tn', pwd)).mustChangePassword);
  await lms.resendInvitation(admin, { id: r.invitation!.id });
  assert.equal(sent.length, 2); assert.equal(sent[1].subject, 'Bienvenue sur Académie'); assert.ok(sent[1].html.includes('Bienvenue Nour !'));
  assert.notEqual(/Mot de passe : ([^\s<]+)/.exec(sent[1].text)![1], pwd); // nouveau mot de passe
  assert.equal(JSON.stringify(r).includes(pwd), false);
});

test('message sans {motdepasse} refusé quand le module crée le compte ; accepté dans Snapify (pas de mot de passe)', async () => {
  const a = await setup();
  await assert.rejects(a.lms.inviteUser(admin, { email: 'x@exemple.tn', nom: 'Xavier', message: '<p>Bonjour {nom}</p>' }), (e: unknown) => e instanceof LmsError && e.code === 'validation' && /\{motdepasse\}/.test(e.message));
  assert.equal((await a.lms.listInvitations(admin)).length, 0); // rien n'est créé
  const b = await setup({ provisionAccounts: false });
  const r = await b.lms.inviteUser(admin, { email: 'x@exemple.tn', nom: 'Xavier', message: '<p>Bonjour {nom}, créez votre compte : {lien}</p>' });
  assert.equal(r.emailEnvoye, true); assert.ok(b.sent[0].html.includes('Bonjour Xavier'));
});

test('modèle et aperçu : le modèle standard rend un e-mail complet ; l’aperçu n’envoie rien ; réservé à qui peut inviter', async () => {
  const { lms, sent, course } = await setup();
  const m = await lms.invitationModele(admin, { langue: 'ar' });
  assert.ok(m.message.includes('dir="rtl"') && m.message.includes('{motdepasse}'));
  const p = await lms.invitationApercu(admin, { langue: 'fr', courseIds: [course.id], sujet: m.sujet, message: m.message });
  assert.ok(p.html.includes('Nour Ben Ali') && p.html.includes('Exemple-Mdp-123') && p.html.includes('Sécurité &amp; incendie'));
  assert.equal(p.avertissement, ''); assert.equal(sent.length, 0);
  assert.equal((await lms.invitationApercu(admin, { message: '<p>sans mot de passe</p>' })).avertissement.length > 0, true);
  await assert.rejects(lms.invitationModele(actor('apprenant'), {}), (e: unknown) => e instanceof LmsError && e.code === 'forbidden');
});
