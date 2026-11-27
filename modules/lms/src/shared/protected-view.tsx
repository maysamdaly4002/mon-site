/**
 * Affichage « lecture seule » des fichiers : le contenu est montré dans la page, sans bouton de téléchargement.
 * Honnêteté : ce qui s'affiche à l'écran ne peut jamais être rendu impossible à copier (capture d'écran, outils de développement du navigateur) ;
 * ces mesures retirent les moyens ordinaires (bouton, clic droit, glisser-déposer, impression, menu de la vidéo) pour décourager le téléchargement.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { openPdf, type PdfDoc } from './pdf';

const btn = 'rounded border border-slate-300 bg-white px-2.5 py-1 text-sm text-slate-700 hover:bg-slate-50 disabled:opacity-40';

/** Enveloppe : pas de clic droit, pas de sélection, pas de glisser, masquée à l'impression. */
export function Protected({ children }: { children: ReactNode }) {
  return (
    <div className="lms-protected" onContextMenu={(e) => e.preventDefault()} onDragStart={(e) => e.preventDefault()}
      style={{ userSelect: 'none', WebkitUserSelect: 'none' }}>
      <style>{'@media print{.lms-protected{display:none!important}}'}</style>
      {children}
    </div>
  );
}

/** Visionneuse PDF page par page (précédente / suivante / numéro / zoom), comme un lecteur de cours classique. */
export function PdfPages({ bytes, title }: { bytes: Uint8Array; title: string }) {
  const canvas = useRef<HTMLCanvasElement>(null), box = useRef<HTMLDivElement>(null);
  const [doc, setDoc] = useState<PdfDoc | null>(null);
  const [page, setPage] = useState(1), [zoom, setZoom] = useState(1), [err, setErr] = useState('');

  useEffect(() => {
    let alive = true; let opened: PdfDoc | null = null;
    setDoc(null); setPage(1); setErr('');
    openPdf(bytes).then((d) => { opened = d; if (alive) setDoc(d); else d.destroy(); })
      .catch((e) => { console.error('PDF :', e); if (alive) setErr(`Ce PDF ne peut pas être affiché (${String((e as Error)?.message ?? e).slice(0, 120)}).`); });
    return () => { alive = false; opened?.destroy(); };
  }, [bytes]);

  useEffect(() => {
    if (!doc || !canvas.current || !box.current) return;
    const job = doc.render(page, canvas.current, (box.current.clientWidth - 4) * zoom);
    job.done.catch((e) => { console.error('PDF, page', page, e); setErr(`Cette page ne peut pas être affichée (${String((e as Error)?.message ?? e).slice(0, 120)}).`); });
    return () => job.cancel();
  }, [doc, page, zoom]);

  const n = doc?.numPages ?? 0;
  const go = (p: number) => setPage(Math.min(Math.max(1, Math.round(p) || 1), Math.max(1, n)));
  return (
    <div className="overflow-hidden rounded-lg border border-slate-200 bg-slate-100">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-3 py-2 text-sm">
        <span className="truncate text-slate-600">{title}</span>
        <span className="flex items-center gap-1.5">
          <button type="button" className={btn} onClick={() => go(page - 1)} disabled={page <= 1} aria-label="Page précédente">‹</button>
          <input aria-label="Numéro de page" inputMode="numeric" className="w-12 rounded border border-slate-300 px-1 py-1 text-center" value={page}
            onChange={(e) => go(Number(e.target.value))} />
          <span className="text-slate-500">sur {n || '…'}</span>
          <button type="button" className={btn} onClick={() => go(page + 1)} disabled={!n || page >= n} aria-label="Page suivante">›</button>
        </span>
        <span className="flex items-center gap-1.5">
          <button type="button" className={btn} onClick={() => setZoom((z) => Math.max(0.5, +(z - 0.25).toFixed(2)))} aria-label="Réduire">−</button>
          <button type="button" className={btn} onClick={() => setZoom(1)} aria-label="Ajuster à la largeur">Ajuster</button>
          <button type="button" className={btn} onClick={() => setZoom((z) => Math.min(3, +(z + 0.25).toFixed(2)))} aria-label="Agrandir">+</button>
        </span>
      </div>
      <div ref={box} className="max-h-[36rem] overflow-auto p-2">
        {err ? <p role="alert" className="p-3 text-sm text-red-700">{err}</p> : !doc ? <p className="p-3 text-sm text-slate-500">Chargement du document…</p> : null}
        <canvas ref={canvas} className="mx-auto block bg-white shadow" aria-label={`${title}, page ${page}`} role="img" />
      </div>
    </div>
  );
}
