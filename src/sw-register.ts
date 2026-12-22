import { storeWanted } from './assets/store';

/**
 * Register the service worker (sw.js, written by the build): it keeps the app files for offline start and
 * installation, and serves stored game files. The game does not need it: without a service worker
 * (private mode, old browser, plain http) the loader still stores the files itself when it can, or loads them as before.
 */
export function registerServiceWorker() {
  if (!storeWanted() || !('serviceWorker' in navigator)) return;
  const reg = () => void navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch((e) => console.info('[downhill] no service worker:', e?.message ?? e));
  // After the first paint, so the 2 MB of app files do not compete with the start.
  if (document.readyState === 'complete') reg();
  else addEventListener('load', reg, { once: true });
}
