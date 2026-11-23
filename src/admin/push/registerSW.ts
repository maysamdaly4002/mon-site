/** Enregistre le service worker de l'administration (HTTPS ou localhost uniquement). */
export function registerAdminServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('/sw.js', { scope: '/administrator/' })
      .catch((err) => console.warn('[pwa] service worker non enregistré', err));
  });
}
