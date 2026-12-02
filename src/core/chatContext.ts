/**
 * Deterministische Kontextbausteine für Fähigkeiten im normalen Chat. Kein Modellaufruf: Suchanfragen, Quellen-
 * auswahl, Repository-Dateiwahl, exakte Rechnungen und Modelltabellen entstehen per Code. Das gewählte Modell muss
 * dadurch keine Werkzeuge aufrufen können – es bekommt die Fakten fertig aufbereitet.
 */
import { evaluate } from './expr';
import type { ModelRecord } from './types';

export interface SourceDoc { title: string; url: string | null; text: string; origin: string }
export interface NumberedSource extends SourceDoc { n: number }

const STOP = new Set('der die das und oder aber ein eine einer eines einem einen zu zum zur von vom mit für fuer auf aus bei nach über ueber unter wie was wer wo wann warum welche welcher welches ist sind war waren wird werden kann können koennen soll sollte bitte mir mich ich du dir uns es im in am an als auch nicht noch nur so sehr mal gib zeig sag erkläre erklaere recherchiere suche finde vergleiche schreibe mache the a an and or of to in on for with is are what how why which please me my find search compare explain'.split(' '));

/** Schlüsselwörter: Zitate, Großschreibung, Zahlen, längere Wörter – ohne Füllwörter. */
export function keywords(text: string, max = 8): string[] {
  const quoted = [...text.matchAll(/["„“']([^"„“']{3,60})["“']/g)].map((match) => match[1].trim());
  const words = text.replace(/["„“'.,;:!?()[\]{}]/g, ' ').split(/\s+/).filter(Boolean)
    .filter((word) => !STOP.has(word.toLowerCase()) && (word.length > 3 || /\d/.test(word) || /^[A-ZÄÖÜ]/.test(word)));
  const seen = new Set<string>(); const result: string[] = [];
  for (const word of [...quoted, ...words]) { const key = word.toLowerCase(); if (!seen.has(key)) { seen.add(key); result.push(word); } if (result.length >= max) break; }
  return result;
}

/** Suchanfragen ohne Modell: Frage selbst, Schlüsselwörter, bei „aktuell“ mit Jahreszahl. */
export function researchQueries(prompt: string, depth: 'web' | 'research', now = new Date()): string[] {
  const question = prompt.replace(/\s+/g, ' ').trim().slice(0, 200);
  const keys = keywords(prompt);
  const queries = [question];
  if (keys.length >= 2) queries.push(keys.slice(0, 6).join(' '));
  if (depth === 'research') {
    if (/\b(aktuell\w*|neu(e|en|este|esten|ste)?|heute|derzeit|latest|current|20\d\d)\b/i.test(prompt) && keys.length) queries.push(`${keys.slice(0, 4).join(' ')} ${now.getFullYear()}`);
    if (keys.length >= 4) queries.push(keys.slice(2, 7).join(' '));
  }
  return [...new Set(queries.map((query) => query.trim()).filter((query) => query.length > 1))].slice(0, depth === 'research' ? 4 : 2);
}

const canonical = (url: string | null) => (url ? url.replace(/^https?:\/\/(www\.)?/, '').replace(/[#?].*$/, '').replace(/\/$/, '').toLowerCase() : null);

/** Doppelte Quellen entfernen, nach Treffern der Schlüsselwörter sortieren. */
export function rankSources(sources: SourceDoc[], prompt: string): SourceDoc[] {
  const keys = keywords(prompt, 10).map((key) => key.toLowerCase());
  const seen = new Set<string>();
  const unique = sources.filter((source) => { const key = canonical(source.url) ?? source.title.toLowerCase(); if (!source.text.trim() || seen.has(key)) return false; seen.add(key); return true; });
  const score = (source: SourceDoc) => { const hay = `${source.title} ${source.text.slice(0, 4000)}`.toLowerCase(); return keys.reduce((sum, key) => sum + (hay.includes(key) ? 1 : 0), 0); };
  return unique.map((source, index) => ({ source, index, score: score(source) })).sort((a, b) => b.score - a.score || a.index - b.index).map((entry) => entry.source);
}

/** Absätze mit den meisten Schlüsselwörtern zuerst – so passt Wesentliches auch in kleine Kontextfenster. */
export function focusText(text: string, prompt: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const keys = keywords(prompt, 10).map((key) => key.toLowerCase());
  const parts = text.split(/\n{2,}|(?<=[.!?])\s+(?=[A-ZÄÖÜ])/).map((part, index) => ({ part: part.trim(), index, score: keys.reduce((sum, key) => sum + (part.toLowerCase().includes(key) ? 1 : 0), 0) })).filter((entry) => entry.part);
  const chosen: typeof parts = []; let size = 0;
  for (const entry of [...parts].sort((a, b) => b.score - a.score || a.index - b.index)) {
    if (size + entry.part.length + 2 > maxChars) continue;
    chosen.push(entry); size += entry.part.length + 2;
  }
  return chosen.sort((a, b) => a.index - b.index).map((entry) => entry.part).join('\n\n');
}

/** Nummerierte Quellen in ein Budget packen. */
export function sourceContext(sources: SourceDoc[], prompt: string, budgetChars: number, maxSources = 6): { context: string; used: NumberedSource[] } {
  const ranked = rankSources(sources, prompt).slice(0, maxSources);
  if (!ranked.length) return { context: '', used: [] };
  const per = Math.max(600, Math.floor(budgetChars / ranked.length) - 80);
  const used: NumberedSource[] = ranked.map((source, index) => ({ ...source, n: index + 1, text: focusText(source.text, prompt, per) }));
  const context = used.map((source) => `[${source.n}] ${source.title}${source.url ? ` – ${source.url}` : ''} (${source.origin})\n${source.text}`).join('\n\n');
  return { context, used };
}

/** Zeichenbudget für Kontext aus dem Kontextfenster des Modells (Rest für Verlauf und Antwort). */
export function contextBudget(model: Pick<ModelRecord, 'contextWindow'> | null, share = 0.55): number {
  const window = model?.contextWindow ?? 8192;
  return Math.max(3500, Math.min(60_000, Math.floor((window - 5000) * 3 * share)));
}

// ── Repository ──────────────────────────────────────────────────────────────────────────────────────────────────
const SKIP = /(^|\/)(node_modules|dist|build|out|\.git|vendor|coverage|\.next|target|bin|obj)\/|\.(png|jpe?g|gif|webp|ico|svg|pdf|zip|gz|tar|mp[34]|mov|woff2?|ttf|otf|eot|lock|min\.js|map|exe|dll|so|dylib|bin|class|jar|psd|blend|uasset)$|(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|Cargo\.lock|poetry\.lock)$/i;
const KEY_FILES = /(^|\/)(readme(\.\w+)?|package\.json|pyproject\.toml|cargo\.toml|go\.mod|pom\.xml|build\.gradle(\.kts)?|composer\.json|[^/]+\.csproj|project\.godot|tsconfig\.json|vite\.config\.\w+|dockerfile|docker-compose\.ya?ml|architecture\.md)$/i;

/** Dateien für eine Frage auswählen: Schlüsseldateien + Pfade mit Schlüsselwörtern, flach vor tief. */
export function pickRepoFiles(paths: string[], prompt: string, max = 8): string[] {
  const keys = keywords(prompt, 12).map((key) => key.toLowerCase().replace(/[^a-z0-9äöü_.-]/g, '')).filter((key) => key.length > 2);
  const mentioned = [...prompt.matchAll(/[\w./-]+\.\w{1,6}/g)].map((match) => match[0].toLowerCase());
  const scored = paths.filter((path) => !SKIP.test(path)).map((path) => {
    const lower = path.toLowerCase(); const depth = path.split('/').length;
    let score = 0;
    if (mentioned.some((name) => lower.endsWith(name))) score += 20;
    if (KEY_FILES.test(path)) score += depth === 1 ? 8 : 3;
    for (const key of keys) if (lower.includes(key)) score += 4;
    return { path, score: score - depth * 0.3 };
  }).filter((entry) => entry.score > 0);
  return scored.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path)).slice(0, max).map((entry) => entry.path);
}

/** Kompakte Baumübersicht: Ordner mit Dateianzahl, danach die ersten Pfade. */
export function treeSummary(paths: string[], maxPaths = 160): string {
  const visible = paths.filter((path) => !SKIP.test(path));
  const dirs = new Map<string, number>();
  for (const path of visible) { const dir = path.includes('/') ? path.split('/').slice(0, Math.min(2, path.split('/').length - 1)).join('/') : '.'; dirs.set(dir, (dirs.get(dir) ?? 0) + 1); }
  const dirLines = [...dirs.entries()].sort((a, b) => b[1] - a[1]).slice(0, 30).map(([dir, count]) => `${dir}/ (${count})`);
  return `${visible.length} Dateien (ohne Abhängigkeiten/Binärdateien)\nOrdner: ${dirLines.join(', ')}\n${visible.slice(0, maxPaths).join('\n')}${visible.length > maxPaths ? `\n… ${visible.length - maxPaths} weitere` : ''}`;
}

// ── Rechnen ─────────────────────────────────────────────────────────────────────────────────────────────────────
/** Rechenausdrücke im Text finden und exakt auswerten (sicherer Auswerter, kein eval). */
export function exactCalculations(text: string): Array<{ expression: string; result: string }> {
  const normalized = text.replace(/(\d)\s*[x×]\s*(\d)/g, '$1*$2').replace(/÷/g, '/').replace(/−/g, '-').replace(/(\d),(\d)/g, '$1.$2');
  const results: Array<{ expression: string; result: string }> = [];
  // Prozent von: „19 % von 250“
  for (const match of normalized.matchAll(/(\d+(?:\.\d+)?)\s*%\s*(?:von|of)\s*(\d+(?:\.\d+)?)/gi)) {
    results.push({ expression: `${match[1]} % von ${match[2]}`, result: format(Number(match[1]) / 100 * Number(match[2])) });
  }
  const candidates = normalized.match(/(?:[a-z]{3,5}\(|[\d.(])(?:[\d.\s+\-*/^%(),]|[a-z]{3,5}\()*[\d)]/gi) ?? [];
  for (const raw of candidates) {
    const expression = raw.trim();
    if (!/[+\-*/^]/.test(expression) && !/^[a-z]{3,5}\(/i.test(expression)) continue;
    if (/^\d{1,2}\.\d{1,2}\.\d{2,4}$/.test(expression) || /^\d{4}-\d{2}-\d{2}$/.test(expression)) continue;
    try { const value = evaluate(expression.replace(/%/g, '/100'), {}); if (Number.isFinite(value)) results.push({ expression, result: format(value) }); } catch { /* kein gültiger Ausdruck */ }
  }
  const seen = new Set<string>();
  return results.filter((entry) => (seen.has(entry.expression) ? false : (seen.add(entry.expression), true))).slice(0, 12);
}
const format = (value: number) => (Number.isInteger(value) ? String(value) : String(Number(value.toPrecision(12))));

// ── Modelle ─────────────────────────────────────────────────────────────────────────────────────────────────────
export function modelTable(models: Array<Pick<ModelRecord, 'label' | 'providerId' | 'capabilities' | 'contextWindow' | 'costClass' | 'enabled' | 'qualityTier'> & { status?: string | null }>): string {
  const rows = models.slice(0, 80).map((model) => `| ${model.label} | ${model.providerId} | ${model.capabilities.filter((cap) => cap !== 'chat' && cap !== 'streaming').join(', ') || '–'} | ${model.contextWindow ? model.contextWindow.toLocaleString('de-DE') : 'unbekannt'} | ${model.costClass === 'free' ? 'kostenlos' : model.costClass === 'local' ? 'lokal' : model.costClass === 'paid' ? 'kostenpflichtig' : 'unbekannt'} | ${model.qualityTier} | ${model.enabled ? (model.status ?? 'aktiv') : 'aus'} |`);
  return `| Modell | Anbieter | Fähigkeiten | Kontext (Tokens) | Kosten | Qualitätsstufe (1–5, Einschätzung) | Status |\n|---|---|---|---|---|---|---|\n${rows.join('\n')}`;
}
