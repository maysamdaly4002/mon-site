import crypto from 'node:crypto';

/** Mot de passe temporaire : tirage cryptographique (jamais Math.random), 14 signes par défaut (12 minimum), lettres + chiffres + symboles,
 *  sans les signes qui se confondent à la lecture (O/0, l/1/I). Au moins un signe de chaque famille. */
const UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ', LOWER = 'abcdefghijkmnopqrstuvwxyz', DIGIT = '23456789', SYMBOL = '!@#$%&*?+=-';
const pick = (set: string) => set[crypto.randomInt(set.length)];
export function generatePassword(length = 14): string {
  const n = Math.max(12, length);
  const chars = [pick(UPPER), pick(LOWER), pick(DIGIT), pick(SYMBOL)];
  const all = UPPER + LOWER + DIGIT + SYMBOL;
  while (chars.length < n) chars.push(pick(all));
  for (let i = chars.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [chars[i], chars[j]] = [chars[j], chars[i]]; } // mélange de Fisher-Yates
  return chars.join('');
}
