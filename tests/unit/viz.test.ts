import { describe, expect, it } from 'vitest';
import { evaluate } from '../../src/core/expr';
import { computeCalculator, splitViz, validateViz, type CalculatorSpec } from '../../src/core/viz';

describe('Formel-Auswerter (ohne eval)', () => {
  it('rechnet mit Vorrang, Klammern, Funktionen und Variablen', () => {
    expect(evaluate('2 + 3 * 4 ^ 2', {})).toBe(50);
    expect(evaluate('(a + b) / 2', { a: 3, b: 5 })).toBe(4);
    expect(evaluate('round(fv(100, 0, 12), 2)', {})).toBe(1200);
    expect(evaluate('if(x > 10, 1, 2)', { x: 11 })).toBe(1);
    expect(evaluate('-x + 1', { x: 2 })).toBe(-1);
    expect(Math.round(evaluate('fv(200, 0.05/12, 120)', {}))).toBe(31056);
  });
  it('blockiert alles außer Rechnen', () => {
    for (const bad of ['constructor', 'this.x', 'a.b', 'alert(1)', 'x = 1', '`x`', '"a"', '[1]', 'process.exit()']) expect(() => evaluate(bad, { x: 1 })).toThrow();
    expect(() => evaluate('1'.repeat(600), {})).toThrow('zu lang');
  });
});

describe('Visualisierungsschema', () => {
  it('akzeptiert gültige Diagramme und begrenzt Datenmengen', () => {
    const result = validateViz({ type: 'chart', kind: 'donut', labels: Array.from({ length: 500 }, (_, i) => `L${i}`), series: [{ name: 'A', values: Array.from({ length: 500 }, (_, i) => i) }] });
    expect(result.ok).toBe(true);
    if (result.ok && result.spec.type === 'chart') { expect(result.spec.labels).toHaveLength(120); expect(result.spec.series[0].values).toHaveLength(120); }
  });
  it('lehnt Unsinn mit verständlichem Grund ab und erfindet keine Werte', () => {
    expect(validateViz({ type: 'script', code: 'alert(1)' })).toMatchObject({ ok: false });
    expect(validateViz({ type: 'chart', kind: 'bar', labels: ['a'], series: [{ name: 'x', values: ['1e999', NaN] }] })).toMatchObject({ ok: true, spec: { series: [{ values: [null] }] } });
    expect(validateViz({ type: 'calculator', inputs: [{ id: 'a b', min: 0, max: 1, value: 0 }] })).toMatchObject({ ok: false });
    expect(validateViz({ type: 'calculator', inputs: [{ id: 'a', min: 0, max: 1, value: 0 }], outputs: [{ id: 'x', formula: 'window.alert(1)' }] }).ok).toBe(true); // Fehler pro Ergebnis, nicht ausgeführt
  });
  it('Sparrechner: Ergebnisse und Verlauf folgen den Reglern', () => {
    const parsed = validateViz({ type: 'calculator', inputs: [{ id: 'rate', min: 0, max: 1000, value: 200 }, { id: 'zins', min: 0, max: 10, value: 5 }, { id: 'jahre', min: 1, max: 40, value: 10 }], outputs: [{ id: 'einzahlung', formula: 'rate*12*jahre' }, { id: 'end', formula: 'fv(rate, zins/1200, jahre*12)' }, { id: 'gewinn', formula: 'end - einzahlung' }], chart: { kind: 'line', to: 'jahre', series: [{ name: 'Vermögen', formula: 'fv(rate, zins/1200, t*12)' }] } });
    expect(parsed.ok).toBe(true);
    const spec = (parsed as { spec: CalculatorSpec }).spec;
    const a = computeCalculator(spec, { rate: 200, zins: 5, jahre: 10 });
    expect(a.outputs.einzahlung).toBe(24000);
    expect(Math.round(a.outputs.gewinn)).toBe(7056);
    expect(a.labels).toHaveLength(11);
    const b = computeCalculator(spec, { rate: 300, zins: 5, jahre: 20 });
    expect(b.series[0].points).toHaveLength(21);
    expect(b.outputs.end).toBeGreaterThan(a.outputs.end);
    const broken = computeCalculator({ ...spec, outputs: [{ id: 'x', label: 'x', formula: 'window.alert(1)' }] }, { rate: 1, zins: 1, jahre: 1 });
    expect(broken.errors.x).toBeTruthy();
  });
  it('zerlegt Antworten in Text und Darstellungen, auch unvollständig beim Streaming', () => {
    const parts = splitViz('Hier:\n```agentix-viz\n{"type":"metrics","items":[]}\n```\nFertig.');
    expect(parts.map((part) => part.kind)).toEqual(['markdown', 'viz', 'markdown']);
    expect(splitViz('Text\n```agentix-viz\n{"type":"ch').at(-1)).toMatchObject({ kind: 'viz', complete: false });
    expect(splitViz('nur Text')).toEqual([{ kind: 'markdown', text: 'nur Text' }]);
  });
});
