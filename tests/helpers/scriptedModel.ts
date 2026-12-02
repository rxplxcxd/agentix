/**
 * TEST-DOPPELGÄNGER: deterministischer, OpenAI-kompatibler Modellserver für automatisierte Tests.
 * Er entscheidet zustandslos anhand der übergebenen Nachrichten, damit auch ein neu gestarteter Worker
 * (nach einem harten Abbruch) korrekt weiterarbeiten kann. Wird ausschließlich in Tests verwendet.
 */
import { createServer, type Server } from 'node:http';

type Msg = { role: string; content: string | null; tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }>; tool_call_id?: string };
export interface ScriptedCall { name: string; args: Record<string, unknown> }
export type Script = (messages: Msg[], meta: { system: string; model: string; tools: string[] }) => { text?: string; calls?: ScriptedCall[]; httpStatus?: number; retryAfterSec?: number; errorMessage?: string };

export async function startScriptedModel(script: Script, options: { remaining?: number; limit?: number; delayMs?: number | ((meta: { model: string; tools: string[] }) => number); models?: string[]; rateHeaders?: boolean } = {}) {
  const requests: Array<{ at: number; messages: Msg[]; model: string; tools: string[]; maxTokens: number | null; chars: number }> = [];
  let counter = 0;
  const server: Server = createServer(async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*'); res.setHeader('Access-Control-Allow-Headers', '*'); res.setHeader('Access-Control-Allow-Methods', '*'); res.setHeader('Access-Control-Expose-Headers', '*');
    if (req.method === 'OPTIONS') { res.writeHead(204).end(); return; }
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    if (req.url?.endsWith('/models')) { res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ data: (options.models ?? ['scripted-1']).map((id) => ({ id, name: id === 'scripted-1' ? 'Scripted Test Model' : id, context_length: 64000, supported_parameters: ['tools'] })) })); return; }
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    const messages: Msg[] = body.messages ?? [];
    requests.push({ at: Date.now(), messages, model: String(body.model ?? ''), tools: (body.tools ?? []).map((tool: { function: { name: string } }) => tool.function.name), maxTokens: Number(body.max_tokens ?? body.max_completion_tokens ?? 0) || null, chars: JSON.stringify({ m: body.messages, t: body.tools }).length });
    const toolNames: string[] = (body.tools ?? []).map((tool: { function: { name: string } }) => tool.function.name);
    const delay = typeof options.delayMs === 'function' ? options.delayMs({ model: String(body.model ?? ''), tools: toolNames }) : options.delayMs;
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    let decision: ReturnType<Script>;
    try { decision = script(messages, { system: String(messages.find((message) => message.role === 'system')?.content ?? ''), model: String(body.model ?? ''), tools: toolNames }); }
    catch (error) { res.writeHead(500).end(JSON.stringify({ error: { message: String(error) } })); return; }
    counter += 1;
    if (decision.httpStatus) { res.writeHead(decision.httpStatus, { 'Content-Type': 'application/json', ...(decision.retryAfterSec ? { 'retry-after': String(decision.retryAfterSec) } : {}) }).end(JSON.stringify({ error: { message: decision.errorMessage ?? (decision.httpStatus === 429 ? 'Rate limit exceeded' : 'error') } })); return; }
    const toolCalls = (decision.calls ?? []).map((call, index) => ({ id: `call_${counter}_${index}`, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.args) } }));
    if (body.stream) {
      // Server-Sent Events wie bei OpenAI-kompatiblen Anbietern: Text in Stücken, danach Abschluss mit Nutzung.
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      const text = decision.text ?? '';
      const pieces = text.match(/.{1,6}/gs) ?? [];
      for (const piece of pieces) { res.write(`data: ${JSON.stringify({ id: `cmpl_${counter}`, choices: [{ index: 0, delta: { content: piece } }] })}\n\n`); await new Promise((resolve) => setTimeout(resolve, 25)); }
      if (toolCalls.length) res.write(`data: ${JSON.stringify({ id: `cmpl_${counter}`, choices: [{ index: 0, delta: { tool_calls: toolCalls.map((call, index) => ({ index, ...call })) } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ id: `cmpl_${counter}`, choices: [{ index: 0, delta: {}, finish_reason: toolCalls.length ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: JSON.stringify(messages).length >> 2, completion_tokens: 40, total_tokens: (JSON.stringify(messages).length >> 2) + 40 } })}\n\n`);
      res.end('data: [DONE]\n\n');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json', ...(options.rateHeaders === false ? {} : { 'x-ratelimit-limit-requests': String(options.limit ?? 1000), 'x-ratelimit-remaining-requests': String(options.remaining ?? Math.max(0, 1000 - counter)), 'x-ratelimit-reset-requests': '20h' }) });
    res.end(JSON.stringify({ id: `cmpl_${counter}`, choices: [{ index: 0, finish_reason: toolCalls.length ? 'tool_calls' : 'stop', message: { role: 'assistant', content: decision.text ?? '', ...(toolCalls.length ? { tool_calls: toolCalls } : {}) } }], usage: { prompt_tokens: JSON.stringify(messages).length >> 2, completion_tokens: 40, total_tokens: (JSON.stringify(messages).length >> 2) + 40 } }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  return { url: `http://127.0.0.1:${port}/v1`, requests, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

/** Hilfen zum Auswerten des Verlaufs. */
export function toolResults(messages: Msg[]) {
  const calls = new Map<string, ScriptedCall>();
  for (const message of messages) for (const call of message.tool_calls ?? []) calls.set(call.id, { name: call.function.name, args: JSON.parse(call.function.arguments || '{}') });
  return messages.filter((message) => message.role === 'tool').map((message) => ({ call: calls.get(message.tool_call_id ?? ''), content: String(message.content ?? '') }));
}

/**
 * Standard-Skript für den Hauptagenten: plant drei Aufgaben und arbeitet sie mit echten Werkzeugen ab
 * (Datei schreiben, Python über einen eigenständigen Testing-Subagent, Archiv erstellen und prüfen, Commit).
 */
export const PLAN = [
  { title: 'Notiz schreiben', work: { name: 'write_file', args: { path: 'notes/plan.md', content: '# Plan\n\n- Schritt 1\n- Schritt 2\n' } } },
  { title: 'Python-Auswertung', work: { name: 'spawn_subagent', args: { role: 'testing', instructions: 'Führe die Python-Auswertung aus und schreibe result.txt.', files: ['result.txt', 'chart.png'] } } },
  { title: 'Archiv bauen', work: { name: 'archive_create', args: { output: 'out/bundle.zip', paths: ['notes', 'result.txt'] } } },
] as const;

const PNG_SCRIPT = [
  'import zlib, struct',
  'w, h = 32, 16',
  "raw = b''.join(b'\\x00' + b''.join(bytes([x * 8 % 256, (x * 3 + y * 9) % 256, 200]) for x in range(w)) for y in range(h))",
  "def chunk(t, d): return struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)",
  "png = b'\\x89PNG\\r\\n\\x1a\\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(raw)) + chunk(b'IEND', b'')",
  "open('chart.png', 'wb').write(png)",
  "values = [3, 5, 8]",
  "open('result.txt', 'w').write(f'summe={sum(values)}\\n')",
  "print('Auswertung fertig', sum(values))",
].join('\n');

export const VIZ_ANSWER = [
  'Hier ist dein Sparrechner und die Kostenübersicht:',
  '```agentix-viz',
  JSON.stringify({ type: 'calculator', title: 'Sparrechner', inputs: [{ id: 'rate', label: 'Monatliche Sparrate', min: 0, max: 1000, step: 50, value: 200, unit: '€' }, { id: 'zins', label: 'Rendite p. a.', min: 0, max: 10, step: 0.5, value: 5, unit: '%' }, { id: 'jahre', label: 'Laufzeit', min: 1, max: 40, step: 1, value: 10, unit: 'Jahre' }], outputs: [{ id: 'einzahlung', label: 'Eingezahlt', formula: 'rate*12*jahre', unit: '€' }, { id: 'end', label: 'Endwert', formula: 'fv(rate, zins/1200, jahre*12)', unit: '€', highlight: true }], chart: { kind: 'line', to: 'jahre', label: 'Jahre', unit: '€', series: [{ name: 'Vermögen', formula: 'fv(rate, zins/1200, t*12)' }] }, note: 'Annahme: konstante Rendite, monatliche Verzinsung.' }),
  '```',
  '```agentix-viz',
  JSON.stringify({ type: 'table', title: 'Monatliche Kosten', columns: [{ key: 'posten', label: 'Posten' }, { key: 'betrag', label: 'Betrag', unit: '€' }], rows: [{ posten: 'Miete', betrag: 850 }, { posten: 'Lebensmittel', betrag: 320 }, { posten: 'Versicherung', betrag: 95 }], source: 'user' }),
  '```',
  'Die größte Position ist die Miete.',
].join('\n');

export const mainScript: Script = (messages, { system }) => {
  if (messages.at(-1)?.role === 'user' && String(messages.at(-1)?.content).includes('Sparrechner')) return { text: VIZ_ANSWER };
  // Fähigkeit @Websuche: Antwort nur, wenn Agentix Quellen in den Kontext gelegt hat (kein Tool Calling nötig).
  if (messages.at(-1)?.role === 'user' && String(messages.at(-1)?.content).includes('Everest')) {
    const all = messages.map((message) => String(message.content ?? '')).join('\n');
    return { text: all.includes('<sources>') && all.includes('8848') ? 'Der Mount Everest ist 8848 m hoch [1].' : 'KEINE QUELLEN ERHALTEN' };
  }
  if (system.includes('Testing Agent')) {
    const results = toolResults(messages);
    if (!results.some((result) => result.call?.name === 'run_python')) return { text: 'Ich führe die Auswertung aus.', calls: [{ name: 'run_python', args: { code: PNG_SCRIPT } }] };
    return { text: 'Python-Auswertung erledigt: result.txt (summe=16) und chart.png erzeugt.' };
  }
  const all = messages.map((message) => String(message.content ?? '')).join('\n');
  const ids = new Map<string, string>();
  for (const match of all.matchAll(/- (task_[a-z0-9]+): ([^\[\n]+?) \[/g)) ids.set(match[2].trim(), match[1]);
  for (const match of all.matchAll(/- (?:\[[a-z]+\] )?([^\[\n]+?) \[(task_[a-z0-9]+)\]/g)) if (!ids.has(match[1].trim())) ids.set(match[1].trim(), match[2]);
  if (!PLAN.every((step) => ids.has(step.title))) {
    return { text: 'Ich plane die Arbeit in drei Schritten.', calls: [{ name: 'report_status', args: { message: 'Ich teile die Arbeit jetzt in drei Teilaufgaben auf.' } }, { name: 'plan_tasks', args: { tasks: PLAN.map((step, index) => ({ title: step.title, priority: index + 1, dependsOn: index ? [PLAN[index - 1].title] : [], validation: [`${step.title} geprüft`] })) } }] };
  }
  const resume = messages.filter((message) => message.role === 'user').map((message) => String(message.content)).find((text) => text.includes('Erledigte Aufgaben:')) ?? '';
  const doneSection = resume.split('Erledigte Aufgaben:')[1]?.split('\n\n')[0] ?? '';
  const results = toolResults(messages);
  const completed = new Set<string>();
  for (const step of PLAN) {
    const id = ids.get(step.title)!;
    if (doneSection.includes(id)) completed.add(step.title);
    if (results.some((result) => result.call?.name === 'complete_task' && result.call.args.taskId === id && /^Abgeschlossen|bereits abgeschlossen/.test(result.content))) completed.add(step.title);
  }
  const next = PLAN.find((step) => !completed.has(step.title));
  if (!next) {
    if (!results.some((result) => result.call?.name === 'git_commit')) return { calls: [{ name: 'git_commit', args: { message: 'Agentix-Testauftrag abgeschlossen' } }] };
    return { text: 'Fertig: notes/plan.md geschrieben, Python-Auswertung durch den Testing Agent (summe=16, chart.png), Archiv out/bundle.zip erstellt und geprüft.' };
  }
  const id = ids.get(next.title)!;
  // Arbeitsschritt bereits im aktuellen Verlauf ausgeführt?
  const lastStart = results.map((result, index) => ({ result, index })).filter(({ result }) => result.call?.name === 'start_task' && result.call.args.taskId === id).at(-1)?.index ?? -1;
  const worked = results.slice(lastStart + 1).some((result) => result.call?.name === next.work.name);
  if (lastStart < 0) return { calls: [{ name: 'start_task', args: { taskId: id } }] };
  if (!worked) {
    const calls: ScriptedCall[] = [{ name: next.work.name, args: { ...next.work.args, ...(next.work.name === 'spawn_subagent' ? { taskId: id } : {}) } }];
    if (next.title === 'Archiv bauen') calls.push({ name: 'archive_verify', args: { path: 'out/bundle.zip' } });
    return { calls };
  }
  return { calls: [{ name: 'complete_task', args: { taskId: id, result: `${next.title} erledigt`, validation: 'Werkzeugergebnis geprüft' } }] };
};


/**
 * Liest das Übergabepaket (agentix.handoff/v1) aus dem Verlauf und erzeugt eine Bestätigung, wie sie ein
 * übernehmendes Modell geben muss. Die IDs stammen ausschließlich aus dem Pakettext.
 */
export function ackFromHandoff(messages: Msg[], overrides: Record<string, unknown> = {}) {
  const pkg = [...messages].reverse().find((message) => message.role === 'user' && String(message.content).includes('[Übergabepaket'))?.content ?? '';
  const section = (start: string) => String(pkg).split(start)[1]?.split(/\n\n|\n## /)[0] ?? '';
  const ids = (text: string) => [...text.matchAll(/\[(task_[a-z0-9]+)\]/g)].map((match) => match[1]);
  const docs = [...String(pkg).matchAll(/^### (\S+)/gm)].map((match) => match[1]);
  const compactDocs = String(pkg).includes('## Relevante Dokumentation') && !docs.length ? [...section('## Relevante Dokumentation\n').matchAll(/^- (\S+)/gm)].map((match) => match[1]) : [];
  const next = String(pkg).split('## Nächster konkreter Schritt\n')[1]?.split('\n')[0] ?? '';
  const title = String(messages.find((message) => message.role === 'user')?.content ?? '').split('\n')[0].replace(/^Auftrag: /, '');
  return {
    projectGoal: `Ziel: ${title} vollständig umsetzen`,
    completedTaskIds: ids(section('Erledigte Aufgaben:\n')),
    openTaskIds: ids(section('Offene Aufgaben:\n')),
    documentsReviewed: [...docs, ...compactDocs],
    requiredTools: ['read_file', 'write_file'],
    nextTaskId: ids(next)[0] ?? undefined,
    nextAction: `Weiter mit: ${next.slice(0, 120)}`,
    uncertain: false,
    ...overrides,
  };
}

/** Allgemeines Plan-Skript: plant Aufgaben, arbeitet sie nacheinander ab, bestätigt Übergaben, beantwortet QA-Prüfungen. */
export function planScript(plan: ReadonlyArray<{ title: string; work: ScriptedCall }>, options: { failWhen?: (meta: { model: string; done: number; messages: Msg[] }) => { httpStatus: number; retryAfterSec?: number } | null; commit?: boolean } = {}): Script {
  return (messages, meta) => {
    if (meta.system.includes('QA Agent')) {
      if (!toolResults(messages).some((result) => result.call?.name === 'git_diff') && meta.tools.includes('git_diff')) return { calls: [{ name: 'git_diff', args: {} }] };
      return { text: 'QA-Befund: Änderungen geprüft, keine Mängel. Gesamturteil: Qualität gehalten.' };
    }
    const results = toolResults(messages);
    const done = new Set<string>();
    const all = messages.map((message) => String(message.content ?? '')).join('\n');
    const ids = new Map<string, string>();
    for (const match of all.matchAll(/- (task_[a-z0-9]+): ([^\[\n]+?) \[/g)) ids.set(match[2].trim(), match[1]);
    for (const match of all.matchAll(/- (?:\[[a-z]+\] )?([^\[\n]+?) \[(task_[a-z0-9]+)\]/g)) if (!ids.has(match[1].trim())) ids.set(match[1].trim(), match[2]);
    const resume = [...messages].reverse().filter((message) => message.role === 'user').map((message) => String(message.content)).find((text) => text.includes('Erledigte Aufgaben:')) ?? '';
    const doneSection = resume.split('Erledigte Aufgaben:')[1]?.split('\n\n')[0] ?? '';
    for (const step of plan) {
      const id = ids.get(step.title);
      if (!id) continue;
      if (doneSection.includes(id)) done.add(step.title);
      if (results.some((result) => result.call?.name === 'complete_task' && result.call.args.taskId === id && /^Abgeschlossen|bereits abgeschlossen/.test(result.content))) done.add(step.title);
    }
    const failure = options.failWhen?.({ model: meta.model, done: done.size, messages });
    if (failure) return failure;
    if (meta.tools.includes('confirm_handoff')) {
      const lastConfirm = results.filter((result) => result.call?.name === 'confirm_handoff').at(-1);
      if (!lastConfirm || !lastConfirm.content.startsWith('Übergabe bestätigt')) return { text: 'Ich bestätige den übernommenen Zustand.', calls: [{ name: 'confirm_handoff', args: ackFromHandoff(messages) }] };
    }
    if (!plan.every((step) => ids.has(step.title))) {
      return { calls: [{ name: 'plan_tasks', args: { tasks: plan.map((step, index) => ({ title: step.title, priority: index + 1, dependsOn: index ? [plan[index - 1].title] : [], validation: [`${step.title} vorhanden`] })) } }] };
    }
    const next = plan.find((step) => !done.has(step.title));
    if (!next) {
      if (options.commit !== false && !results.some((result) => result.call?.name === 'git_commit') && meta.tools.includes('git_commit')) return { calls: [{ name: 'git_commit', args: { message: 'Arbeit abgeschlossen' } }] };
      return { text: `Fertig: ${plan.map((step) => step.title).join(', ')} erledigt.` };
    }
    const id = ids.get(next.title)!;
    const lastStart = results.map((result, index) => ({ result, index })).filter(({ result }) => result.call?.name === 'start_task' && result.call.args.taskId === id).at(-1)?.index ?? -1;
    if (lastStart < 0) return { calls: [{ name: 'start_task', args: { taskId: id } }] };
    const worked = results.slice(lastStart + 1).some((result) => result.call?.name === next.work.name);
    if (!worked) return { calls: [next.work] };
    return { calls: [{ name: 'complete_task', args: { taskId: id, result: `${next.title} erledigt`, validation: 'Datei geprüft' } }] };
  };
}
