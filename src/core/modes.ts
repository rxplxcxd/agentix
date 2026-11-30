import type { ModeId, ModelCapability, ModelRecord } from './types';

export interface ModeDefinition {
  id: ModeId;
  label: string;
  short: string;
  description: string;
  /** Tatsächliche Auswirkungen auf Routing, Planung und Validierung. */
  effects: {
    preferQuality: boolean;
    reasoningEffort: 'low' | 'medium' | 'high' | null;
    requiredCapabilities: ModelCapability[];
    requiredTools: string[];
    extraValidationPasses: number;
    forcePlanning: boolean;
    requireSources: boolean;
    autonomous: boolean;
    maxTurnsMultiplier: number;
    temperature: number | null;
  };
  prompt: string;
}

export const MODES: ModeDefinition[] = [
  {
    id: 'think-harder', label: 'Think Harder', short: 'Gründlicher', description: 'Stärkstes verfügbares Modell, größeres Reasoning-Budget (falls unterstützt) und ein zusätzlicher Prüfdurchgang.',
    effects: { preferQuality: true, reasoningEffort: 'high', requiredCapabilities: [], requiredTools: [], extraValidationPasses: 1, forcePlanning: true, requireSources: false, autonomous: false, maxTurnsMultiplier: 1.5, temperature: 0.2 },
    prompt: 'Arbeite besonders gründlich. Zerlege das Problem, prüfe Annahmen ausdrücklich und validiere dein Ergebnis vor der Abgabe gegen die Anforderungen.',
  },
  {
    id: 'deep-research', label: 'Deep Research', short: 'Recherche', description: 'Mehrere Quellen über Suchwerkzeuge sammeln, bewerten, Widersprüche benennen und Ergebnisse mit Quellen speichern.',
    effects: { preferQuality: true, reasoningEffort: 'medium', requiredCapabilities: ['tools'], requiredTools: ['web_search', 'fetch_url'], extraValidationPasses: 1, forcePlanning: true, requireSources: true, autonomous: true, maxTurnsMultiplier: 2, temperature: 0.2 },
    prompt: 'Recherchiere mit web_search und fetch_url in mehreren unabhängigen Quellen. Bewerte jede Quelle (Aktualität, Herkunft), nenne Widersprüche, belege jede Aussage mit einer URL und speichere den Bericht mit write_file als research-report.md.',
  },
  {
    id: 'coding', label: 'Coding', short: 'Code', description: 'Repository analysieren, Dateien bearbeiten, Tests ausführen, Fehler beheben, Änderungen committen.',
    effects: { preferQuality: true, reasoningEffort: 'medium', requiredCapabilities: ['tools'], requiredTools: ['read_file', 'edit_file', 'run_command', 'git_commit'], extraValidationPasses: 0, forcePlanning: true, requireSources: false, autonomous: false, maxTurnsMultiplier: 1.5, temperature: 0.2 },
    prompt: 'Analysiere zuerst die Projektstruktur (list_files, search_files, read_file). Ändere Code nur nach dem Lesen. Führe vorhandene Tests aus, behebe Fehler und committe zusammenhängende Änderungen mit aussagekräftiger Nachricht.',
  },
  {
    id: 'debugging', label: 'Debugging', short: 'Debug', description: 'Logs untersuchen, Ursache finden, reproduzierenden Test schreiben, beheben, Regressionstests ausführen.',
    effects: { preferQuality: true, reasoningEffort: 'high', requiredCapabilities: ['tools'], requiredTools: ['read_file', 'run_command'], extraValidationPasses: 1, forcePlanning: true, requireSources: false, autonomous: false, maxTurnsMultiplier: 1.5, temperature: 0.1 },
    prompt: 'Gehe hypothesengetrieben vor: Fehler reproduzieren, Ursache eingrenzen, einen reproduzierenden Test anlegen, den Fehler beheben und danach die gesamte Testsuite als Regressionstest ausführen.',
  },
  {
    id: 'planning', label: 'Planning', short: 'Plan', description: 'Erstellt zuerst einen detaillierten Aufgabenbaum mit Abhängigkeiten und Validierungskriterien.',
    effects: { preferQuality: true, reasoningEffort: 'medium', requiredCapabilities: ['tools'], requiredTools: ['plan_tasks'], extraValidationPasses: 0, forcePlanning: true, requireSources: false, autonomous: false, maxTurnsMultiplier: 1, temperature: 0.3 },
    prompt: 'Erstelle vor jeder Ausführung mit plan_tasks einen vollständigen Aufgabenbaum mit Abhängigkeiten, benötigten Werkzeugen und überprüfbaren Validierungskriterien.',
  },
  {
    id: 'document-analysis', label: 'Document Analysis', short: 'Dokumente', description: 'Dokumente strukturiert lesen, zusammenfassen und mit Fundstellen auswerten.',
    effects: { preferQuality: false, reasoningEffort: null, requiredCapabilities: ['long-context'], requiredTools: ['read_file'], extraValidationPasses: 0, forcePlanning: false, requireSources: true, autonomous: false, maxTurnsMultiplier: 1, temperature: 0.2 },
    prompt: 'Lies die Dokumente vollständig, zitiere Fundstellen mit Datei und Abschnitt und trenne Inhalt von Interpretation.',
  },
  {
    id: 'web-research', label: 'Web Research', short: 'Web', description: 'Schnelle Websuche mit Quellenangaben.',
    effects: { preferQuality: false, reasoningEffort: null, requiredCapabilities: ['tools'], requiredTools: ['web_search', 'fetch_url'], extraValidationPasses: 0, forcePlanning: false, requireSources: true, autonomous: false, maxTurnsMultiplier: 1, temperature: 0.3 },
    prompt: 'Nutze web_search und fetch_url. Gib zu jeder Aussage die Quelle (URL) an.',
  },
  {
    id: 'architecture-review', label: 'Architecture Review', short: 'Architektur', description: 'Bestehende Architektur prüfen, Risiken und Verbesserungen begründet dokumentieren.',
    effects: { preferQuality: true, reasoningEffort: 'high', requiredCapabilities: ['tools'], requiredTools: ['list_files', 'read_file'], extraValidationPasses: 1, forcePlanning: true, requireSources: false, autonomous: false, maxTurnsMultiplier: 1.5, temperature: 0.2 },
    prompt: 'Untersuche Struktur, Abhängigkeiten und Datenflüsse. Dokumentiere Befunde mit Datei-Referenzen, bewerte Risiken und schlage priorisierte Verbesserungen vor.',
  },
  {
    id: 'autonomous', label: 'Autonomous', short: 'Autonom', description: 'Plant, erstellt Subtasks und Subagents, nutzt Werkzeuge selbstständig, sichert Checkpoints und setzt nach Unterbrechungen fort.',
    effects: { preferQuality: true, reasoningEffort: 'medium', requiredCapabilities: ['tools'], requiredTools: ['plan_tasks', 'spawn_subagent'], extraValidationPasses: 1, forcePlanning: true, requireSources: false, autonomous: true, maxTurnsMultiplier: 3, temperature: 0.3 },
    prompt: 'Arbeite selbstständig: plane mit plan_tasks, arbeite die bereiten Aufgaben in Prioritätsreihenfolge ab, setze für unabhängige Teilaufgaben spawn_subagent ein, dokumentiere Fortschritt und schließe jede Aufgabe mit complete_task inklusive Validierung ab.',
  },
];

export function modeById(id: ModeId) { return MODES.find((mode) => mode.id === id) ?? null; }

export interface ModeEffects {
  preferQuality: boolean; reasoningEffort: 'low' | 'medium' | 'high' | null; requiredCapabilities: ModelCapability[]; requiredTools: string[];
  extraValidationPasses: number; forcePlanning: boolean; requireSources: boolean; autonomous: boolean; maxTurnsMultiplier: number; temperature: number | null; prompts: string[];
}

export function combineModes(ids: ModeId[]): ModeEffects {
  const effects: ModeEffects = { preferQuality: false, reasoningEffort: null, requiredCapabilities: [], requiredTools: [], extraValidationPasses: 0, forcePlanning: false, requireSources: false, autonomous: false, maxTurnsMultiplier: 1, temperature: null, prompts: [] };
  const rank = { low: 1, medium: 2, high: 3 } as const;
  for (const id of ids) {
    const mode = modeById(id);
    if (!mode) continue;
    const e = mode.effects;
    effects.preferQuality ||= e.preferQuality;
    if (e.reasoningEffort && (!effects.reasoningEffort || rank[e.reasoningEffort] > rank[effects.reasoningEffort])) effects.reasoningEffort = e.reasoningEffort;
    effects.requiredCapabilities = [...new Set([...effects.requiredCapabilities, ...e.requiredCapabilities])];
    effects.requiredTools = [...new Set([...effects.requiredTools, ...e.requiredTools])];
    effects.extraValidationPasses = Math.max(effects.extraValidationPasses, e.extraValidationPasses);
    effects.forcePlanning ||= e.forcePlanning;
    effects.requireSources ||= e.requireSources;
    effects.autonomous ||= e.autonomous;
    effects.maxTurnsMultiplier = Math.max(effects.maxTurnsMultiplier, e.maxTurnsMultiplier);
    effects.temperature = e.temperature == null ? effects.temperature : effects.temperature == null ? e.temperature : Math.min(effects.temperature, e.temperature);
    effects.prompts.push(`[${mode.label}] ${mode.prompt}`);
  }
  return effects;
}

export interface ModeSupportIssue { mode: ModeId; message: string; severity: 'blocking' | 'degraded' }

/** Transparente Prüfung, ob Modell und Umgebung die Modi tatsächlich unterstützen. */
export function checkModeSupport(ids: ModeId[], model: Pick<ModelRecord, 'capabilities' | 'label' | 'contextWindow'> | null, availableTools: string[], options: { reasoningSupported: boolean }): ModeSupportIssue[] {
  const issues: ModeSupportIssue[] = [];
  for (const id of ids) {
    const mode = modeById(id);
    if (!mode) continue;
    if (!model) { issues.push({ mode: id, message: 'Kein geeignetes Modell verfügbar.', severity: 'blocking' }); continue; }
    for (const capability of mode.effects.requiredCapabilities) {
      if (capability === 'long-context') {
        if ((model.contextWindow ?? 0) < 32_000) issues.push({ mode: id, message: `${model.label} hat ${model.contextWindow ? `nur ${model.contextWindow} Tokens` : 'ein unbekanntes'} Kontextfenster; lange Dokumente werden abschnittsweise gelesen.`, severity: 'degraded' });
      } else if (!model.capabilities.includes(capability)) {
        issues.push({ mode: id, message: `${model.label} unterstützt „${capability === 'tools' ? 'Tool Calling' : capability}“ nicht.`, severity: 'blocking' });
      }
    }
    for (const tool of mode.effects.requiredTools) {
      if (!availableTools.includes(tool)) issues.push({ mode: id, message: `Werkzeug ${tool} ist in dieser Ausführungsumgebung nicht verfügbar.`, severity: tool === 'web_search' ? 'degraded' : 'blocking' });
    }
    if (mode.effects.reasoningEffort && !options.reasoningSupported) issues.push({ mode: id, message: `${model.label} bietet kein einstellbares Reasoning-Budget; stattdessen werden zusätzliche Prüfschritte ausgeführt.`, severity: 'degraded' });
  }
  return issues;
}
