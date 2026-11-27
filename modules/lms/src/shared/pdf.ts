/**
 * Rendu d'un PDF dans un <canvas> (pdf.js), sans la barre d'outils du navigateur : pas de bouton « télécharger » ni « imprimer »,
 * pas de calque de texte ni de liens. pdf.js et son « worker » sont IMPORTÉS STATIQUEMENT : tout reste dans le fichier principal du module.
 * Avec des imports dynamiques, le bundler crée des fichiers séparés (pdf.worker.min-XXXX.js) que l'hôte ne sert pas toujours
 * (« Failed to fetch dynamically imported module ») : le PDF ne s'affichait alors jamais.
 * Build « legacy » de pdf.js : il embarque les remplacements des fonctions JavaScript récentes (Promise.try, Map.getOrInsertComputed, Math.sumPrecise…) ;
 * le build moderne échoue (« Promise.try is not a function ») sur un navigateur qui a quelques mois.
 * Le « worker » est exécuté dans la page (mode sans worker) pour ne dépendre d'aucun fichier annexe du bundler.
 */
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import * as pdfjsWorker from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs';

export interface PdfDoc {
  numPages: number;
  /** Dessine la page `n` dans `canvas` à `cssWidth` pixels CSS de large (net sur écrans haute densité). */
  render(n: number, canvas: HTMLCanvasElement, cssWidth: number): { done: Promise<void>; cancel(): void };
  destroy(): void;
}

(globalThis as { pdfjsWorker?: unknown }).pdfjsWorker = pdfjsWorker;

export async function openPdf(bytes: Uint8Array): Promise<PdfDoc> {
  // enableXfa:false → pas de formulaires XFA ; les scripts PDF ne s'exécutent jamais (pas de calque d'annotations ni de scripting).
  const task = pdfjs.getDocument({ data: bytes.slice(), enableXfa: false });
  const pdf = await task.promise;
  return {
    numPages: pdf.numPages,
    render(n, canvas, cssWidth) {
      let cancel = () => { /* pas encore démarré */ }; let stopped = false;
      const done = (async () => {
        const page = await pdf.getPage(n);
        if (stopped) return;
        const base = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: Math.max(100, cssWidth) / base.width });
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        canvas.width = Math.floor(viewport.width * dpr); canvas.height = Math.floor(viewport.height * dpr);
        canvas.style.width = `${Math.floor(viewport.width)}px`; canvas.style.height = `${Math.floor(viewport.height)}px`;
        const job = page.render({ canvas, viewport, transform: dpr === 1 ? undefined : [dpr, 0, 0, dpr, 0, 0] });
        cancel = () => job.cancel();
        if (stopped) job.cancel();
        try { await job.promise; } catch (e) { if ((e as { name?: string }).name !== 'RenderingCancelledException') throw e; }
      })();
      return { done, cancel: () => { stopped = true; cancel(); } };
    },
    destroy() { void task.destroy(); },
  };
}
