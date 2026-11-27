/** Briques navigateur communes (admin + site public) pour les fichiers téléversés : envoi par morceaux et réassemblage. Aucune dépendance React. */
export interface FileMeta { id: string; nom: string; kind: 'video' | 'pdf' | 'docx' | 'pptx' | 'image'; mime: string; taille: number; nbChunks: number }
export const ACCEPT = '.mp4,.mov,.webm,.pdf,.docx,.pptx,.png,.jpg,.jpeg,.gif,.webp';
export const mo = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} Mo` : `${Math.max(1, Math.round(n / 1024))} Ko`);

const toBase64 = (buf: ArrayBuffer) => { let s = ''; const b = new Uint8Array(buf); for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(s); };
const fromBase64 = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

export interface UploadApi {
  init(body: { courseId: string; nom: string; taille: number; mime: string }): Promise<FileMeta & { chunkBytes: number }>;
  chunk(body: { id: string; index: number; data: string }): Promise<unknown>;
  finish(body: { id: string }): Promise<FileMeta>;
}
/** Message lisible pour une erreur d'envoi (corps de réponse, code HTTP ou réseau). */
const why = (e: unknown) => {
  const m = e instanceof Error ? e.message : String(e);
  if (/413|too large|payload/i.test(m)) return 'requête refusée par le serveur (trop volumineuse)';
  if (/failed to fetch|network|load failed/i.test(m)) return 'connexion interrompue';
  return m || 'erreur inconnue';
};
/** Envoie un fichier morceau par morceau (5 essais par morceau : une coupure réseau brève ne fait pas tout recommencer).
 *  En cas d'échec définitif, l'erreur dit quel morceau a échoué et pourquoi. */
export async function uploadFile(api: UploadApi, courseId: string, file: File, onProgress: (pct: number) => void): Promise<FileMeta> {
  let init: FileMeta & { chunkBytes: number };
  try { init = await api.init({ courseId, nom: file.name, taille: file.size, mime: file.type }); }
  catch (e) { throw new Error(`Envoi impossible : ${why(e)}`); }
  for (let i = 0; i < init.nbChunks; i++) {
    const data = toBase64(await file.slice(i * init.chunkBytes, (i + 1) * init.chunkBytes).arrayBuffer());
    for (let attempt = 1; ; attempt++) {
      try { await api.chunk({ id: init.id, index: i, data }); break; }
      catch (e) {
        if (attempt >= 5) throw new Error(`Échec de l’envoi au morceau ${i + 1}/${init.nbChunks} : ${why(e)}`);
        await new Promise((r) => setTimeout(r, 500 * attempt));
      }
    }
    onProgress(Math.round((100 * (i + 1)) / init.nbChunks));
  }
  try { return await api.finish({ id: init.id }); }
  catch (e) { throw new Error(`Fichier envoyé mais non validé : ${why(e)}`); }
}
/** Relit un fichier par morceaux (chaque morceau est contrôlé côté serveur : réservé aux inscrits) et renvoie un Blob. */
export async function fetchFileBlob(meta: FileMeta, chunk: (index: number) => Promise<{ base64: string }>, onProgress?: (pct: number) => void, cancelled?: () => boolean): Promise<Blob> {
  const parts: BlobPart[] = [];
  for (let i = 0; i < meta.nbChunks; i++) { if (cancelled?.()) throw new Error('Chargement annulé'); parts.push(fromBase64((await chunk(i)).base64)); onProgress?.(Math.round((100 * (i + 1)) / meta.nbChunks)); }
  return new Blob(parts, { type: meta.mime });
}
