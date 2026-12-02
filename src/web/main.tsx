import { render } from 'preact';
import './styles.css';
import { App } from './app';
import { startSession } from './state';

// Tastatur auf iOS: Safari verschiebt beim Fokussieren den sichtbaren Bereich (visualViewport.offsetTop) und lässt
// das Dokument dabei teilweise verrutschen. Die App-Hülle folgt deshalb exakt dem sichtbaren Bereich (Höhe UND
// Versatz), und jedes Verrutschen des Dokuments wird sofort zurückgesetzt – das Eingabefeld bleibt über der Tastatur.
function trackViewport() {
  const viewport = window.visualViewport;
  const root = document.documentElement;
  let frame = 0;
  const apply = () => {
    frame = 0;
    if (window.scrollY !== 0 || window.scrollX !== 0) window.scrollTo(0, 0);
    if (root.scrollTop) root.scrollTop = 0;
    if (document.body.scrollTop) document.body.scrollTop = 0;
    const height = viewport ? viewport.height : window.innerHeight;
    const top = viewport ? Math.max(0, viewport.offsetTop) : 0;
    root.style.setProperty('--vvh', `${Math.round(height)}px`);
    root.style.setProperty('--vvtop', `${Math.round(top)}px`);
    root.style.setProperty('--kb', `${Math.max(0, Math.round(window.innerHeight - height - top))}px`);
    root.classList.toggle('keyboard-open', window.innerHeight - height > 120);
  };
  const update = () => { if (!frame) frame = requestAnimationFrame(apply); };
  // iOS meldet die Endgröße teils erst nach der Tastaturanimation – zusätzliche verzögerte Messungen.
  const settle = () => { update(); setTimeout(update, 120); setTimeout(update, 420); setTimeout(update, 800); };
  viewport?.addEventListener('resize', update); viewport?.addEventListener('scroll', update);
  window.addEventListener('resize', update); window.addEventListener('scroll', update, { passive: true });
  window.addEventListener('focusin', settle); window.addEventListener('focusout', settle);
  window.addEventListener('orientationchange', settle);
  apply();
}

trackViewport();
// Rücksprung von GitHub (App erstellt bzw. installiert): auswerten, Adresse bereinigen, zur Erweiterungen-Seite.
void import('./services/githubApp').then(({ readCallback, githubCallback, recordWhenReady }) => { const callback = readCallback(); if (callback) { githubCallback.value = callback; location.hash = '#/settings/extensions'; if (callback.kind === 'installed') recordWhenReady(callback.installationId); } });
render(<App />, document.getElementById('app')!);
void startSession();
void import('./services/notify').then((module) => module.startNotifications());

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => { void navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => undefined); });
}
