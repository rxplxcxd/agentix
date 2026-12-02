/**
 * Zentrale Fähigkeiten-Registry. UI (@-Erwähnungen, „+“-Blatt), Modellwahl und Ausführung lesen dieselben Einträge –
 * es gibt keine zweite, abweichende Einstufung von Plugins.
 *
 * Stufen:
 *  - chat:     läuft direkt im normalen Chat mit dem gewählten Modell (auch ohne Tool Calling). Agentix sammelt die
 *              nötigen Daten deterministisch (Suche, Repository lesen, Rechnen …) und gibt sie dem Modell als Kontext.
 *  - assisted: einfache Fälle im Chat; verlangt die Anfrage autonome Ausführung (Dateien schreiben, Tests, Commits,
 *              Berichte als Datei), schlägt Agentix den Agentenmodus vor bzw. aktiviert ihn.
 *  - agent:    braucht autonome Werkzeugausführung im Cloud-Worker (Checkpoints, Wiederaufnahme) – aktiviert den
 *              Agentenmodus automatisch.
 */
import type { ModeId, ModelCapability, ModelRecord } from './types';

export type CapabilityTier = 'chat' | 'assisted' | 'agent';
/** Deterministische Datensammlung vor dem Modellaufruf (im Browser, notfalls über den Worker). */
export type ChatPipeline = 'web' | 'research' | 'repo' | 'models' | 'calc' | 'viz' | 'files' | 'prompt';

export interface CapabilityDefinition {
  id: string;
  /** Name für @-Erwähnungen (ohne Leerzeichen). */
  mention: string;
  aliases: string[];
  label: string;
  description: string;
  icon: string;
  tier: CapabilityTier;
  /** Arbeitsmodi für den Agentenlauf. */
  modes: ModeId[];
  /** Ausführung im normalen Chat (null = nur Agent). */
  chat: { pipeline: ChatPipeline; prompt: string } | null;
  requires: {
    /** Für die Ausführung im Chat nötig (leer = jedes Chatmodell). */
    chatModel: ModelCapability[];
    /** Für die Ausführung als Agent nötig. */
    agentModel: ModelCapability[];
    tools: string[];
    /** Benötigte Zugänge (Tresor-Schlüssel oder Einrichtung). */
    access: Array<'github' | 'worker' | 'cloud'>;
  };
  /** Ob schwache Modelle (ohne Tool Calling, kleiner Kontext) die Chat-Variante tragen können. */
  limitedModels: boolean;
  risk: 'read' | 'write' | 'execute';
  /** Wird durch diese Fähigkeit vollständig abgedeckt (Auswahl ersetzt die andere). */
  supersedes: string[];
  /** Anfrage überschreitet die Chat-Variante → Agent nötig (nur assisted). Liefert den Grund. */
  escalate?: (prompt: string) => string | null;
}

const WRITE_INTENT = /\b(änder|aender|bearbeit|behebe|beheb|fix|implementier|refaktor|refactor|commit|push|pull request|\bpr\b|merge|erstelle (eine |die )?datei|schreib(e)? (in|die) datei|lösche|loesche|führe .*tests? aus|run tests?|baue|build|deploy|installier)/i;
const FILE_OUTPUT = /\b(als (datei|pdf|markdown|docx|bericht)|speicher(e|n)?|exportier|herunterladen|download|zip)\b/i;
const LARGE_SCOPE = /\b(alle dateien|gesamte[ns]? (repo|repository|codebasis|code)|komplett(e|en)? (codebasis|repository)|jede datei)\b/i;

export const CAPABILITIES: CapabilityDefinition[] = [
  // ── Direkt im Chat ────────────────────────────────────────────────────────────────────────────────────────────
  { id: 'web', mention: 'Websuche', aliases: ['web', 'suche', 'search', 'internet', 'webresearch'], label: 'Websuche', icon: 'search', tier: 'chat', modes: ['web-research'],
    description: 'Sucht passende Quellen und antwortet mit Belegen – mit deinem gewählten Modell.',
    chat: { pipeline: 'web', prompt: 'Beantworte die Frage ausschließlich mit den nummerierten Quellen unten. Belege Aussagen mit [n]. Steht etwas nicht in den Quellen, sag das offen.' },
    requires: { chatModel: [], agentModel: ['tools'], tools: ['web_search', 'fetch_url'], access: [] }, limitedModels: true, risk: 'read', supersedes: [] },
  { id: 'models', mention: 'Modelle', aliases: ['modellvergleich', 'models', 'modell', 'llm'], label: 'Modelle vergleichen', icon: 'chart', tier: 'chat', modes: [],
    description: 'Vergleicht deine verfügbaren Modelle mit echten Daten (Fähigkeiten, Kontext, Limits, Status).',
    chat: { pipeline: 'models', prompt: 'Nutze für Aussagen über Modelle nur die Tabelle unten (Stand dieses Geräts). Werte „unbekannt“ bleiben unbekannt.' },
    requires: { chatModel: [], agentModel: [], tools: [], access: [] }, limitedModels: true, risk: 'read', supersedes: [] },
  { id: 'calc', mention: 'Rechnen', aliases: ['rechner', 'berechne', 'calc', 'mathe', 'math'], label: 'Rechnen', icon: 'sort', tier: 'chat', modes: [],
    description: 'Rechnet Ausdrücke exakt (ohne KI) und lässt das Modell nur erklären.',
    chat: { pipeline: 'calc', prompt: 'Verwende für Zahlen ausschließlich die exakt berechneten Ergebnisse unten. Rechne nicht selbst nach, erkläre nur.' },
    requires: { chatModel: [], agentModel: [], tools: [], access: [] }, limitedModels: true, risk: 'read', supersedes: [] },
  { id: 'viz', mention: 'Visualisieren', aliases: ['diagramm', 'chart', 'tabelle', 'grafik', 'viz'], label: 'Visualisieren', icon: 'chart', tier: 'chat', modes: [],
    description: 'Antwort mit interaktiven Diagrammen, Tabellen oder Rechnern direkt im Chat.',
    chat: { pipeline: 'viz', prompt: '' },
    requires: { chatModel: [], agentModel: [], tools: [], access: [] }, limitedModels: true, risk: 'read', supersedes: [] },
  { id: 'files', mention: 'Datei', aliases: ['dateien', 'anhang', 'dokument', 'file', 'datei-analyse'], label: 'Datei analysieren', icon: 'file', tier: 'chat', modes: ['document-analysis'],
    description: 'Hängt Textdateien (Markdown, CSV, JSON, Code …) an und wertet sie direkt im Chat aus.',
    chat: { pipeline: 'files', prompt: 'Werte die angehängten Dateien aus. Nenne Fundstellen mit Dateiname und Zeile/Abschnitt und trenne Inhalt von Interpretation.' },
    requires: { chatModel: [], agentModel: [], tools: ['read_file'], access: [] }, limitedModels: true, risk: 'read', supersedes: [] },
  { id: 'think', mention: 'Gründlich', aliases: ['gruendlich', 'thinkharder', 'think', 'nachdenken'], label: 'Gründlicher denken', icon: 'info', tier: 'chat', modes: ['think-harder'],
    description: 'Zerlegt das Problem, prüft Annahmen und kontrolliert das Ergebnis vor der Antwort.',
    chat: { pipeline: 'prompt', prompt: 'Arbeite gründlich: 1) Ziel und Annahmen nennen, 2) Problem zerlegen, 3) lösen, 4) Ergebnis gegen die Anforderungen prüfen. Zeige die Prüfung kurz.' },
    requires: { chatModel: [], agentModel: [], tools: [], access: [] }, limitedModels: true, risk: 'read', supersedes: [] },
  { id: 'plan', mention: 'Planung', aliases: ['plan', 'planen', 'planning', 'roadmap'], label: 'Planen', icon: 'clock', tier: 'chat', modes: ['planning'],
    description: 'Erstellt einen Aufgabenplan mit Abhängigkeiten und prüfbaren Kriterien.',
    chat: { pipeline: 'prompt', prompt: 'Erstelle einen Plan als nummerierte Aufgabenliste. Je Aufgabe: Ergebnis, Abhängigkeiten (Nummern), benötigte Werkzeuge/Fähigkeiten, prüfbares Abnahmekriterium. Kennzeichne Aufgaben, die Werkzeuge brauchen.' },
    requires: { chatModel: [], agentModel: ['tools'], tools: [], access: [] }, limitedModels: true, risk: 'read', supersedes: [] },
  { id: 'translate', mention: 'Übersetzen', aliases: ['uebersetzen', 'translate', 'übersetzung'], label: 'Übersetzen', icon: 'chat', tier: 'chat', modes: [],
    description: 'Übersetzt sinngetreu und behält Formatierung, Code und Namen bei.',
    chat: { pipeline: 'prompt', prompt: 'Übersetze sinngetreu. Behalte Markdown, Code, Zahlen und Eigennamen unverändert. Ist die Zielsprache unklar: Deutsch ↔ Englisch.' },
    requires: { chatModel: [], agentModel: [], tools: [], access: [] }, limitedModels: true, risk: 'read', supersedes: [] },
  { id: 'summarize', mention: 'Zusammenfassen', aliases: ['zusammenfassung', 'summary', 'tldr'], label: 'Zusammenfassen', icon: 'file', tier: 'chat', modes: [],
    description: 'Fasst Texte und Dateien knapp mit Kernaussagen und offenen Punkten zusammen.',
    chat: { pipeline: 'prompt', prompt: 'Fasse knapp zusammen: Kernaussagen (max. 5 Punkte), wichtige Zahlen, offene Fragen. Nichts hinzufügen, was nicht im Text steht.' },
    requires: { chatModel: [], agentModel: [], tools: [], access: [] }, limitedModels: true, risk: 'read', supersedes: [] },

  // ── Im Chat, bei Bedarf Agent ─────────────────────────────────────────────────────────────────────────────────
  { id: 'research', mention: 'DeepResearch', aliases: ['deep-research', 'recherche', 'tiefenrecherche', 'research'], label: 'Deep Research', icon: 'search', tier: 'assisted', modes: ['deep-research'],
    description: 'Mehrere Suchanfragen, mehr Quellen, Widersprüche benannt. Berichte als Datei übernimmt der Agent.',
    chat: { pipeline: 'research', prompt: 'Erstelle einen strukturierten Rechercheüberblick nur aus den nummerierten Quellen: Kernaussagen mit [n], Widersprüche zwischen Quellen, Aktualität, offene Fragen. Erfinde keine Quellen.' },
    requires: { chatModel: [], agentModel: ['tools'], tools: ['web_search', 'fetch_url', 'write_file'], access: [] }, limitedModels: true, risk: 'read', supersedes: ['web'],
    escalate: (prompt) => (FILE_OUTPUT.test(prompt) ? 'Der Bericht soll als Datei entstehen – das erledigt der Agent im Cloud-Worker.' : null) },
  { id: 'repo', mention: 'Repository', aliases: ['repo', 'code-lesen', 'codebase', 'github-lesen'], label: 'Repository lesen', icon: 'git', tier: 'assisted', modes: ['architecture-review'],
    description: 'Liest Struktur und passende Dateien des gewählten Repositories (nur lesend) und beantwortet Fragen dazu.',
    chat: { pipeline: 'repo', prompt: 'Beantworte die Frage anhand der Repository-Auszüge unten. Nenne Dateipfade. Wenn relevante Dateien fehlen, sag welche du bräuchtest.' },
    requires: { chatModel: [], agentModel: ['tools'], tools: ['list_files', 'read_file'], access: ['github'] }, limitedModels: true, risk: 'read', supersedes: [],
    escalate: (prompt) => (WRITE_INTENT.test(prompt) ? 'Die Anfrage verändert Code oder führt etwas aus – das kann nur der Agent.' : LARGE_SCOPE.test(prompt) ? 'Die Anfrage umfasst das ganze Repository – der Agent liest es vollständig.' : null) },
  { id: 'architecture', mention: 'Architektur', aliases: ['architecture', 'review', 'architekturreview'], label: 'Architektur prüfen', icon: 'cube', tier: 'assisted', modes: ['architecture-review'],
    description: 'Bewertet Struktur, Abhängigkeiten und Risiken des Repositories; tiefe Prüfungen übernimmt der Agent.',
    chat: { pipeline: 'repo', prompt: 'Bewerte die Architektur anhand der Auszüge: Schichten, Abhängigkeiten, Risiken (mit Dateipfad), priorisierte Verbesserungen. Kennzeichne, was du nicht prüfen konntest.' },
    requires: { chatModel: [], agentModel: ['tools'], tools: ['list_files', 'read_file'], access: ['github'] }, limitedModels: true, risk: 'read', supersedes: ['repo'],
    escalate: (prompt) => (WRITE_INTENT.test(prompt) ? 'Änderungen am Code übernimmt der Agent.' : LARGE_SCOPE.test(prompt) ? 'Eine vollständige Prüfung aller Dateien übernimmt der Agent.' : null) },

  // ── Nur Agent ─────────────────────────────────────────────────────────────────────────────────────────────────
  { id: 'coding', mention: 'Coding', aliases: ['code', 'programmieren', 'entwickeln'], label: 'Coding', icon: 'code', tier: 'agent', modes: ['coding'],
    description: 'Code lesen und ändern, Tests ausführen, Fehler beheben, committen.', chat: null,
    requires: { chatModel: [], agentModel: ['tools'], tools: ['read_file', 'edit_file', 'run_command', 'git_commit'], access: ['worker'] }, limitedModels: false, risk: 'execute', supersedes: ['repo'] },
  { id: 'debugging', mention: 'Debugging', aliases: ['debug', 'fehlersuche', 'bug'], label: 'Debugging', icon: 'bug', tier: 'agent', modes: ['debugging'],
    description: 'Fehler reproduzieren, Ursache finden, beheben und mit Tests absichern.', chat: null,
    requires: { chatModel: [], agentModel: ['tools'], tools: ['read_file', 'run_command'], access: ['worker'] }, limitedModels: false, risk: 'execute', supersedes: [] },
  { id: 'autonomous', mention: 'Autonom', aliases: ['autonomous', 'selbststaendig', 'selbstständig'], label: 'Autonom arbeiten', icon: 'agent', tier: 'agent', modes: ['autonomous'],
    description: 'Plant, verteilt Teilaufgaben, sichert Checkpoints und arbeitet nach Unterbrechungen weiter.', chat: null,
    requires: { chatModel: [], agentModel: ['tools'], tools: ['plan_tasks', 'spawn_subagent'], access: ['worker'] }, limitedModels: false, risk: 'execute', supersedes: ['plan'] },
  { id: 'blender', mention: 'Blender', aliases: ['3d', 'rendern', 'render'], label: 'Blender', icon: 'cube', tier: 'agent', modes: ['autonomous'],
    description: '3D-Szenen per Python erstellen und rendern (CPU im Worker).', chat: null,
    requires: { chatModel: [], agentModel: ['tools'], tools: ['blender_run', 'blender_render'], access: ['worker'] }, limitedModels: false, risk: 'execute', supersedes: [] },
  { id: 'unreal', mention: 'Unreal', aliases: ['ue5', 'unrealengine'], label: 'Unreal (Projektdateien)', icon: 'cube', tier: 'agent', modes: ['coding'],
    description: 'Unreal-Projekte und C++-Klassen anlegen und konfigurieren; Kompilieren nur mit Engine im Worker.', chat: null,
    requires: { chatModel: [], agentModel: ['tools'], tools: ['unreal_project', 'unreal_scaffold_class'], access: ['worker'] }, limitedModels: false, risk: 'execute', supersedes: [] },
  { id: 'browser', mention: 'Browser', aliases: ['playwright', 'webseite-bedienen', 'screenshot'], label: 'Browser steuern', icon: 'monitor', tier: 'agent', modes: [],
    description: 'Webseiten im Worker öffnen, bedienen und Screenshots erstellen.', chat: null,
    requires: { chatModel: [], agentModel: ['tools'], tools: ['browser_open', 'browser_act'], access: ['worker'] }, limitedModels: false, risk: 'execute', supersedes: [] },
  { id: 'media', mention: 'Medien', aliases: ['ffmpeg', 'video', 'audio', 'bild', 'bilder'], label: 'Bilder & Videos', icon: 'file', tier: 'agent', modes: [],
    description: 'Bilder bearbeiten, Videos und Audio mit FFmpeg umwandeln.', chat: null,
    requires: { chatModel: [], agentModel: ['tools'], tools: ['image_process', 'ffmpeg', 'dependencies'], access: ['worker'] }, limitedModels: false, risk: 'execute', supersedes: [] },
  { id: 'pdf', mention: 'PDF', aliases: ['pdfs', 'formular', 'dokument-pdf'], label: 'PDF bearbeiten', icon: 'file', tier: 'agent', modes: ['document-analysis'],
    description: 'PDFs lesen, zusammenführen, teilen, drehen, Formulare ausfüllen, Seiten als Bild, Texterkennung.', chat: null,
    requires: { chatModel: [], agentModel: ['tools'], tools: ['pdf_tool'], access: ['worker'] }, limitedModels: false, risk: 'write', supersedes: [] },
  { id: 'database', mention: 'Datenbank', aliases: ['database', 'sql', 'sqlite', 'postgres', 'mysql', 'db'], label: 'Datenbank', icon: 'layers', tier: 'agent', modes: [],
    description: 'Schema ansehen, lesend abfragen, exportieren; Änderungen nur mit deiner Freigabe.', chat: null,
    requires: { chatModel: [], agentModel: ['tools'], tools: ['db_inspect', 'db_query', 'db_execute'], access: ['worker'] }, limitedModels: false, risk: 'write', supersedes: [] },
  { id: 'dotnet', mention: 'DotNet', aliases: ['.net', 'csharp', 'c#', 'dotnet'], label: 'C#/.NET', icon: 'code', tier: 'agent', modes: ['coding'],
    description: '.NET-Projekte bauen, testen und veröffentlichen mit ausgewerteten Fehlern.', chat: null,
    requires: { chatModel: [], agentModel: ['tools'], tools: ['dotnet_run', 'read_file', 'edit_file'], access: ['worker'] }, limitedModels: false, risk: 'execute', supersedes: [] },
  { id: 'godot', mention: 'Godot', aliases: ['gdscript', 'godot4'], label: 'Godot', icon: 'cube', tier: 'agent', modes: ['coding'],
    description: 'Godot-Projekte prüfen, ohne Bildschirm ausführen, testen und exportieren.', chat: null,
    requires: { chatModel: [], agentModel: ['tools'], tools: ['godot_project', 'read_file', 'edit_file'], access: ['worker'] }, limitedModels: false, risk: 'execute', supersedes: [] },
  { id: 'unity', mention: 'Unity', aliases: ['unity3d'], label: 'Unity', icon: 'cube', tier: 'agent', modes: ['coding'],
    description: 'Unity-Projekte analysieren und prüfen; Build und Tests mit Editor und Lizenz im Worker.', chat: null,
    requires: { chatModel: [], agentModel: ['tools'], tools: ['unity_project', 'read_file', 'edit_file'], access: ['worker'] }, limitedModels: false, risk: 'execute', supersedes: [] },
];

let dynamic: CapabilityDefinition[] = [];
/** Integrationen registrieren, damit Planung und Anzeige sie kennen. */
export function registerDynamicCapabilities(list: CapabilityDefinition[]) { dynamic = list; }
export const capabilityById = (id: string) => CAPABILITIES.find((item) => item.id === id) ?? dynamic.find((item) => item.id === id) ?? null;

const fold = (value: string) => value.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, '');

/** Suche für das @-Menü: Treffer am Anfang vor Treffern im Text. */
export function searchCapabilities(query: string, list: CapabilityDefinition[] = CAPABILITIES) {
  const q = fold(query);
  if (!q) return list;
  const scored = list.map((item) => {
    const names = [item.mention, item.label, ...item.aliases].map(fold);
    const score = names.some((name) => name === q) ? 0 : names.some((name) => name.startsWith(q)) ? 1 : names.some((name) => name.includes(q)) ? 2 : fold(item.description).includes(q) ? 3 : 9;
    return { item, score };
  }).filter((entry) => entry.score < 9);
  return scored.sort((a, b) => a.score - b.score).map((entry) => entry.item);
}

/** Offenes „@wort“ direkt vor dem Cursor (für das Dropdown). */
export function mentionAt(text: string, caret: number): { start: number; query: string } | null {
  const before = text.slice(0, caret);
  const match = before.match(/(^|\s)@([\p{L}\p{N}_-]{0,30})$/u);
  return match ? { start: caret - match[2].length - 1, query: match[2] } : null;
}

/** Erwähnungen im fertigen Text (z. B. eingefügt oder getippt ohne Auswahl) erkennen und entfernen. */
export function extractMentions(text: string, list: CapabilityDefinition[] = CAPABILITIES): { ids: string[]; text: string } {
  const ids: string[] = [];
  const cleaned = text.replace(/(^|\s)@([\p{L}\p{N}_-]{2,30})/gu, (all, lead: string, word: string) => {
    const hit = list.find((item) => [item.mention, ...item.aliases].some((name) => fold(name) === fold(word)));
    if (!hit) return all;
    if (!ids.includes(hit.id)) ids.push(hit.id);
    return lead;
  });
  return { ids, text: cleaned.replace(/[ \t]{2,}/g, ' ').trim() };
}

export interface CapabilityContext {
  cloud: boolean;
  worker: boolean;
  github: boolean;
}

/** Was fehlt, damit die Fähigkeit überhaupt nutzbar ist (Anzeige im Menü). */
export function capabilityMissing(item: CapabilityDefinition, env: CapabilityContext): string | null {
  if (item.tier === 'agent' && !env.cloud) return 'Braucht die Cloud-Anmeldung.';
  if (item.tier === 'agent' && !env.worker) return 'Braucht einen eingerichteten Cloud-Worker.';
  if (item.requires.access.includes('github') && !env.github) return 'Braucht GitHub-Zugang (Einrichtung).';
  return null;
}

/** Hinzufügen mit Ersetzungsregeln. Liefert die neue Auswahl und ggf. eine Erklärung. */
export function addCapability(selected: string[], id: string): { selected: string[]; note: string | null } {
  const item = capabilityById(id);
  if (!item || selected.includes(id)) return { selected, note: null };
  const covering = selected.map(capabilityById).find((other) => other?.supersedes.includes(id));
  if (covering) return { selected, note: `${covering.label} enthält ${item.label} bereits.` };
  const replaced = selected.filter((other) => item.supersedes.includes(other));
  const next = [...selected.filter((other) => !replaced.includes(other)), id];
  return { selected: next, note: replaced.length ? `${item.label} ersetzt ${replaced.map((other) => capabilityById(other)?.label).join(', ')}.` : null };
}

export interface ExecutionPlan {
  /** Agentenmodus nötig? */
  agent: boolean;
  /** Warum (für die Mitteilung an den Nutzer). */
  reason: string | null;
  modes: ModeId[];
  pipelines: ChatPipeline[];
  prompts: string[];
  /** Benötigte Modellfähigkeiten für die gewählte Ausführung. */
  modelNeeds: ModelCapability[];
}

/**
 * Entscheidet deterministisch, ob die Auswahl im Chat laufen kann oder einen Agenten braucht. `manualAgent` = der
 * Nutzer hat den Agentenmodus selbst eingeschaltet (bleibt dann an).
 */
export function planExecution(selected: string[], prompt: string, manualAgent: boolean): ExecutionPlan {
  const items = selected.map(capabilityById).filter(Boolean) as CapabilityDefinition[];
  const agentItem = items.find((item) => item.tier === 'agent');
  const escalation = items.map((item) => (item.tier === 'assisted' && item.escalate ? item.escalate(prompt) : null)).find(Boolean) ?? null;
  const agent = manualAgent || Boolean(agentItem) || Boolean(escalation);
  const modes = [...new Set(items.flatMap((item) => item.modes))];
  if (agent) {
    return {
      agent: true,
      reason: agentItem ? `${agentItem.label} braucht autonome Werkzeugausführung.` : escalation ?? null,
      modes, pipelines: [], prompts: [],
      modelNeeds: [...new Set(items.flatMap((item) => item.requires.agentModel).concat('tools'))],
    };
  }
  return {
    agent: false, reason: null, modes,
    pipelines: [...new Set(items.map((item) => item.chat!.pipeline))],
    prompts: items.map((item) => item.chat!.prompt).filter(Boolean),
    modelNeeds: [...new Set(items.flatMap((item) => item.requires.chatModel))],
  };
}

/**
 * Behält das gewählte Modell, wenn es die Anforderungen erfüllt. Sonst: Grund + ob ein Wechsel nötig ist.
 */
export function keepModel(model: Pick<ModelRecord, 'capabilities' | 'label'> | null, needs: ModelCapability[]): { keep: boolean; reason: string | null } {
  if (!model) return { keep: false, reason: null };
  const missing = needs.filter((need) => !model.capabilities.includes(need));
  if (!missing.length) return { keep: true, reason: null };
  return { keep: false, reason: `${model.label} kann ${missing.map((need) => (need === 'tools' ? 'keine Werkzeuge aufrufen' : `kein ${need}`)).join(', ')}` };
}

/** Bisherige Modi (Vorlagen, Befehlspalette) auf Fähigkeiten abbilden. */
export function capabilitiesFromModes(modes: ModeId[]): string[] {
  const map: Partial<Record<ModeId, string>> = { 'web-research': 'web', 'deep-research': 'research', coding: 'coding', debugging: 'debugging', planning: 'plan', 'document-analysis': 'files', 'architecture-review': 'architecture', autonomous: 'autonomous', 'think-harder': 'think' };
  return [...new Set(modes.map((mode) => map[mode]).filter(Boolean) as string[])];
}

/** Installierte Integrationen als @-Fähigkeiten (laufen über den Cloud-Worker). */
export function integrationCapabilities(installed: Array<{ id: string; enabled: boolean; manifest: { name: string; description?: string } }>): CapabilityDefinition[] {
  return installed.filter((item) => item.enabled).map((item) => ({
    id: `int:${item.id}`, mention: item.manifest.name.replace(/\s*\(.*\)\s*/g, '').replace(/[^\p{L}\p{N}]+/gu, ''), aliases: [item.id], label: item.manifest.name, icon: 'blocks', tier: 'agent' as const, modes: [],
    description: item.manifest.description?.slice(0, 120) || 'Installierte Integration (läuft im Cloud-Worker).', chat: null,
    requires: { chatModel: [], agentModel: ['tools' as ModelCapability], tools: [], access: ['worker' as const] }, limitedModels: false, risk: 'execute' as const, supersedes: [],
  }));
}

/** Alle Fähigkeiten inkl. Integrationen; Integrationen mit gleichem Namen wie eingebaute Fähigkeiten treten zurück. */
export function allCapabilities(extra: CapabilityDefinition[] = []): CapabilityDefinition[] {
  const taken = new Set(CAPABILITIES.map((item) => fold(item.mention)));
  return [...CAPABILITIES, ...extra.filter((item) => item.mention && !taken.has(fold(item.mention)))];
}
