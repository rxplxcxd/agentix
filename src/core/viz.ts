/**
 * Interaktive Darstellungen in Chat-Antworten. Das Modell liefert ausschließlich eine JSON-Beschreibung in einem
 * Codeblock ```agentix-viz```; sie wird hier gegen ein festes Schema mit Größenlimits geprüft. Gerendert werden nur
 * freigegebene Komponenten – nie HTML oder JavaScript aus der Antwort. Formeln laufen über core/expr (ohne eval).
 */
import { evaluate } from './expr';

export type DataSource = 'user' | 'computed' | 'estimate' | 'external';
export interface Series { name: string; values: Array<number | null> }
export interface ChartSpec { type: 'chart'; title?: string; kind: 'bar' | 'line' | 'pie' | 'donut'; unit?: string; labels: string[]; series: Series[]; source?: DataSource; note?: string }
export interface TableSpec { type: 'table'; title?: string; columns: Array<{ key: string; label: string; unit?: string; numeric?: boolean }>; rows: Array<Record<string, string | number | null>>; source?: DataSource; note?: string }
export interface MetricsSpec { type: 'metrics'; title?: string; items: Array<{ label: string; value: number | string; unit?: string; hint?: string }>; source?: DataSource }
export interface CalculatorSpec {
  type: 'calculator'; title?: string; note?: string;
  inputs: Array<{ id: string; label: string; min: number; max: number; step?: number; value: number; unit?: string }>;
  outputs: Array<{ id: string; label: string; formula: string; unit?: string; highlight?: boolean }>;
  /** Optionaler Verlauf: Variable t läuft von 0 bis „to“ (Zahl oder Eingabe-ID); je Linie eine Formel. */
  chart?: { kind: 'line' | 'bar'; to: number | string; label?: string; unit?: string; series: Array<{ name: string; formula: string }> };
  /** Optionale Aufteilung (z. B. Budget) aus Eingaben: Donut + Anteile. */
  breakdown?: { unit?: string; parts: string[] };
}
export interface TimelineSpec { type: 'timeline'; title?: string; items: Array<{ date?: string; title: string; detail?: string; status?: 'done' | 'active' | 'open' }> }
export interface ComparisonSpec { type: 'comparison'; title?: string; items: Array<{ title: string; price?: number; unit?: string; pros?: string[]; cons?: string[]; attributes?: Record<string, string | number> }>; source?: DataSource; note?: string }
export type VizSpec = ChartSpec | TableSpec | MetricsSpec | CalculatorSpec | TimelineSpec | ComparisonSpec;

const LIMITS = { labels: 120, series: 8, rows: 300, columns: 12, items: 40, inputs: 12, outputs: 16, text: 300, points: 600 };
const str = (value: unknown, max = LIMITS.text) => (typeof value === 'string' ? value.slice(0, max) : undefined);
const num = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const ID = /^[A-Za-z_][A-Za-z0-9_]{0,40}$/;
const SOURCES: DataSource[] = ['user', 'computed', 'estimate', 'external'];

export type VizResult = { ok: true; spec: VizSpec } | { ok: false; error: string };

export function validateViz(raw: unknown): VizResult {
  try { return { ok: true, spec: check(raw) }; } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) }; }
}

function fail(message: string): never { throw new Error(message); }

function check(raw: unknown): VizSpec {
  if (!raw || typeof raw !== 'object') fail('Keine Beschreibung');
  const value = raw as Record<string, unknown>;
  const source = SOURCES.includes(value.source as DataSource) ? value.source as DataSource : undefined;
  const title = str(value.title, 120); const note = str(value.note);
  switch (value.type) {
    case 'chart': {
      if (!['bar', 'line', 'pie', 'donut'].includes(value.kind as string)) fail('Diagrammart fehlt (bar, line, pie, donut)');
      const labels = Array.isArray(value.labels) ? value.labels.slice(0, LIMITS.labels).map((label) => String(label).slice(0, 60)) : fail('labels fehlen');
      const series = Array.isArray(value.series) ? value.series.slice(0, LIMITS.series).map((item, index) => {
        const entry = item as Record<string, unknown>;
        const values = Array.isArray(entry.values) ? entry.values.slice(0, labels.length).map(num) : fail(`Reihe ${index + 1}: values fehlen`);
        return { name: str(entry.name, 60) ?? `Reihe ${index + 1}`, values };
      }) : fail('series fehlen');
      if (!series.length || !labels.length) fail('Keine Daten');
      return { type: 'chart', kind: value.kind as ChartSpec['kind'], title, unit: str(value.unit, 12), labels, series, source, note };
    }
    case 'table': {
      const columns = Array.isArray(value.columns) ? value.columns.slice(0, LIMITS.columns).map((item) => { const col = item as Record<string, unknown>; const key = String(col.key ?? ''); if (!key) fail('Spalte ohne key'); return { key: key.slice(0, 40), label: str(col.label, 60) ?? key, unit: str(col.unit, 12), numeric: col.numeric === true }; }) : fail('columns fehlen');
      const rows = Array.isArray(value.rows) ? value.rows.slice(0, LIMITS.rows).map((item) => Object.fromEntries(columns.map((col) => { const cell = (item as Record<string, unknown>)?.[col.key]; return [col.key, typeof cell === 'number' ? (Number.isFinite(cell) ? cell : null) : cell == null ? null : String(cell).slice(0, LIMITS.text)]; }))) : fail('rows fehlen');
      return { type: 'table', title, columns: columns.map((col) => ({ ...col, numeric: col.numeric || rows.every((row) => row[col.key] == null || typeof row[col.key] === 'number') })), rows, source, note };
    }
    case 'metrics': {
      const items = Array.isArray(value.items) ? value.items.slice(0, LIMITS.items).map((item) => { const entry = item as Record<string, unknown>; return { label: str(entry.label, 60) ?? '', value: typeof entry.value === 'number' && Number.isFinite(entry.value) ? entry.value : String(entry.value ?? '–').slice(0, 40), unit: str(entry.unit, 12), hint: str(entry.hint, 120) }; }) : fail('items fehlen');
      return { type: 'metrics', title, items, source };
    }
    case 'calculator': {
      const inputs = Array.isArray(value.inputs) ? value.inputs.slice(0, LIMITS.inputs).map((item) => {
        const entry = item as Record<string, unknown>;
        const id = String(entry.id ?? ''); if (!ID.test(id)) fail(`Ungültige Eingabe-ID „${id}“`);
        const min = num(entry.min) ?? 0; const max = num(entry.max) ?? 100;
        if (max <= min) fail(`${id}: max muss größer als min sein`);
        const step = num(entry.step) ?? (max - min) / 100;
        return { id, label: str(entry.label, 60) ?? id, min, max, step: step > 0 ? step : (max - min) / 100, value: Math.min(max, Math.max(min, num(entry.value) ?? min)), unit: str(entry.unit, 12) };
      }) : fail('inputs fehlen');
      const known = new Set(inputs.map((input) => input.id));
      const outputs = Array.isArray(value.outputs) ? value.outputs.slice(0, LIMITS.outputs).map((item) => {
        const entry = item as Record<string, unknown>;
        const id = String(entry.id ?? ''); if (!ID.test(id)) fail(`Ungültige Ergebnis-ID „${id}“`);
        const formula = str(entry.formula, 500) ?? fail(`${id}: Formel fehlt`);
        known.add(id);
        return { id, label: str(entry.label, 60) ?? id, formula, unit: str(entry.unit, 12), highlight: entry.highlight === true };
      }) : [];
      const chartRaw = value.chart as Record<string, unknown> | undefined;
      const chart = chartRaw && Array.isArray(chartRaw.series) ? {
        kind: chartRaw.kind === 'bar' ? 'bar' as const : 'line' as const,
        to: typeof chartRaw.to === 'string' && known.has(chartRaw.to) ? chartRaw.to : Math.max(1, Math.min(LIMITS.points, num(chartRaw.to) ?? 10)),
        label: str(chartRaw.label, 40), unit: str(chartRaw.unit, 12),
        series: chartRaw.series.slice(0, LIMITS.series).map((item, index) => { const entry = item as Record<string, unknown>; return { name: str(entry.name, 60) ?? `Reihe ${index + 1}`, formula: str(entry.formula, 500) ?? fail('Verlaufsformel fehlt') }; }),
      } : undefined;
      const breakdownRaw = value.breakdown as Record<string, unknown> | undefined;
      const breakdown = breakdownRaw && Array.isArray(breakdownRaw.parts) ? { unit: str(breakdownRaw.unit, 12), parts: breakdownRaw.parts.map(String).filter((part) => known.has(part)).slice(0, 16) } : undefined;
      const spec: CalculatorSpec = { type: 'calculator', title, note, inputs, outputs, chart, breakdown };
      computeCalculator(spec, Object.fromEntries(inputs.map((input) => [input.id, input.value]))); // Formeln vorab prüfen
      return spec;
    }
    case 'timeline': {
      const items = Array.isArray(value.items) ? value.items.slice(0, LIMITS.items).map((item) => { const entry = item as Record<string, unknown>; return { date: str(entry.date, 40), title: str(entry.title, 120) ?? '', detail: str(entry.detail), status: ['done', 'active', 'open'].includes(entry.status as string) ? entry.status as 'done' : undefined }; }) : fail('items fehlen');
      return { type: 'timeline', title, items };
    }
    case 'comparison': {
      const items = Array.isArray(value.items) ? value.items.slice(0, 6).map((item) => {
        const entry = item as Record<string, unknown>;
        const attributes = entry.attributes && typeof entry.attributes === 'object' ? Object.fromEntries(Object.entries(entry.attributes as Record<string, unknown>).slice(0, 12).map(([key, cell]) => [key.slice(0, 40), typeof cell === 'number' && Number.isFinite(cell) ? cell : String(cell ?? '').slice(0, 120)])) : undefined;
        const list = (raw: unknown) => (Array.isArray(raw) ? raw.slice(0, 8).map((text) => String(text).slice(0, 160)) : undefined);
        return { title: str(entry.title, 80) ?? '', price: num(entry.price) ?? undefined, unit: str(entry.unit, 12), pros: list(entry.pros), cons: list(entry.cons), attributes };
      }) : fail('items fehlen');
      return { type: 'comparison', title, items, source, note };
    }
    default: return fail(`Unbekannter Typ „${String(value.type)}“`);
  }
}

export interface CalculatorResult { outputs: Record<string, number>; errors: Record<string, string>; series: Array<{ name: string; points: number[] }>; labels: string[] }

/** Berechnet alle Ergebnisse (in Reihenfolge, spätere dürfen frühere nutzen) und den optionalen Verlauf. */
export function computeCalculator(spec: CalculatorSpec, values: Record<string, number>): CalculatorResult {
  const scope: Record<string, number> = { ...values };
  const outputs: Record<string, number> = {}; const errors: Record<string, string> = {};
  for (const output of spec.outputs) {
    try { const result = evaluate(output.formula, scope); scope[output.id] = result; outputs[output.id] = result; }
    catch (error) { errors[output.id] = error instanceof Error ? error.message : String(error); scope[output.id] = Number.NaN; }
  }
  const series: CalculatorResult['series'] = []; const labels: string[] = [];
  if (spec.chart) {
    const to = Math.max(1, Math.min(LIMITS.points, Math.round(typeof spec.chart.to === 'string' ? scope[spec.chart.to] ?? 10 : spec.chart.to)));
    for (let t = 0; t <= to; t += 1) labels.push(String(t));
    for (const line of spec.chart.series) {
      const points: number[] = [];
      for (let t = 0; t <= to; t += 1) { try { points.push(evaluate(line.formula, { ...scope, t })); } catch (error) { errors[line.name] = error instanceof Error ? error.message : String(error); break; } }
      series.push({ name: line.name, points });
    }
  }
  return { outputs, errors, series, labels };
}

export type Segment = { kind: 'markdown'; text: string } | { kind: 'viz'; raw: string; complete: boolean };

/** Teilt eine Antwort in Markdown und Visualisierungsblöcke (auch unvollständige während des Streamings). */
export function splitViz(text: string): Segment[] {
  const segments: Segment[] = [];
  const pattern = /```agentix-viz[^\n]*\n([\s\S]*?)(```|$)/g;
  let last = 0; let match: RegExpExecArray | null;
  while ((match = pattern.exec(text))) {
    if (match.index > last) segments.push({ kind: 'markdown', text: text.slice(last, match.index) });
    segments.push({ kind: 'viz', raw: match[1], complete: match[2] === '```' });
    last = match.index + match[0].length;
    if (!match[0].length) break;
  }
  if (last < text.length) segments.push({ kind: 'markdown', text: text.slice(last) });
  return segments.length ? segments : [{ kind: 'markdown', text }];
}

/** Kurzanleitung für das Modell – nur angehängt, wenn die Nachricht nach Zahlen, Vergleich oder Planung klingt. */
export const VIZ_PROMPT = `Interaktive Darstellung (nur wenn sie echten Mehrwert hat, z. B. Kosten, Anteile, Entwicklungen, Vergleiche, Pläne): Codeblock \`\`\`agentix-viz mit genau einem JSON-Objekt. Typen:
{"type":"chart","kind":"bar|line|pie|donut","title":"…","unit":"€|%|…","labels":["…"],"series":[{"name":"…","values":[1,2]}],"source":"user|computed|estimate|external"}
{"type":"table","title":"…","columns":[{"key":"name","label":"Name"},{"key":"preis","label":"Preis","unit":"€"}],"rows":[{"name":"A","preis":9}]}
{"type":"metrics","items":[{"label":"Summe","value":1200,"unit":"€"}]}
{"type":"calculator","title":"…","inputs":[{"id":"rate","label":"Sparrate","min":0,"max":2000,"step":25,"value":200,"unit":"€"}],"outputs":[{"id":"end","label":"Endwert","formula":"fv(rate, zins/1200, jahre*12)","unit":"€","highlight":true}],"chart":{"kind":"line","to":"jahre","label":"Jahre","series":[{"name":"Vermögen","formula":"fv(rate, zins/1200, t*12)"}]},"breakdown":{"parts":["miete","essen"]}}
{"type":"timeline","items":[{"date":"2026","title":"…","status":"done|active|open"}]}
{"type":"comparison","items":[{"title":"…","price":9.99,"unit":"€","pros":["…"],"cons":["…"],"attributes":{"Speicher":"128 GB"}}]}
Formeln: + - * / ^ %, min, max, round(x,n), abs, sqrt, pow, log, exp, clamp, if(bedingung,a,b), fv(rate,zinsProPeriode,perioden,start); Variablen = Eingabe-IDs, frühere Ergebnis-IDs, im Verlauf t. Keine Werte erfinden: unbekannte Daten weglassen oder als Annahme kennzeichnen (source "estimate"). Erkläre im Text kurz, was die Darstellung zeigt.`;

export const wantsViz = (text: string) => /\d|kosten|budget|ausgaben|einnahmen|vergleich|vs\.?|plan|zeitplan|zeitstrahl|zeitachse|statistik|diagramm|grafik|chart|tabelle|rechn|spar|zins|rendite|kredit|anteil|prozent|entwicklung|wachstum|preis|kalender|übersicht/i.test(text);
