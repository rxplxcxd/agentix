import { render } from 'preact';
import './styles.css';
import { App } from './app';
import { startSession } from './state';

// Tastatur auf iOS: sichtbare Höhe als CSS-Variable, damit der Eingabebereich nie verdeckt wird.
function trackViewport() {
  const viewport = window.visualViewport;
  const update = () => {
    const height = viewport ? viewport.height : window.innerHeight;
    document.documentElement.style.setProperty('--vvh', `${height}px`);
    document.documentElement.style.setProperty('--kb', `${Math.max(0, window.innerHeight - height - (viewport?.offsetTop ?? 0))}px`);
  };
  viewport?.addEventListener('resize', update); viewport?.addEventListener('scroll', update); window.addEventListener('resize', update);
  update();
}

trackViewport();
render(<App />, document.getElementById('app')!);
void startSession();
void import('./services/notify').then((module) => module.startNotifications());

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => { void navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => undefined); });
}
