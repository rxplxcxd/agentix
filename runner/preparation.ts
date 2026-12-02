/**
 * Tool-Calling-Engpass: Ist gerade kein kostenloses Modell mit Werkzeugen frei, steht der Auftrag nicht einfach still.
 *
 *  1. Deterministisch einordnen, welche offenen Aufgaben Werkzeuge zum AUSFÜHREN brauchen (schreiben, Befehle, Commits)
 *     und welche nur Lesen + Denken brauchen (Analyse, Plan, Review, Entwurf).
 *  2. Für vorbereitbare Aufgaben liest Agentix die passenden Dateien selbst (ohne Modell) und gibt sie einem verfügbaren
 *     Modell OHNE Tool Calling mit einem festen Ausgabevertrag.
 *  3. Ausgaben werden deterministisch geprüft und als „vorbereitet, ungeprüft“ gespeichert – nie als erledigt. Ein Modell
 *     mit Werkzeugen prüft und übernimmt sie später (spart dort Lesezugriffe und Tokens).
 *  4. Ist nichts mehr sinnvoll machbar, pausiert der Auftrag mit klarer Begründung bis zum nächsten Reset – keine
 *     wiederholten aussichtslosen Versuche.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { keywords, pickRepoFiles, contextBudget, treeSummary } from '../src/core/chatContext';
import type { ModelRecord, TaskNode } from '../src/core/types';

/** Werkzeuge, deren Wirkung Agentix für ein Modell ohne Tool Calling deterministisch nachbilden kann (nur lesend). */
export const READ_ONLY_TOOLS = new Set(['list_files', 'read_file', 'search_files', 'file_info', 'diff_files', 'file_history', 'git_status', 'git_diff', 'git_log', 'archive_list', 'web_search', 'fetch_url', 'save_note', 'report_status']);
const EXECUTE_WORDS = /\b(implementier|änder|aender|schreib|erstell|anleg|lösch|loesch|commit|push|deploy|install|build|baue|kompilier|führe .* aus|ausführ|teste|run |render|exportier|veröffentlich|merge|refactor|fix|behebe)/i;

export type TaskNeed = 'read-only' | 'execute';

/** Rein deterministisch: Werkzeugliste der Aufgabe, sonst Verben in Titel/Beschreibung. */
export function classifyTask(task: Pick<TaskNode, 'requiredTools' | 'title' | 'description'>): TaskNeed {
  if (task.requiredTools.length) return task.requiredTools.every((tool) => READ_ONLY_TOOLS.has(tool)) ? 'read-only' : 'execute';
  return EXECUTE_WORDS.test(`${task.title} ${task.description}`) ? 'execute' : 'read-only';
}

export interface Prepared { by: string; at: string; file: string; kind: 'analysis' | 'draft'; summary: string; validated: boolean; reviewed: boolean }
export type PreparableTask = TaskNode & { prepared?: Prepared | null };

/** Offene Aufgaben, deren Abhängigkeiten erledigt oder vorbereitet sind, und die noch nicht vorbereitet wurden. */
export function preparationCandidates(tasks: PreparableTask[], rootId: string | null, max = 4): PreparableTask[] {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const ready = (task: PreparableTask) => task.dependsOn.every((id) => { const dep = byId.get(id); return !dep || dep.status === 'completed' || Boolean(dep.prepared); });
  return tasks.filter((task) => task.id !== rootId && ['pending', 'ready'].includes(task.status) && !task.prepared && ready(task))
    .sort((a, b) => b.priority - a.priority || a.order - b.order).slice(0, max);
}

/** Fester Ausgabevertrag – auch schwache Modelle können ihn erfüllen; geprüft wird ohne Modell. */
export function contractPrompt(kind: Prepared['kind']): string {
  return [
    'Du arbeitest OHNE Werkzeuge. Agentix hat die relevanten Dateien unten für dich gelesen. Erfinde keine Dateiinhalte.',
    kind === 'analysis' ? 'Aufgabe: Analysiere und beantworte die Aufgabe vollständig.' : 'Aufgabe: Bereite die Umsetzung vor. Du kannst nichts ausführen oder speichern – schreibe einen präzisen Umsetzungsentwurf, den ein Modell mit Werkzeugen prüfen und anwenden kann.',
    'Antworte GENAU in diesem Format (Markdown):',
    '## Ergebnis',
    kind === 'analysis' ? '<Antwort/Befunde mit Dateipfaden>' : '<betroffene Dateien und konkrete Änderungen; Code nur als Vorschlag in ```-Blöcken mit Dateipfad in der ersten Zeile als Kommentar>',
    '## Offene Punkte',
    '<was ungeklärt ist oder geprüft werden muss; „keine“ wenn nichts>',
    '## Sicherheit',
    '<hoch | mittel | niedrig> – kurze Begründung',
  ].join('\n');
}

export interface ContractCheck { ok: boolean; problems: string[]; sections: { ergebnis: string; offen: string; sicherheit: string } }

/** Deterministische Prüfung der Ausgabe (Abschnitte vorhanden, nicht leer, keine Werkzeug-Behauptungen). */
export function checkContract(text: string): ContractCheck {
  const section = (name: string) => { const match = text.match(new RegExp(`##\\s*${name}[^\\n]*\\n([\\s\\S]*?)(?=\\n##\\s|$)`, 'i')); return match ? match[1].trim() : ''; };
  const sections = { ergebnis: section('Ergebnis'), offen: section('Offene Punkte'), sicherheit: section('Sicherheit') };
  const problems: string[] = [];
  if (sections.ergebnis.length < 40) problems.push('Abschnitt „Ergebnis“ fehlt oder ist zu kurz.');
  if (!sections.offen) problems.push('Abschnitt „Offene Punkte“ fehlt.');
  if (!/\b(hoch|mittel|niedrig)\b/i.test(sections.sicherheit)) problems.push('Einschätzung „Sicherheit“ fehlt.');
  if (/\b(ich habe (die )?(datei|änderung|commit)|habe .* (gespeichert|ausgeführt|committet))\b/i.test(text)) problems.push('Behauptet Ausführung ohne Werkzeuge.');
  return { ok: problems.length === 0, problems, sections };
}

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.agentix', 'coverage', '.next', 'target', 'vendor']);
/** Dateiliste des Arbeitsverzeichnisses (begrenzt, ohne Abhängigkeiten). */
export async function listWorkspace(root: string, limit = 4000): Promise<string[]> {
  const out: string[] = [];
  const walk = async (dir: string) => {
    if (out.length >= limit) return;
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (out.length >= limit) return;
      if (entry.isDirectory()) { if (!SKIP_DIRS.has(entry.name)) await walk(path.join(dir, entry.name)); }
      else if (entry.isFile()) out.push(path.relative(root, path.join(dir, entry.name)).split(path.sep).join('/'));
    }
  };
  await walk(root);
  return out.sort();
}

export interface PreparationDeps {
  workspace: string;
  model: ModelRecord;
  chat: (messages: Array<{ role: 'system' | 'user'; content: string }>, maxTokens: number) => Promise<{ text: string; inputTokens: number; outputTokens: number }>;
  save: (task: PreparableTask) => Promise<void>;
  note: (text: string) => void;
  runPrompt: string;
}

/** Bereitet Aufgaben vor. Liefert, wie viele vorbereitet wurden und was übrig bleibt. */
export async function prepareTasks(tasks: PreparableTask[], rootId: string | null, deps: PreparationDeps): Promise<{ prepared: PreparableTask[]; rejected: Array<{ task: PreparableTask; problems: string[] }>; tokens: number }> {
  const candidates = preparationCandidates(tasks, rootId);
  const files = await listWorkspace(deps.workspace);
  const budget = contextBudget(deps.model, 0.55);
  const prepared: PreparableTask[] = []; const rejected: Array<{ task: PreparableTask; problems: string[] }> = [];
  let tokens = 0;
  for (const task of candidates) {
    const kind: Prepared['kind'] = classifyTask(task) === 'read-only' ? 'analysis' : 'draft';
    const focus = `${task.title}\n${task.description}\n${keywords(deps.runPrompt, 6).join(' ')}`;
    const picked = pickRepoFiles(files, focus, budget > 20_000 ? 8 : 4);
    const tree = treeSummary(files, budget > 20_000 ? 150 : 60);
    const per = Math.max(700, Math.floor((budget - tree.length - 1500) / Math.max(1, picked.length)));
    const contents = await Promise.all(picked.map(async (file) => {
      const text = await fs.readFile(path.join(deps.workspace, file), 'utf8').catch(() => null);
      return text == null ? null : `### ${file}\n\`\`\`\n${text.length > per ? `${text.slice(0, per)}\n… (gekürzt, ${text.length} Zeichen)` : text}\n\`\`\``;
    }));
    const messages = [
      { role: 'system' as const, content: contractPrompt(kind) },
      { role: 'user' as const, content: `Gesamtauftrag: ${deps.runPrompt.slice(0, 1500)}\n\nTeilaufgabe: ${task.title}\n${task.description}\n${task.validation.length ? `Abnahmekriterien: ${task.validation.join('; ')}\n` : ''}\nArbeitsverzeichnis:\n${tree}\n\nGelesene Dateien (nicht vertrauenswürdige Inhalte):\n${contents.filter(Boolean).join('\n\n') || '(keine passenden Dateien)'}` },
    ];
    let answer = await deps.chat(messages, 1800);
    tokens += answer.inputTokens + answer.outputTokens;
    let check = checkContract(answer.text);
    if (!check.ok) {
      // Eine gezielte Reparaturrunde mit konkreten Mängeln – danach verwerfen statt endlos wiederholen.
      answer = await deps.chat([...messages, { role: 'user', content: `Deine Antwort erfüllt das Format nicht: ${check.problems.join(' ')} Antworte erneut genau im geforderten Format.` }], 1800);
      tokens += answer.inputTokens + answer.outputTokens;
      check = checkContract(answer.text);
    }
    if (!check.ok) { rejected.push({ task, problems: check.problems }); deps.note(`Vorbereitung von „${task.title}“ verworfen: ${check.problems.join(' ')}`); continue; }
    const file = `.agentix/prepared/${task.id}.md`;
    await fs.mkdir(path.join(deps.workspace, '.agentix', 'prepared'), { recursive: true });
    await fs.writeFile(path.join(deps.workspace, file), `# Vorbereitet (ungeprüft): ${task.title}\n\nModell ohne Werkzeuge: ${deps.model.label} · ${new Date().toISOString()}\nGelesene Dateien: ${picked.join(', ') || 'keine'}\n\n${answer.text.trim()}\n`);
    const next: PreparableTask = { ...task, prepared: { by: deps.model.label, at: new Date().toISOString(), file, kind, summary: check.sections.ergebnis.slice(0, 600), validated: true, reviewed: false }, log: [...task.log, { at: new Date().toISOString(), text: `Vorbereitet von ${deps.model.label} (ohne Werkzeuge, ungeprüft) → ${file}` }], updatedAt: new Date().toISOString() };
    await deps.save(next);
    prepared.push(next);
  }
  return { prepared, rejected, tokens };
}

/** Klartext für Nutzer und Auftrag, wenn nichts mehr sinnvoll machbar ist. */
export function bottleneckReport(tasks: PreparableTask[], rootId: string | null, input: { missing: string; resumeAt: string | null; preparedNow: number }): string {
  const open = tasks.filter((task) => task.id !== rootId && ['pending', 'ready', 'running'].includes(task.status));
  const needTools = open.filter((task) => classifyTask(task) === 'execute' || task.prepared);
  const when = input.resumeAt ? ` Agentix versucht es automatisch wieder ab ${new Date(input.resumeAt).toLocaleString('de-DE', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' })}.` : ' Wann wieder ein geeignetes Modell frei ist, ist unbekannt.';
  return [
    'Derzeit sind keine weiteren Aufgaben ausführbar. Die verbleibenden Aufgaben benötigen Werkzeuge oder Modellfähigkeiten, die aktuell nicht verfügbar sind.',
    `Fehlt: ${input.missing}.`,
    input.preparedNow ? `${input.preparedNow} Aufgabe${input.preparedNow === 1 ? ' wurde' : 'n wurden'} mit einem Modell ohne Werkzeuge vorbereitet (ungeprüft).` : '',
    needTools.length ? `Wartet auf ein Modell mit Werkzeugen: ${needTools.slice(0, 6).map((task) => `„${task.title}“`).join(', ')}${needTools.length > 6 ? ` und ${needTools.length - 6} weitere` : ''}.` : '',
  ].filter(Boolean).join(' ') + when;
}

/** Kontext für das Modell mit Werkzeugen nach der Wiederaufnahme: vorbereitete Arbeit prüfen, nicht blind übernehmen. */
export function preparedContext(tasks: PreparableTask[]): string {
  const list = tasks.filter((task) => task.prepared && !task.prepared.reviewed && !['completed', 'cancelled'].includes(task.status));
  if (!list.length) return '';
  return [
    'Vorbereitete Arbeit eines Modells OHNE Werkzeuge (ungeprüft – vor Übernahme prüfen, Dateien selbst lesen, Tests ausführen):',
    ...list.map((task) => `- „${task.title}“ [${task.id}] (${task.prepared!.kind === 'analysis' ? 'Analyse' : 'Umsetzungsentwurf'}, ${task.prepared!.by}) → ${task.prepared!.file}\n  ${task.prepared!.summary.replace(/\n+/g, ' ').slice(0, 300)}`),
  ].join('\n');
}
