import { useEffect, useState } from 'react';
import { say } from './ui.tsx';

interface Ask extends Event { prompt: () => Promise<{ outcome: string }> }
let ask: Ask | undefined;
const changed = new EventTarget();

/** Browsers only hand out their install dialog once, early on, so it is kept for the button in Settings. */
export function startApp() {
  addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); ask = e as Ask; changed.dispatchEvent(new Event('x')); });
  addEventListener('appinstalled', () => { ask = undefined; changed.dispatchEvent(new Event('x')); });
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  navigator.serviceWorker.addEventListener('message', (e) => {
    if (e.data === 'blocked') location.reload();
    if (e.data === 'updated') say('Curatarr was updated', undefined, { label: 'Reload', run: () => location.reload() });
  });
  void navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).catch(() => { /* works without it */ });
  // An installed app can stay open for days.
  let checked = Date.now();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || Date.now() - checked < 3600_000) return;
    checked = Date.now();
    navigator.serviceWorker.controller?.postMessage('check');
  });
}

const ios = /iPhone|iPad/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
export const onAndroid = /Android/.test(navigator.userAgent);
/** Phones and tablets, where a web address can open an app. */
export const onPhone = ios || onAndroid;

/** How this browser can put the app on the home screen, or nothing when it already runs from there. */
export function useInstall(): { how: 'ask' | 'ios' | 'https' | 'menu'; run: () => void } | null {
  const [, again] = useState(0);
  useEffect(() => { const f = () => again((n) => n + 1); changed.addEventListener('x', f); return () => changed.removeEventListener('x', f); }, []);
  if (matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone) return null;
  return { how: ask ? 'ask' : ios ? 'ios' : !isSecureContext ? 'https' : 'menu', run: () => { void ask?.prompt().then((r) => { if (r.outcome === 'accepted') { ask = undefined; again((n) => n + 1); } }); } };
}
