/** Enregistre le service worker du site public (production, HTTPS ou localhost). */
export function registerPublicServiceWorker() {
  if (!('serviceWorker' in navigator) || !import.meta.env.PROD) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw-public.js', { scope: '/' }).catch((err) => console.warn('[pwa] service worker public non enregistré', err));
  });
}
