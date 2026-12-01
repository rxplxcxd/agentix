import { describe, expect, it, vi } from 'vitest';
import { ChatReporter } from '../../runner/chatReporter';
import type { AgentEvent } from '../../src/core/types';

let seq = 0;
const ev = (kind: AgentEvent['kind'], title: string, extra: Partial<AgentEvent> = {}): AgentEvent => ({ id: `e${++seq}`, seq, runId: 'r', at: '', agentId: 'main', taskId: null, kind, tool: null, status: 'info', title, detail: null, durationMs: null, callId: null, file: null, data: null, ...extra });

describe('Chat-Fortschritt', () => {
  it('meldet Start, Plan und Wechsel sofort, Normales gebündelt, keine Werkzeugdetails', async () => {
    vi.useFakeTimers();
    const sent: string[] = [];
    const reporter = new ChatReporter({ write: async (text) => { sent.push(text); }, importantDelayMs: 10, normalIntervalMs: 1000 });
    reporter.observe(ev('worker', 'Worker w1 startet den Auftrag'));
    reporter.observe(ev('plan', 'Aufgabenplan erstellt: 2 Aufgaben', { detail: '1. Projekt analysieren\n2. Feature bauen' }));
    reporter.observe(ev('tool', 'Datei gelesen: a.ts', { tool: 'read_file', status: 'ok' }));
    await vi.advanceTimersByTimeAsync(20);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatch(/übernommen/);
    expect(sent[0]).toMatch(/Mein Plan \(2 Schritte\)/);
    expect(sent[0]).not.toMatch(/a\.ts/);
    reporter.observe(ev('task', 'Aufgabe begonnen: Projekt analysieren', { status: 'started' }));
    reporter.observe(ev('status', 'Ich prüfe drei Implementierungswege.', { data: { source: 'agent' } }));
    await vi.advanceTimersByTimeAsync(500);
    expect(sent).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(600);
    expect(sent[1]).toMatch(/Schritt 1\/2: Projekt analysieren/);
    expect(sent[1]).toMatch(/drei Implementierungswege/);
    reporter.observe(ev('model', 'Gemini: Tageslimit erreicht.', { status: 'warning', data: { failure: 'quota-day' } }));
    await vi.advanceTimersByTimeAsync(20);
    expect(sent[2]).toMatch(/Tageslimit/);
    reporter.observe(ev('model', 'Gemini: Tageslimit erreicht.', { status: 'warning', data: { failure: 'quota-day' } }));
    await reporter.close();
    expect(sent).toHaveLength(3); // keine Dublette
    vi.useRealTimers();
  });
  it('Narrator-Zeilen gehen nicht direkt in den Chat, wohl aber als Zwischenstand nach langer Stille', async () => {
    let now = 0;
    const sent: string[] = [];
    const reporter = new ChatReporter({ write: async (text) => { sent.push(text); }, importantDelayMs: 0, now: () => now, silenceMs: 1000 });
    reporter.observe(ev('worker', 'Worker startet'));
    await reporter.flush();
    now = 500; reporter.observe(ev('status', 'Ich führe gerade die Tests aus.', { data: { source: 'narrator' } }));
    now = 2000; reporter.observe(ev('tool', 'Befehl', { tool: 'run_command', status: 'ok' }));
    await reporter.close();
    expect(sent.at(-1)).toBe('Zwischenstand: Ich führe gerade die Tests aus.');
  });
});
