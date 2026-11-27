import type { InviteLang, Role } from './types';
import type { MailMessage } from './mailer';

export interface InviteMailData {
  langue: InviteLang; platform: string; nom: string; invitedBy: string; loginUrl: string; email: string; role: Role;
  /** Absent quand la plateforme ne crée pas de compte elle-même (Snapify : l'apprenant crée son compte sur le site). */
  password?: string; courses: string[]; expireJours: number;
  /** Message rédigé par l'administrateur (HTML avec champs {nom}, {motdepasse}…). Absent : message standard. */
  custom?: { sujet: string; message: string };
}
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const T = {
  fr: {
    dir: 'ltr', subject: (p: string) => `Vous avez été invité(e) sur ${p}`, hello: (n: string) => `Bonjour ${n},`,
    by: (who: string, p: string) => `${who} vous invite à rejoindre ${p}.`, login: 'Se connecter', email: 'Votre e-mail', pwd: 'Mot de passe temporaire',
    courses: 'Cours auxquels vous êtes inscrit(e)', change: (d: number) => `Vous devrez choisir un nouveau mot de passe à la première connexion. Ce mot de passe temporaire expire dans ${d} jours.`,
    nopwd: 'Créez votre compte avec cette même adresse e-mail : vos cours apparaîtront ensuite automatiquement.', ignore: 'Si vous n’attendiez pas cette invitation, ignorez ce message.',
    roles: { admin: 'administrateur', instructeur: 'formateur', apprenant: 'apprenant', auditeur: 'auditeur' },
  },
  en: {
    dir: 'ltr', subject: (p: string) => `You've been invited to ${p}`, hello: (n: string) => `Hello ${n},`,
    by: (who: string, p: string) => `${who} has invited you to join ${p}.`, login: 'Log in', email: 'Your email', pwd: 'Temporary password',
    courses: 'Courses you are enrolled in', change: (d: number) => `You will be asked to choose a new password the first time you log in. This temporary password expires in ${d} days.`,
    nopwd: 'Create your account with this same email address: your courses will then appear automatically.', ignore: 'If you were not expecting this invitation, ignore this message.',
    roles: { admin: 'administrator', instructeur: 'instructor', apprenant: 'learner', auditeur: 'auditor' },
  },
  ar: {
    dir: 'rtl', subject: (p: string) => `تمت دعوتك إلى ${p}`, hello: (n: string) => `مرحباً ${n}،`,
    by: (who: string, p: string) => `يدعوك ${who} للانضمام إلى ${p}.`, login: 'تسجيل الدخول', email: 'بريدك الإلكتروني', pwd: 'كلمة المرور المؤقتة',
    courses: 'الدورات المسجّل بها', change: (d: number) => `سيُطلب منك اختيار كلمة مرور جديدة عند أول تسجيل دخول. تنتهي صلاحية كلمة المرور المؤقتة بعد ${d} أيام.`,
    nopwd: 'أنشئ حسابك بنفس عنوان البريد الإلكتروني هذا، وستظهر دوراتك تلقائياً.', ignore: 'إذا لم تكن تتوقع هذه الدعوة، تجاهل هذه الرسالة.',
    roles: { admin: 'مدير', instructeur: 'مدرّب', apprenant: 'متعلّم', auditeur: 'مراقب' },
  },
} as const;

/** E-mail d'invitation en français, anglais ou arabe (mise en page de droite à gauche). Tout texte inséré est échappé. */
export function invitationMessage(d: InviteMailData): MailMessage {
  if (d.custom?.message.trim()) {
    const html = renderTemplate(sanitizeEmailHtml(d.custom.message), d, true);
    const sujet = renderTemplate(d.custom.sujet.trim() || T[d.langue].subject('{plateforme}'), d, false).replace(/[\r\n]+/g, ' ').slice(0, 200);
    return { to: d.email, toName: d.nom, subject: sujet, html, text: htmlToText(html) };
  }
  const t = T[d.langue];
  const role = t.roles[d.role];
  const lines = [t.hello(d.nom), t.by(d.invitedBy, d.platform) + ` (${role})`, '', `${t.login} : ${d.loginUrl}`, `${t.email} : ${d.email}`];
  if (d.password) lines.push(`${t.pwd} : ${d.password}`);
  if (d.courses.length) lines.push('', `${t.courses} :`, ...d.courses.map((c) => `- ${c}`));
  lines.push('', d.password ? t.change(d.expireJours) : t.nopwd, '', t.ignore);
  const html = `<div dir="${t.dir}" style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#0f172a;max-width:560px;margin:auto">
<p>${esc(t.hello(d.nom))}</p><p>${esc(t.by(d.invitedBy, d.platform))} <em>(${esc(role)})</em></p>
<p><a href="${esc(d.loginUrl)}" style="display:inline-block;background:#0f172a;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none">${esc(t.login)}</a></p>
<p>${esc(t.email)} : <strong>${esc(d.email)}</strong>${d.password ? `<br>${esc(t.pwd)} : <strong style="font-family:monospace;font-size:16px" dir="ltr">${esc(d.password)}</strong>` : ''}</p>
${d.courses.length ? `<p>${esc(t.courses)} :</p><ul>${d.courses.map((c) => `<li>${esc(c)}</li>`).join('')}</ul>` : ''}
<p style="color:#475569">${esc(d.password ? t.change(d.expireJours) : t.nopwd)}</p><p style="color:#94a3b8;font-size:13px">${esc(t.ignore)}</p></div>`;
  return { to: d.email, toName: d.nom, subject: t.subject(d.platform), html, text: lines.join('\n') };
}

// ───────── Message personnalisé ─────────
/** Champs que l'administrateur peut insérer dans son message ; remplacés à l'envoi (valeurs échappées). */
export const INVITE_FIELDS = ['nom', 'email', 'motdepasse', 'lien', 'cours', 'plateforme', 'invitepar', 'role', 'expiration'] as const;

/** Nettoyage du HTML écrit ou importé par l'administrateur : pas de script, cadre, formulaire, gestionnaire d'événement (onclick…) ni adresse javascript:. */
export function sanitizeEmailHtml(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|iframe|object|embed|applet|textarea|select|button)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '') // balises avec leur contenu
    .replace(/<\/?(?:script|iframe|object|embed|form|input|button|textarea|select|link|meta|base|frame|frameset|applet)\b[^>]*>/gi, '') // balises restantes (ouvrante seule, fermante…)
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/\s(href|src|action|formaction|xlink:href)\s*=\s*("|')\s*(?:javascript|vbscript|data):[^"']*\2/gi, ' $1=$2#$2')
    .trim();
}
export function htmlToText(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<a\b[^>]*href=("|')([^"']*)\1[^>]*>([\s\S]*?)<\/a>/gi, (_m, _q, href, label) => { const l = label.replace(/<[^>]*>/g, '').trim(); return !l || l === href ? href : `${l} : ${href}`; })
    .replace(/<li[^>]*>/gi, '- ').replace(/<\/(p|div|h[1-6]|li|ul|ol|tr|table)>/gi, '\n').replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (e) => ({ '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&nbsp;': ' ' })[e]!)
    .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}
const FIELD = new RegExp(`\\{(${INVITE_FIELDS.join('|')})\\}`, 'g');
export const hasField = (template: string, f: (typeof INVITE_FIELDS)[number]) => template.includes(`{${f}}`);
function fieldValues(d: InviteMailData, html: boolean): Record<(typeof INVITE_FIELDS)[number], string> {
  const t = T[d.langue]; const e = html ? esc : (x: string) => x;
  return {
    nom: e(d.nom), email: e(d.email), motdepasse: d.password ? (html ? `<strong style="font-family:monospace;font-size:16px" dir="ltr">${esc(d.password)}</strong>` : d.password) : '',
    lien: e(d.loginUrl), plateforme: e(d.platform), invitepar: e(d.invitedBy), role: e(t.roles[d.role]), expiration: String(d.expireJours),
    cours: html ? (d.courses.length ? `<ul>${d.courses.map((c) => `<li>${esc(c)}</li>`).join('')}</ul>` : '') : d.courses.map((c) => `- ${c}`).join('\n'),
  };
}
export const renderTemplate = (tpl: string, d: InviteMailData, html: boolean) => { const v = fieldValues(d, html); return tpl.replace(FIELD, (_m, k: (typeof INVITE_FIELDS)[number]) => v[k]); };

/** Modèle standard, modifiable : même contenu que le message automatique, avec des champs {nom}, {motdepasse}… à la place des valeurs. */
export function defaultInviteTemplate(langue: InviteLang, withPassword: boolean): { sujet: string; message: string } {
  const t = T[langue];
  const message = `<div dir="${t.dir}" style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#0f172a;max-width:560px;margin:auto">
<p>${esc(t.hello('{nom}')).replace('&#39;', "'")}</p>
<p>${esc(t.by('{invitepar}', '{plateforme}'))} <em>({role})</em></p>
<p><a href="{lien}" style="display:inline-block;background:#0f172a;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none">${esc(t.login)}</a></p>
<p>${esc(t.email)} : <strong>{email}</strong>${withPassword ? `<br>${esc(t.pwd)} : {motdepasse}` : ''}</p>
<p>${esc(t.courses)} :</p>
{cours}
<p style="color:#475569">${esc(withPassword ? t.change(7).replace(/\b7\b/, '{expiration}') : t.nopwd)}</p>
<p style="color:#94a3b8;font-size:13px">${esc(t.ignore)}</p>
</div>`;
  return { sujet: t.subject('{plateforme}'), message };
}
