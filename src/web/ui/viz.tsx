/**
 * Interaktive Chat-Darstellungen. Eingabe ist ausschließlich eine geprüfte Beschreibung (core/viz) – keine HTML- oder
 * Skriptausführung aus Modellantworten. Diagramme sind eigenes SVG (keine Fremdbibliothek, keine Lizenzfragen).
 */
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { computeCalculator, validateViz, type CalculatorSpec, type ChartSpec, type ComparisonSpec, type DataSource, type MetricsSpec, type TableSpec, type TimelineSpec, type VizSpec } from '../../core/viz';
import { Icon } from './icons';

const PALETTE = ['var(--viz-1)', 'var(--viz-2)', 'var(--viz-3)', 'var(--viz-4)', 'var(--viz-5)', 'var(--viz-6)', 'var(--viz-7)', 'var(--viz-8)'];
const SOURCE_LABEL: Record<DataSource, string> = { user: 'Deine Angaben', computed: 'Berechnet', estimate: 'Annahme/Schätzung', external: 'Externe Daten' };
const isMoney = (unit?: string) => unit === '€' || unit === 'EUR';

export function fmt(value: number | null | undefined, unit?: string, compact = false): string {
  if (value == null || !Number.isFinite(value)) return '–';
  if (isMoney(unit)) return new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR', minimumFractionDigits: Number.isInteger(value) || Math.abs(value) >= 1000 || compact ? 0 : 2, maximumFractionDigits: Math.abs(value) >= 1000 || compact ? 0 : 2, notation: compact && Math.abs(value) >= 100_000 ? 'compact' : 'standard' }).format(value);
  const number = new Intl.NumberFormat('de-DE', { maximumFractionDigits: Math.abs(value) >= 100 ? 0 : 2, notation: compact && Math.abs(value) >= 100_000 ? 'compact' : 'standard' }).format(value);
  return unit ? (unit === '%' ? `${number} %` : `${number} ${unit}`) : number;
}

const reducedMotion = () => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Zahl weich von altem zu neuem Wert führen (rAF, ~260 ms); bei reduzierter Bewegung sofort. */
function useTween(target: number) {
  const [value, setValue] = useState(target);
  const from = useRef(target);
  useEffect(() => {
    if (!Number.isFinite(target) || reducedMotion()) { from.current = target; setValue(target); return; }
    const start = performance.now(); const origin = Number.isFinite(from.current) ? from.current : target;
    let frame = 0;
    const step = (now: number) => { const p = Math.min(1, (now - start) / 260); const eased = 1 - (1 - p) ** 3; const next = origin + (target - origin) * eased; setValue(next); from.current = next; if (p < 1) frame = requestAnimationFrame(step); };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [target]);
  return value;
}

function Num({ value, unit }: { value: number; unit?: string }) { return <>{fmt(useTween(value), unit)}</>; }
function Source({ source, note }: { source?: DataSource; note?: string }) {
  if (!source && !note) return null;
  return <p class="viz-foot">{source ? <span class={`viz-source s-${source}`}>{SOURCE_LABEL[source]}</span> : null}{note ? <span>{note}</span> : null}</p>;
}

// ───────────── Diagramme ─────────────

/** Runde Achsenschritte (1, 2, 2,5, 5 × 10ⁿ) – vier Intervalle mit glatten Werten. */
function niceStep(span: number) { const raw = span / 4; const power = 10 ** Math.floor(Math.log10(raw || 1)); const unit = [1, 2, 2.5, 5, 10].find((step) => step * power >= raw) ?? 10; return unit * power; }

export function ChartView({ kind, labels, series, unit, height = 220 }: { kind: ChartSpec['kind']; labels: string[]; series: Array<{ name: string; values: Array<number | null> }>; unit?: string; height?: number }) {
  const [active, setActive] = useState<number | null>(null);
  if (kind === 'pie' || kind === 'donut') return <PieView labels={labels} values={series[0]?.values ?? []} unit={unit} donut={kind === 'donut'} />;
  const width = 560; const pad = { l: 56, r: 12, t: 12, b: 28 };
  const values = series.flatMap((item) => item.values).filter((value): value is number => value != null);
  const step = niceStep(Math.max(0, ...values) - Math.min(0, ...values) || 1);
  const min = Math.floor(Math.min(0, ...values) / step) * step; const max = Math.max(step, Math.ceil(Math.max(0, ...values) / step) * step);
  const span = max - min || 1;
  const ticks = Array.from({ length: Math.round(span / step) + 1 }, (_, index) => min + step * index);
  const y = (value: number) => pad.t + (height - pad.t - pad.b) * (1 - (value - min) / span);
  const plotW = width - pad.l - pad.r;
  const x = (index: number) => pad.l + (labels.length <= 1 ? plotW / 2 : (plotW * index) / (labels.length - 1));
  const band = plotW / Math.max(1, labels.length);
  const every = Math.max(1, Math.ceil(labels.length / 8));
  const pick = (event: PointerEvent) => {
    const box = (event.currentTarget as SVGElement).getBoundingClientRect();
    const px = ((event.clientX - box.left) / box.width) * width;
    const index = kind === 'bar' ? Math.floor((px - pad.l) / band) : Math.round(((px - pad.l) / plotW) * (labels.length - 1));
    setActive(index >= 0 && index < labels.length ? index : null);
  };
  return (
    <div class="viz-chart">
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`Diagramm: ${series.map((item) => item.name).join(', ')}`} onPointerMove={pick} onPointerDown={pick} onPointerLeave={() => setActive(null)}>
        {ticks.map((value) => { return <g key={value}><line x1={pad.l} x2={width - pad.r} y1={y(value)} y2={y(value)} class="viz-grid" /><text x={pad.l - 8} y={y(value)} class="viz-axis" text-anchor="end" dominant-baseline="middle">{fmt(value, unit, true)}</text></g>; })}
        {labels.map((label, index) => (index % every === 0 ? <text key={label + index} x={kind === 'bar' ? pad.l + band * (index + 0.5) : x(index)} y={height - 8} class="viz-axis" text-anchor="middle">{label.length > 12 ? `${label.slice(0, 11)}…` : label}</text> : null))}
        {kind === 'bar' ? series.map((item, s) => item.values.map((value, index) => {
          if (value == null) return null;
          const w = (band * 0.72) / series.length; const left = pad.l + band * index + band * 0.14 + w * s;
          const top = y(Math.max(0, value)); const bottom = y(Math.min(0, value));
          return <rect key={`${s}-${index}`} class={`viz-bar ${active === index ? 'on' : ''}`} x={left} y={top} width={Math.max(1, w - 2)} height={Math.max(0.5, bottom - top)} rx={Math.min(6, w / 3)} fill={PALETTE[s % PALETTE.length]} style={{ animationDelay: `${Math.min(index * 18, 360)}ms` }} />;
        })) : series.map((item, s) => {
          const points = item.values.map((value, index) => (value == null ? null : `${x(index)},${y(value)}`)).filter(Boolean).join(' ');
          return <g key={s}><polyline class="viz-line" points={points} stroke={PALETTE[s % PALETTE.length]} />{active != null && item.values[active] != null ? <circle cx={x(active)} cy={y(item.values[active]!)} r={4.5} fill={PALETTE[s % PALETTE.length]} class="viz-dot" /> : null}</g>;
        })}
        {active != null && kind === 'line' ? <line x1={x(active)} x2={x(active)} y1={pad.t} y2={height - pad.b} class="viz-cursor" /> : null}
      </svg>
      {active != null ? <div class="viz-tip" role="status"><strong>{labels[active]}</strong>{series.map((item, s) => <span key={s}><i style={{ background: PALETTE[s % PALETTE.length] }} />{item.name}: {fmt(item.values[active], unit)}</span>)}</div> : null}
      {series.length > 1 ? <div class="viz-legend">{series.map((item, s) => <span key={s}><i style={{ background: PALETTE[s % PALETTE.length] }} />{item.name}</span>)}</div> : null}
    </div>
  );
}

function PieView({ labels, values, unit, donut }: { labels: string[]; values: Array<number | null>; unit?: string; donut: boolean }) {
  const [active, setActive] = useState<number | null>(null);
  const parts = labels.map((label, index) => ({ label, value: Math.max(0, values[index] ?? 0), color: PALETTE[index % PALETTE.length] })).filter((part) => part.value > 0);
  const total = parts.reduce((sum, part) => sum + part.value, 0);
  const largest = parts.reduce((best, part, index) => (part.value > (parts[best]?.value ?? -1) ? index : best), 0);
  const r = 70; const c = 2 * Math.PI * r; let offset = 0;
  if (!total) return <p class="muted small">Keine positiven Werte für ein Kreisdiagramm.</p>;
  const shown = active ?? largest;
  return (
    <div class="viz-pie">
      <svg viewBox="0 0 200 200" role="img" aria-label="Anteile">
        <g transform="rotate(-90 100 100)">
          {parts.map((part, index) => { const length = (part.value / total) * c; const node = <circle key={part.label} cx="100" cy="100" r={r} fill="none" stroke={part.color} stroke-width={donut ? (index === shown ? 34 : 28) : r * 2} stroke-dasharray={`${length} ${c - length}`} stroke-dashoffset={-offset} class="viz-arc" onPointerEnter={() => setActive(index)} onPointerDown={() => setActive(index)} onPointerLeave={() => setActive(null)} />; offset += length; return node; })}
        </g>
        {donut ? <><text x="100" y="94" text-anchor="middle" class="viz-pie-label">{parts[shown].label.slice(0, 16)}</text><text x="100" y="116" text-anchor="middle" class="viz-pie-value">{Math.round((parts[shown].value / total) * 100)} %</text></> : null}
      </svg>
      <ul class="viz-shares">{parts.map((part, index) => <li key={part.label} class={index === shown ? 'on' : ''} onPointerEnter={() => setActive(index)} onPointerLeave={() => setActive(null)}><i style={{ background: part.color }} /><span>{part.label}</span><strong>{fmt(part.value, unit)}</strong><small>{Math.round((part.value / total) * 1000) / 10} %</small></li>)}
        <li class="viz-total"><span>Summe</span><strong>{fmt(total, unit)}</strong></li></ul>
    </div>
  );
}

// ───────────── Tabelle ─────────────

function TableView({ spec }: { spec: TableSpec }) {
  const [sort, setSort] = useState<{ key: string; dir: 1 | -1 } | null>(null);
  const [filter, setFilter] = useState('');
  const rows = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    const filtered = needle ? spec.rows.filter((row) => spec.columns.some((col) => String(row[col.key] ?? '').toLowerCase().includes(needle))) : spec.rows;
    if (!sort) return filtered;
    return [...filtered].sort((a, b) => { const x = a[sort.key]; const y = b[sort.key]; if (x == null) return 1; if (y == null) return -1; return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'de')) * sort.dir; });
  }, [spec, sort, filter]);
  const sums = spec.columns.filter((col) => col.numeric && spec.rows.length > 1 && (isMoney(col.unit) || /summe|betrag|kosten|preis|anzahl/i.test(col.label)));
  return (
    <div class="viz-table">
      {spec.rows.length > 6 ? <div class="viz-tools"><label class="viz-filter"><Icon name="search" size={14} /><input type="search" value={filter} placeholder="Filtern" aria-label="Tabelle filtern" onInput={(event) => setFilter((event.target as HTMLInputElement).value)} /></label><small class="muted">{rows.length} von {spec.rows.length}</small>{sort || filter ? <button type="button" class="viz-reset" onClick={() => { setSort(null); setFilter(''); }}>Zurücksetzen</button> : null}</div> : null}
      <div class="viz-table-scroll"><table>
        <thead><tr>{spec.columns.map((col) => <th key={col.key} class={col.numeric ? 'num' : ''} aria-sort={sort?.key === col.key ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}><button type="button" onClick={() => setSort(sort?.key === col.key ? (sort.dir === 1 ? { key: col.key, dir: -1 } : null) : { key: col.key, dir: 1 })}>{col.label}{col.unit && !isMoney(col.unit) ? ` (${col.unit})` : ''}<Icon name={sort?.key === col.key ? (sort.dir === 1 ? 'up' : 'down') : 'sort'} size={12} /></button></th>)}</tr></thead>
        <tbody>{rows.map((row, index) => <tr key={index}>{spec.columns.map((col) => <td key={col.key} data-label={col.label} class={col.numeric ? 'num' : ''}>{typeof row[col.key] === 'number' ? fmt(row[col.key] as number, col.unit) : row[col.key] ?? '–'}</td>)}</tr>)}</tbody>
        {sums.length ? <tfoot><tr>{spec.columns.map((col, index) => <td key={col.key} data-label={col.label} class={col.numeric ? 'num' : ''}>{sums.includes(col) ? fmt(rows.reduce((sum, row) => sum + (typeof row[col.key] === 'number' ? row[col.key] as number : 0), 0), col.unit) : index === 0 ? 'Summe' : ''}</td>)}</tr></tfoot> : null}
      </table></div>
    </div>
  );
}

// ───────────── Kennzahlen, Rechner, Zeitachse, Vergleich ─────────────

function MetricsView({ spec }: { spec: MetricsSpec }) {
  return <div class="viz-metrics">{spec.items.map((item) => <div key={item.label} class="viz-metric"><small>{item.label}</small><strong>{typeof item.value === 'number' ? <Num value={item.value} unit={item.unit} /> : item.value}</strong>{item.hint ? <span>{item.hint}</span> : null}</div>)}</div>;
}

function CalculatorView({ spec }: { spec: CalculatorSpec }) {
  const initial = useMemo(() => Object.fromEntries(spec.inputs.map((input) => [input.id, input.value])), [spec]);
  const [values, setValues] = useState<Record<string, number>>(initial);
  const result = useMemo(() => computeCalculator(spec, values), [spec, values]);
  const changed = spec.inputs.some((input) => values[input.id] !== initial[input.id]);
  const breakdown = spec.breakdown?.parts.map((id) => ({ id, label: spec.inputs.find((input) => input.id === id)?.label ?? spec.outputs.find((output) => output.id === id)?.label ?? id, value: values[id] ?? result.outputs[id] ?? 0 })) ?? [];
  return (
    <div class="viz-calc">
      <div class="viz-inputs">{spec.inputs.map((input) => (
        <label key={input.id} class="viz-slider">
          <span class="viz-slider-head"><span>{input.label}</span><strong><Num value={values[input.id]} unit={input.unit} /></strong></span>
          <input type="range" min={input.min} max={input.max} step={input.step} value={values[input.id]} aria-label={input.label} aria-valuetext={fmt(values[input.id], input.unit)} style={{ '--fill': `${((values[input.id] - input.min) / (input.max - input.min)) * 100}%` } as Record<string, string>}
            onInput={(event) => { const next = Number((event.target as HTMLInputElement).value); setValues((current) => ({ ...current, [input.id]: next })); }} />
        </label>
      ))}</div>
      {spec.outputs.length ? <div class="viz-metrics">{spec.outputs.map((output) => <div key={output.id} class={`viz-metric ${output.highlight ? 'hl' : ''}`}><small>{output.label}</small><strong>{result.errors[output.id] ? '–' : <Num value={result.outputs[output.id]} unit={output.unit} />}</strong>{result.errors[output.id] ? <span class="viz-err">Formel: {result.errors[output.id]}</span> : null}</div>)}</div> : null}
      {breakdown.length ? <PieView labels={breakdown.map((part) => part.label)} values={breakdown.map((part) => part.value)} unit={spec.breakdown?.unit} donut /> : null}
      {spec.chart && result.series.length ? <><ChartView kind={spec.chart.kind} labels={result.labels} series={result.series.map((line) => ({ name: line.name, values: line.points }))} unit={spec.chart.unit} />{spec.chart.label ? <p class="viz-axis-title">{spec.chart.label}</p> : null}</> : null}
      <div class="viz-actions"><button type="button" class="viz-reset" disabled={!changed} onClick={() => setValues(initial)}><Icon name="repeat" size={13} />Ausgangswerte</button></div>
      {spec.note ? <p class="viz-foot"><span>{spec.note}</span></p> : null}
    </div>
  );
}

function TimelineView({ spec }: { spec: TimelineSpec }) {
  return <ol class="viz-timeline">{spec.items.map((item, index) => <li key={index} class={`t-${item.status ?? 'open'}`}><span class="viz-tl-dot" aria-hidden="true" /><div>{item.date ? <time>{item.date}</time> : null}<strong>{item.title}</strong>{item.detail ? <p>{item.detail}</p> : null}</div></li>)}</ol>;
}

function ComparisonView({ spec }: { spec: ComparisonSpec }) {
  const prices = spec.items.map((item) => item.price).filter((price): price is number => price != null);
  const cheapest = prices.length > 1 ? Math.min(...prices) : null;
  const keys = [...new Set(spec.items.flatMap((item) => Object.keys(item.attributes ?? {})))];
  return (
    <div class="viz-compare">{spec.items.map((item) => (
      <div key={item.title} class={`viz-option ${item.price != null && item.price === cheapest ? 'best' : ''}`}>
        <div class="viz-option-head"><strong>{item.title}</strong>{item.price != null ? <span class="viz-price">{fmt(item.price, item.unit ?? '€')}</span> : null}{item.price != null && item.price === cheapest ? <span class="viz-flag">günstigste Option</span> : null}</div>
        {keys.length ? <dl>{keys.map((key) => <><dt key={`t${key}`}>{key}</dt><dd key={`d${key}`}>{item.attributes?.[key] ?? '–'}</dd></>)}</dl> : null}
        {item.pros?.length ? <ul class="viz-pros">{item.pros.map((pro) => <li key={pro}><Icon name="check" size={13} />{pro}</li>)}</ul> : null}
        {item.cons?.length ? <ul class="viz-cons">{item.cons.map((con) => <li key={con}><Icon name="close" size={13} />{con}</li>)}</ul> : null}
      </div>
    ))}</div>
  );
}

function Render({ spec }: { spec: VizSpec }) {
  switch (spec.type) {
    case 'chart': return <><ChartView kind={spec.kind} labels={spec.labels} series={spec.series} unit={spec.unit} /><Source source={spec.source} note={spec.note} /></>;
    case 'table': return <><TableView spec={spec} /><Source source={spec.source} note={spec.note} /></>;
    case 'metrics': return <><MetricsView spec={spec} /><Source source={spec.source} /></>;
    case 'calculator': return <CalculatorView spec={spec} />;
    case 'timeline': return <TimelineView spec={spec} />;
    case 'comparison': return <><ComparisonView spec={spec} /><Source source={spec.source} note={spec.note} /></>;
  }
}

/** Ein Visualisierungsblock aus einer Chat-Antwort (prüft, rendert oder erklärt verständlich, warum nicht). */
export function VizBlock({ raw, complete }: { raw: string; complete: boolean }) {
  const parsed = useMemo(() => { if (!complete) return null; try { return validateViz(JSON.parse(raw)); } catch (error) { return { ok: false as const, error: `Kein gültiges JSON (${error instanceof Error ? error.message : String(error)})` }; } }, [raw, complete]);
  if (!parsed) return <div class="viz-card viz-pending shimmer" aria-busy="true"><Icon name="chart" size={16} /> Darstellung wird erstellt …</div>;
  if (!parsed.ok) return <div class="viz-card viz-invalid"><p><Icon name="alert" size={14} /> Darstellung konnte nicht angezeigt werden: {parsed.error}</p><details><summary>Rohdaten</summary><pre>{raw.slice(0, 4000)}</pre></details></div>;
  return <figure class={`viz-card viz-${parsed.spec.type}`}>{parsed.spec.title ? <figcaption>{parsed.spec.title}</figcaption> : null}<Render spec={parsed.spec} /></figure>;
}
