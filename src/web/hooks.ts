import { signal } from '@preact/signals';
import { useEffect, useState } from 'preact/hooks';
import { db } from './state';
import type { QueryOpts } from './services/db';

export type Route = { page: string; id: string | null; sub: string | null };
function parseHash(): Route {
  const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
  return { page: parts[0] ?? 'chat', id: parts[1] ?? null, sub: parts[2] ?? null };
}
export const route = signal<Route>(typeof location === 'undefined' ? { page: 'chat', id: null, sub: null } : parseHash());
if (typeof window !== 'undefined') window.addEventListener('hashchange', () => { route.value = parseHash(); });
export function navigate(page: string, id?: string | null, sub?: string | null) {
  const hash = `#/${[page, id, sub].filter(Boolean).map((part) => encodeURIComponent(String(part))).join('/')}`;
  if (location.hash !== hash) location.hash = hash; else route.value = parseHash();
}

/** Live-Abfrage einer Sammlung (Firestore-Listener); undefined = lädt. */
export function useQuery<T>(collection: string | null, opts: QueryOpts = {}): T[] | undefined {
  const [rows, setRows] = useState<T[] | undefined>(undefined);
  const store = db.value;
  const key = JSON.stringify(opts);
  useEffect(() => {
    if (!collection || !store) { setRows(undefined); return; }
    setRows(undefined);
    return store.watchQuery<T>(collection, opts, setRows, () => setRows([]));
  }, [collection, store, key]);
  return rows;
}
export function useDoc<T>(path: string | null): T | null | undefined {
  const [value, setValue] = useState<T | null | undefined>(undefined);
  const store = db.value;
  useEffect(() => {
    if (!path || !store) { setValue(undefined); return; }
    return store.watchDoc<T>(path, setValue, () => setValue(null));
  }, [path, store]);
  return value;
}

export function useMedia(query: string) {
  const [matches, setMatches] = useState(() => typeof window !== 'undefined' && window.matchMedia(query).matches);
  useEffect(() => { const media = window.matchMedia(query); const listener = () => setMatches(media.matches); media.addEventListener('change', listener); return () => media.removeEventListener('change', listener); }, [query]);
  return matches;
}

/** Sekündlicher Takt für Restlaufzeiten/relative Zeiten. */
/**
 * Gemeinsamer Takt: ein Timer je Intervall für alle Komponenten statt einem pro Karte. Ist die App im Hintergrund
 * (document.hidden), pausiert der Takt – keine Arbeit, die niemand sieht; beim Zurückkehren sofort aktualisiert.
 */
const tickers = new Map<number, { listeners: Set<(now: number) => void>; timer: ReturnType<typeof setInterval> | null }>();
function startTicker(intervalMs: number) {
  const ticker = tickers.get(intervalMs)!;
  if (ticker.timer || (typeof document !== 'undefined' && document.hidden)) return;
  ticker.timer = setInterval(() => { const now = Date.now(); for (const listener of ticker.listeners) listener(now); }, intervalMs);
}
if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => {
  for (const [intervalMs, ticker] of tickers) {
    if (document.hidden) { if (ticker.timer) clearInterval(ticker.timer); ticker.timer = null; }
    else if (ticker.listeners.size) { const now = Date.now(); for (const listener of ticker.listeners) listener(now); startTicker(intervalMs); }
  }
});
export function useNow(intervalMs = 1000) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!tickers.has(intervalMs)) tickers.set(intervalMs, { listeners: new Set(), timer: null });
    const ticker = tickers.get(intervalMs)!;
    ticker.listeners.add(setNow);
    startTicker(intervalMs);
    return () => { ticker.listeners.delete(setNow); if (!ticker.listeners.size && ticker.timer) { clearInterval(ticker.timer); ticker.timer = null; } };
  }, [intervalMs]);
  return now;
}

export function relTime(iso: string | null | undefined, now = Date.now()) {
  if (!iso) return '–';
  const diff = now - Date.parse(iso);
  const abs = Math.abs(diff);
  const fmt = new Intl.RelativeTimeFormat('de', { numeric: 'auto' });
  if (abs < 45_000) return diff >= 0 ? 'gerade eben' : 'gleich';
  if (abs < 3_600_000) return fmt.format(-Math.round(diff / 60_000), 'minute');
  if (abs < 86_400_000) return fmt.format(-Math.round(diff / 3_600_000), 'hour');
  return new Intl.DateTimeFormat('de-DE', { day: '2-digit', month: 'short', ...(abs > 300 * 86_400_000 ? { year: 'numeric' } : {}) }).format(new Date(iso));
}
export const clock = (iso: string) => new Intl.DateTimeFormat('de-DE', { hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(new Date(iso));
