import zlib from 'node:zlib';
import type { FileKind } from './types';

/** Extensions acceptées → type de fichier et type MIME (le MIME envoyé par le navigateur n'est JAMAIS cru : il est déduit de l'extension, puis le contenu est vérifié). */
export const EXTENSIONS: Record<string, { kind: FileKind; mime: string }> = {
  mp4: { kind: 'video', mime: 'video/mp4' }, mov: { kind: 'video', mime: 'video/quicktime' }, webm: { kind: 'video', mime: 'video/webm' },
  pdf: { kind: 'pdf', mime: 'application/pdf' },
  docx: { kind: 'docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
  pptx: { kind: 'pptx', mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' },
  png: { kind: 'image', mime: 'image/png' }, jpg: { kind: 'image', mime: 'image/jpeg' }, jpeg: { kind: 'image', mime: 'image/jpeg' }, gif: { kind: 'image', mime: 'image/gif' }, webp: { kind: 'image', mime: 'image/webp' },
};
export const extOf = (name: string) => /\.([A-Za-z0-9]{1,5})$/.exec(name.trim())?.[1].toLowerCase() ?? '';

const u32 = (b: Buffer, o: number) => b.readUInt32LE(o), u16 = (b: Buffer, o: number) => b.readUInt16LE(o);
interface ZipEntry { name: string; method: number; compSize: number; size: number; offset: number }
/** Lit le répertoire central d'un .zip (assez pour un .docx) ; renvoie [] si ce n'est pas un zip lisible. */
export function zipEntries(buf: Buffer): ZipEntry[] {
  const min = Math.max(0, buf.length - 65_557);
  let eocd = -1;
  for (let i = buf.length - 22; i >= min; i--) if (u32(buf, i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) return [];
  const count = u16(buf, eocd + 10), dir = u32(buf, eocd + 16);
  const out: ZipEntry[] = [];
  let p = dir;
  for (let i = 0; i < count && p + 46 <= buf.length && u32(buf, p) === 0x02014b50; i++) {
    const nl = u16(buf, p + 28), el = u16(buf, p + 30), cl = u16(buf, p + 32);
    out.push({ method: u16(buf, p + 10), compSize: u32(buf, p + 20), size: u32(buf, p + 24), offset: u32(buf, p + 42), name: buf.toString('utf8', p + 46, p + 46 + nl) });
    p += 46 + nl + el + cl;
  }
  return out;
}
function zipRead(buf: Buffer, e: ZipEntry, max = 20 * 1024 * 1024): Buffer | null {
  if (e.size > max || e.offset + 30 > buf.length || u32(buf, e.offset) !== 0x04034b50) return null;
  const start = e.offset + 30 + u16(buf, e.offset + 26) + u16(buf, e.offset + 28);
  const raw = buf.subarray(start, start + e.compSize);
  try { return e.method === 0 ? raw : e.method === 8 ? zlib.inflateRawSync(raw, { maxOutputLength: max }) : null; } catch { return null; } // maxOutputLength : pas de « bombe » zip
}

/** Le contenu correspond-il au type annoncé ? (signature des premiers octets ; pour un .docx, présence de word/document.xml). */
export function sniff(buf: Buffer, kind: FileKind, ext: string): boolean {
  const at = (o: number, s: string) => buf.length >= o + s.length && buf.toString('latin1', o, o + s.length) === s;
  switch (kind) {
    case 'pdf': return at(0, '%PDF-');
    case 'docx': return at(0, 'PK\x03\x04') && zipEntries(buf).some((e) => e.name === 'word/document.xml');
    case 'pptx': return at(0, 'PK\x03\x04') && zipEntries(buf).some((e) => e.name === 'ppt/presentation.xml');
    case 'video': return ext === 'webm' ? buf.length > 4 && buf.readUInt32BE(0) === 0x1a45dfa3 : at(4, 'ftyp');
    case 'image':
      if (ext === 'png') return at(1, 'PNG');
      if (ext === 'jpg' || ext === 'jpeg') return buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
      if (ext === 'gif') return at(0, 'GIF8');
      return at(0, 'RIFF') && at(8, 'WEBP'); // webp
  }
}

const XML_ENT: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'" };
/** Aperçu d'un .docx : texte des paragraphes (la mise en forme n'est pas conservée ; la conversion fidèle en PDF demande LibreOffice côté serveur). */
export function docxParagraphs(buf: Buffer, maxParagraphs = 2000): string[] {
  const entry = zipEntries(buf).find((e) => e.name === 'word/document.xml');
  const xml = entry ? zipRead(buf, entry)?.toString('utf8') : null;
  if (!xml) return [];
  const out: string[] = [];
  for (const m of xml.matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g)) {
    const text = m[0].replace(/<w:tab\/>/g, '\t').replace(/<w:br\/>/g, '\n').replace(/<(?!\/?w:t[ >])[^>]*>/g, '').replace(/<[^>]*>/g, '').replace(/&(amp|lt|gt|quot|apos);/g, (e) => XML_ENT[e]);
    if (text.trim()) out.push(text);
    if (out.length >= maxParagraphs) break;
  }
  return out;
}

/** Aperçu d'un .pptx : texte de chaque diapositive, précédé de « Diapositive N » (les images, schémas et animations ne sont pas conservés).
 *  L'ordre suit la numérotation des fichiers de diapositives. */
export function pptxSlides(buf: Buffer, maxSlides = 300, maxLines = 4000): string[] {
  const slides = zipEntries(buf)
    .map((e) => ({ e, n: Number(/^ppt\/slides\/slide(\d{1,4})\.xml$/.exec(e.name)?.[1] ?? NaN) }))
    .filter((s) => Number.isInteger(s.n))
    .sort((a, b) => a.n - b.n)
    .slice(0, maxSlides);
  const out: string[] = [];
  for (const { e, n } of slides) {
    const xml = zipRead(buf, e)?.toString('utf8');
    if (!xml) continue;
    out.push(`Diapositive ${n}`);
    for (const p of xml.matchAll(/<a:p[ >][\s\S]*?<\/a:p>/g)) {
      const text = [...p[0].matchAll(/<a:t(?: [^>]*)?>([\s\S]*?)<\/a:t>/g)].map((t) => t[1]).join('')
        .replace(/&(amp|lt|gt|quot|apos);/g, (x) => XML_ENT[x]);
      if (text.trim()) out.push(text);
      if (out.length >= maxLines) return out;
    }
  }
  return out;
}
