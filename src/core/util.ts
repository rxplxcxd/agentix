/** Isomorphe Hilfsfunktionen (Browser und Node 22). */

export function makeId(prefix: string): string {
  const random = globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 20);
  return `${prefix}_${Date.now().toString(36)}${random}`;
}

/** Stabiles JSON mit sortierten Schlüsseln – Grundlage für Prüfsummen und Idempotenzschlüssel. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>).filter(([, item]) => item !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(',')}}`;
}

export async function sha256Hex(input: string | Uint8Array): Promise<string> {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes as BufferSource);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  const omitted = text.length - max;
  return `${text.slice(0, Math.floor(max * 0.7))}\n… [${omitted} Zeichen gekürzt] …\n${text.slice(text.length - Math.floor(max * 0.3))}`;
}

export function clamp(value: number, min: number, max: number) { return Math.min(max, Math.max(min, value)); }

export function formatDuration(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return 'UNKNOWN';
  const negative = ms < 0; const abs = Math.abs(ms);
  const sec = Math.round(abs / 1000);
  let text: string;
  if (sec < 60) text = `${sec} s`;
  else if (sec < 3600) text = `${Math.floor(sec / 60)} min${sec % 60 && sec < 600 ? ` ${sec % 60} s` : ''}`;
  else if (sec < 86400) { const h = Math.floor(sec / 3600); const m = Math.round((sec % 3600) / 60); text = `${h} h${m ? ` ${m} min` : ''}`; }
  else { const d = Math.floor(sec / 86400); const h = Math.round((sec % 86400) / 3600); text = `${d} d${h ? ` ${h} h` : ''}`; }
  return negative ? `−${text}` : text;
}

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes)) return 'UNKNOWN';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes; let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1; }
  return `${value >= 100 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

export function formatNumber(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return 'UNKNOWN';
  return new Intl.NumberFormat('de-DE').format(Math.round(value));
}

/** Tag im Format YYYY-MM-DD in einer festen IANA-Zeitzone (für tägliche Resets). */
export function dayKey(date: Date, timeZone = 'UTC'): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? '00';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** Nächster Mitternachtszeitpunkt in einer IANA-Zeitzone als UTC-Date. */
export function nextMidnight(from: Date, timeZone: string): Date {
  // Suche ab dem aktuellen Zeitpunkt die erste Minute, deren Kalendertag in der Zielzeitzone wechselt.
  const startDay = dayKey(from, timeZone);
  let low = from.getTime();
  let high = from.getTime() + 26 * 3600_000;
  while (dayKey(new Date(high), timeZone) === startDay) high += 3600_000;
  while (high - low > 1) {
    const mid = Math.floor((low + high) / 2);
    if (dayKey(new Date(mid), timeZone) === startDay) low = mid; else high = mid;
  }
  // Tageswechsel liegen in allen IANA-Zonen auf Minutengrenzen.
  return new Date(Math.round(high / 60_000) * 60_000);
}

export function safeDocId(value: string): string {
  return value.replace(/[^a-zA-Z0-9_.-]+/g, '_').replace(/^\.+/, '_').slice(0, 300) || '_';
}

export function sleep(ms: number) { return new Promise<void>((resolve) => setTimeout(resolve, ms)); }

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  try { return JSON.stringify(error); } catch { return 'Unbekannter Fehler'; }
}
