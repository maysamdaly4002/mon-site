import http from 'node:http';
import pg from 'pg';
import { LmsError } from '../core/errors';
import { verifyToken } from '../core/auth';
import { brevoMailer } from '../core/mailer';
import { LmsService } from '../core/services';
import { postgresRepository } from '../adapters/postgres/repository';
import { routes } from './routes';
import { makeLimiter } from './public-api';

/**
 * API REST autonome (base relationnelle + authentification) : node:http, sans framework.
 * Variables : DATABASE_URL, LMS_JWT_SECRET (≥ 32 car.), PORT (3000).
 * Les routes sont celles de src/routes.ts, préfixées par /api ; documentation : docs/openapi.yaml.
 */
const secret = process.env.LMS_JWT_SECRET ?? '';
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL manquant');
if (secret.length < 32) throw new Error('LMS_JWT_SECRET manquant ou trop court (32 caractères minimum)');
// Les valeurs d'exemple (README, .env.example) dépassent 32 caractères mais sont publiques : un jeton signé avec elles serait falsifiable.
if (/remplacez|une-longue-valeur|changeme|change-me|example|exemple|0123456789/i.test(secret) || new Set(secret).size < 10) throw new Error('LMS_JWT_SECRET est une valeur d’exemple ou trop prévisible : générez-en une (node -e "console.log(require(\'crypto\').randomBytes(48).toString(\'base64url\'))")');
const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  max: Number(process.env.PGPOOL_MAX ?? 10),
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
  statement_timeout: 15_000,
});
// Une connexion inactive coupée par la base (redémarrage, Neon qui s'endort) ne doit pas faire tomber le processus.
pool.on('error', (e: Error) => console.error('[pg] connexion inactive perdue :', e.message));
// E-mails d'invitation : Brevo (API HTTP) si BREVO_API_KEY et LMS_SENDER_EMAIL sont renseignés ; sinon inviter est refusé avec un message clair.
const mailer = process.env.BREVO_API_KEY && process.env.LMS_SENDER_EMAIL
  ? brevoMailer({ apiKey: process.env.BREVO_API_KEY, senderEmail: process.env.LMS_SENDER_EMAIL, senderName: process.env.LMS_SENDER_NAME, endpoint: process.env.BREVO_API_URL })
  : null;
const lms = new LmsService(postgresRepository(pool), {
  jwtSecret: secret,
  mailer: () => mailer, loginUrl: () => process.env.LMS_LOGIN_URL ?? '', platformName: () => process.env.LMS_PLATFORM_NAME ?? 'la plateforme de formation',
  allowedDomains: () => (process.env.LMS_ALLOWED_DOMAINS ?? '').split(',').map((d) => d.trim()).filter(Boolean),
  branding: () => ({ organisation: process.env.LMS_ORGANISATION, signataire: process.env.LMS_SIGNATORY, verifyBase: process.env.LMS_VERIFY_URL }),
});

const STATUS: Record<LmsError['code'], number> = { validation: 400, forbidden: 403, not_found: 404, conflict: 409, unauthenticated: 401 };
const HEADERS = {
  'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
  'Referrer-Policy': 'no-referrer', 'Cross-Origin-Resource-Policy': 'same-site', 'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
};
const send = (res: http.ServerResponse, status: number, body: unknown, type = 'application/json; charset=utf-8') => {
  res.writeHead(status, { ...HEADERS, 'Content-Type': type });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
};
const fail = (res: http.ServerResponse, status: number, code: string, message: string, details?: unknown) => send(res, status, { error: { code, message, details } });

async function readJson(req: http.IncomingMessage, max = 1_000_000): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []; let size = 0;
  for await (const c of req) { size += (c as Buffer).length; if (size > max) throw new LmsError('validation', 'Requête trop volumineuse'); chunks.push(c as Buffer); }
  if (!chunks.length) return {};
  try { const v = JSON.parse(Buffer.concat(chunks).toString('utf8')); return v && typeof v === 'object' ? v : {}; } catch { throw new LmsError('validation', 'JSON invalide'); }
}

/** Adresse du client. Derrière un reverse proxy (LMS_TRUST_PROXY=1) : dernière valeur de X-Forwarded-For, celle que AJOUTE le proxy de confiance
 *  (les valeurs précédentes sont fournies par le client et falsifiables). Sinon : l'adresse de la connexion. */
const trustProxy = process.env.LMS_TRUST_PROXY === '1';
const clientIp = (req: http.IncomingMessage) => (trustProxy ? String(req.headers['x-forwarded-for'] ?? '').split(',').at(-1)?.trim() : '') || req.socket.remoteAddress || 'unknown';
/** Anti-force-brute : par (IP + e-mail) 8/min, par IP 30/min (essais d'e-mails en série), par e-mail 20/min (attaque distribuée sur un compte).
 *  Chaque limiteur renvoie true quand la requête est AUTORISÉE. */
const allowLoginPair = makeLimiter(8, 60_000), allowLoginIp = makeLimiter(30, 60_000), allowLoginEmail = makeLimiter(20, 60_000);
const allowPassword = makeLimiter(8, 60_000), allowVerify = makeLimiter(20, 60_000);
/** Écritures sérialisées (comme `ctx.lock` dans Snapify) : une seule instance de l'API → pas de course lecture-puis-écriture (tentatives, inscriptions…). */
let chain: Promise<unknown> = Promise.resolve();
const serialized = <T,>(fn: () => Promise<T>): Promise<T> => { const run = chain.then(() => fn()); chain = run.catch(() => undefined); return run; };

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? '/', 'http://x');
    if (url.pathname === '/health') { await pool.query('SELECT 1'); return send(res, 200, { ok: true }); } // 500 si la base ne répond pas : l'orchestrateur redémarre ou retire l'instance
    if (!url.pathname.startsWith('/api/')) return fail(res, 404, 'not_found', 'Route inconnue');
    const path = url.pathname.slice(4);
    const body = req.method === 'POST' ? await readJson(req) : {};
    const query = Object.fromEntries(url.searchParams);

    const ip = clientIp(req);
    /** Jeton valide ET compte relu en base : un compte annulé ou rétrogradé perd ses droits tout de suite (pas d'attente de l'expiration du jeton). */
    const authenticate = async () => {
      const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
      if (!bearer) { fail(res, 401, 'unauthenticated', 'Authentification requise'); return null; }
      try { return await lms.actorFor(verifyToken(bearer, secret).id); }
      catch (e) { if (e instanceof LmsError) { fail(res, 401, 'unauthenticated', 'Session invalide ou expirée'); return null; } throw e; }
    };
    if (req.method === 'POST' && path === '/auth/login') {
      const email = String(body.email ?? '').trim().toLowerCase().slice(0, 254);
      if (!allowLoginIp(ip) || !allowLoginEmail(email) || !allowLoginPair(`${ip}|${email}`)) return fail(res, 429, 'rate_limited', 'Trop de tentatives, réessayez dans une minute');
      try { const { token, actor, mustChangePassword } = await lms.login(String(body.email ?? ''), String(body.password ?? '')); return send(res, 200, { token, actor, mustChangePassword }); }
      catch (e) { if (e instanceof LmsError && e.code === 'forbidden') return fail(res, 401, 'unauthenticated', e.message); throw e; }
    }
    // Changement de mot de passe : la SEULE route accessible avec une session « mot de passe temporaire » (première connexion d'un invité).
    if (req.method === 'POST' && path === '/auth/password') {
      const who = await authenticate(); if (!who) return;
      if (!allowPassword(`${ip}|${who.id}`)) return fail(res, 429, 'rate_limited', 'Trop de tentatives, réessayez dans une minute');
      const { token, actor } = await lms.changePassword(who, { ancien: body.ancien, nouveau: body.nouveau });
      return send(res, 200, { token, actor });
    }
    const route = routes.find((r) => r.method === req.method && r.path === path);
    if (!route) return fail(res, 404, 'not_found', 'Route inconnue');
    if (route.public) {
      if (!allowVerify(ip)) return fail(res, 429, 'rate_limited', 'Trop de vérifications : réessayez dans une minute');
      return send(res, 200, await route.run(lms, { id: 'public', nom: 'Public', role: 'auditeur' }, { ...query, ...body }));
    }
    const actor = await authenticate(); if (!actor) return;
    if (actor.mustChangePassword) return fail(res, 403, 'password_change_required', 'Changez d’abord votre mot de passe temporaire (POST /api/auth/password)');

    const out: any = route.write ? await serialized(() => route.run(lms, actor, { ...query, ...body })) : await route.run(lms, actor, { ...query, ...body });
    if (route.pdf) return send(res, 200, Buffer.from(out.base64, 'base64'), 'application/pdf');
    return send(res, 200, out);
  } catch (e) {
    if (e instanceof LmsError) return fail(res, STATUS[e.code], e.code, e.message, e.details);
    console.error(e);
    return fail(res, 500, 'internal', 'Erreur interne');
  }
});

// Délais serveur : protège contre les connexions lentes (slowloris) et les requêtes qui ne finissent jamais.
server.requestTimeout = 30_000; server.headersTimeout = 15_000; server.keepAliveTimeout = 65_000;

const port = Number(process.env.PORT ?? 3000);
server.listen(port, () => console.log(`API LMS sur :${port}`));

/** Arrêt propre (SIGTERM d'un conteneur) : on cesse d'accepter, on laisse finir les requêtes en cours, on ferme la base. */
let stopping = false;
async function shutdown(signal: string) {
  if (stopping) return; stopping = true;
  console.log(`${signal} reçu : arrêt en cours…`);
  const force = setTimeout(() => { console.error('Arrêt forcé après 10 s'); process.exit(1); }, 10_000); force.unref();
  server.close(async () => { await pool.end().catch(() => {}); process.exit(0); });
  server.closeIdleConnections();
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('unhandledRejection', (e) => console.error('[unhandledRejection]', e));
