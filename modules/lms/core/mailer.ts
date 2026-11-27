/** Envoi d'e-mails : le cœur ne dépend que de cette interface (aucun serveur de messagerie imposé). */
export interface MailMessage { to: string; toName?: string; subject: string; html: string; text: string }
export interface Mailer { send(m: MailMessage): Promise<void> }

export interface BrevoConfig { apiKey: string; senderEmail: string; senderName?: string; /** Adresse de l'API (tests : serveur factice). Par défaut Brevo. */ endpoint?: string }
/** Brevo (API HTTP, sans dépendance) — le même service que le module newsletter. Lève une erreur si Brevo refuse le message. */
export function brevoMailer(cfg: BrevoConfig, fetchFn: typeof fetch = fetch): Mailer {
  return {
    async send(m) {
      const res = await fetchFn(cfg.endpoint ?? 'https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: { 'api-key': cfg.apiKey, 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ sender: { email: cfg.senderEmail, name: cfg.senderName || undefined }, to: [{ email: m.to, name: m.toName || undefined }], subject: m.subject, htmlContent: m.html, textContent: m.text }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`Brevo a refusé le message (HTTP ${res.status})`);
    },
  };
}
