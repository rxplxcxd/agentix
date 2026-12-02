/**
 * Progressive Tool Disclosure.
 *
 * Stufe A – Registry: alle Werkzeuge (native, MCP, API) liegen in der Registry des IntegrationManagers. Das Modell sieht
 *   zunächst nur einen kompakten Katalog (Kategorien + Namen), keine Parameterschemata.
 * Stufe B – Discovery: discover_tools sucht in der Registry und lädt passende Werkzeuge in die aktive Werkzeugliste.
 *   Erst dann werden ihre vollständigen Schemata als native Tool-Definitionen an den Anbieter gesendet.
 * Stufe C – Ausführung: Orchestrator.executeTool → Schema-Validierung (validateArgs) → Berechtigung/Freigabe →
 *   Ausführung in der richtigen Umgebung. Nicht geladene, aber registrierte Werkzeuge werden nur mit gültigen
 *   Parametern ausgeführt; Berechtigungen und Freigaben gelten unverändert.
 *
 * Cache: Die aktive Liste speichert nur Namen. Schemata werden bei jedem Aufruf frisch aus der Registry aufgelöst –
 * geänderte oder entzogene Werkzeuge sind damit sofort wirksam (keine veralteten Schemata). Die Reihenfolge ist stabil
 * (Kern zuerst, dann in Ladereihenfolge), damit Anbieter mit Präfix-Caching (OpenAI-kompatibel, Gemini implizit) den
 * gleichbleibenden Anfang der Anfrage wiederverwenden können. Ein lokaler Cache spart allein keine API-Tokens – gespart
 * wird nur, was nicht mehr gesendet wird.
 */
import type { ToolSpec } from '../src/core/tools/spec';

/** Immer geladene Kernwerkzeuge (Reihenfolge = Reihenfolge im Request). */
export const CORE_TOOLS = ['plan_tasks', 'start_task', 'complete_task', 'fail_task', 'report_status', 'discover_tools', 'list_files', 'read_file', 'write_file', 'edit_file', 'search_files', 'run_command'];

const CATEGORY_LABEL: Record<string, string> = {
  planning: 'Planung', agents: 'Agenten', files: 'Dateien', archive: 'Archive', download: 'Download', code: 'Code', git: 'Git', github: 'GitHub',
  research: 'Web/Recherche', browser: 'Browser', blender: 'Blender', unreal: 'Unreal', media: 'Medien', results: 'Ergebnisse',
};

export interface ToolsetOptions {
  /** Aktuelles Schema eines Werkzeugs aus der Registry (null = unbekannt, entzogen oder nicht verfügbar). */
  resolve: (name: string) => ToolSpec | null;
  core: string[];
  /** Nach so vielen Runden ohne Nutzung wird ein nachgeladenes Werkzeug wieder entfernt. */
  idleTurns?: number;
}

export class ActiveToolset {
  private loaded = new Map<string, { at: number; used: number; pinned: boolean }>();
  turn = 0;
  constructor(private options: ToolsetOptions) {
    for (const name of options.core) this.loaded.set(name, { at: 0, used: 0, pinned: true });
  }

  has(name: string) { return this.loaded.has(name); }
  /** Aktuelles Schema aus der Registry, auch wenn (noch) nicht geladen – null = für diesen Agenten nicht erlaubt/verfügbar. */
  lookup(name: string) { return this.options.resolve(name); }
  names() { return [...this.loaded.keys()]; }

  /** Lädt Werkzeuge (z. B. nach discover_tools). Liefert die tatsächlich neu geladenen Namen. */
  add(names: string[], pinned = false): string[] {
    const added: string[] = [];
    for (const name of names) {
      if (this.loaded.has(name)) { const entry = this.loaded.get(name)!; entry.used = this.turn; entry.pinned ||= pinned; continue; }
      if (!this.options.resolve(name)) continue;
      this.loaded.set(name, { at: this.turn, used: this.turn, pinned });
      added.push(name);
    }
    return added;
  }

  touch(name: string) { const entry = this.loaded.get(name); if (entry) entry.used = this.turn; }
  tick() { this.turn += 1; this.evict(this.options.idleTurns ?? 15); }

  /** Entfernt lange ungenutzte, nicht angeheftete Werkzeuge aus dem aktiven Kontext (bleiben in der Registry auffindbar). */
  evict(idleTurns: number): string[] {
    const removed: string[] = [];
    for (const [name, entry] of this.loaded) if (!entry.pinned && this.turn - entry.used >= idleTurns) { this.loaded.delete(name); removed.push(name); }
    return removed;
  }

  /** Aktuelle Schemata in stabiler Reihenfolge; entzogene Werkzeuge fallen heraus (Invalidierung). */
  specs(): ToolSpec[] {
    const specs: ToolSpec[] = [];
    for (const name of this.loaded.keys()) { const spec = this.options.resolve(name); if (spec) specs.push(spec); else if (!this.options.core.includes(name)) this.loaded.delete(name); }
    return specs;
  }
}

/**
 * Kompakter Katalog für den System-Prompt: Kategorien mit Werkzeugnamen, die nicht schon geladen sind. Kein Schema,
 * keine Beschreibung – nur genug, damit der Agent weiß, wonach er suchen kann.
 */
export function toolCatalog(all: ToolSpec[], loaded: Set<string>, integrations: Array<{ name: string; tools: number }> = []): string {
  const groups = new Map<string, string[]>();
  for (const spec of all) {
    if (loaded.has(spec.name)) continue;
    const label = CATEGORY_LABEL[spec.category] ?? spec.category;
    groups.set(label, [...(groups.get(label) ?? []), spec.name]);
  }
  const lines = [...groups].map(([label, names]) => `${label}: ${names.join(', ')}`);
  if (integrations.length) lines.push(`Integrationen: ${integrations.map((item) => `${item.name} (${item.tools})`).join(', ')}`);
  if (!lines.length) return '';
  return `Weitere Werkzeuge – erst mit discover_tools laden (query = Bedarf in Worten oder names = exakte Namen):\n${lines.join('\n')}`;
}

/** Vorab passende Werkzeuge zum Auftrag (spart einen discover_tools-Schritt bei eindeutigen Fällen). */
export function preloadFor(text: string, available: Set<string>): string[] {
  const rules: Array<[RegExp, string[]]> = [
    [/recherch|research|quellen|suche im (web|internet)|aktuelle|news|nachrichten/i, ['web_search', 'fetch_url']],
    [/\b(url|https?:\/\/|webseite|website lesen|api[- ]?test)\b/i, ['fetch_url', 'http_request']],
    [/\bhtml|webseite|website|landing ?page|spiel|game|canvas|frontend|ui\b/i, ['preview_web']],
    [/blender|3d[- ]?modell|render/i, ['blender_run', 'blender_render']],
    [/unreal|ue5|\.uproject/i, ['unreal_project', 'unreal_scaffold_class', 'unreal_config', 'unreal_build']],
    [/\bzip|archiv|entpack|tar\b/i, ['archive_create', 'archive_extract', 'archive_list', 'archive_verify']],
    [/python|auswertung|daten(analyse)?|csv|diagramm|plot/i, ['run_python']],
    [/bild|image|foto|video|audio|ffmpeg|konvertier/i, ['image_process', 'ffmpeg']],
    [/pull request|\bpr\b|issue|github/i, ['github_search', 'github_create_pr', 'github_issue']],
    [/download|herunterladen/i, ['download_file']],
    [/\bpdf\b|formular/i, ['pdf_tool']],
    [/datenbank|database|\bsql\b|sqlite|postgres|mysql|tabelle.*abfrag/i, ['db_inspect', 'db_query', 'db_execute']],
    [/\.net\b|dotnet|c#|csharp|\.csproj|\.sln\b/i, ['dotnet_run']],
    [/godot|gdscript|project\.godot/i, ['godot_project']],
    [/\bunity\b/i, ['unity_project']],
    [/installier|abhängigkeit|dependency|ffmpeg fehlt/i, ['dependencies']],
  ];
  const names = new Set<string>();
  for (const [pattern, tools] of rules) if (pattern.test(text)) for (const tool of tools) if (available.has(tool)) names.add(tool);
  return [...names];
}

/**
 * Prüft Argumente gegen das JSON-Schema des Werkzeugs (Pflichtfelder, Grundtypen, Enums). Liefert eine Fehlermeldung
 * oder null. Unbekannte Zusatzfelder werden toleriert (Modelle senden gelegentlich harmlose Extras).
 */
export function validateArgs(schema: unknown, args: Record<string, unknown>): string | null {
  const root = schema as { properties?: Record<string, { type?: string | string[]; enum?: unknown[]; items?: unknown }>; required?: string[] } | null;
  if (!root || typeof root !== 'object') return null;
  const problems: string[] = [];
  for (const name of root.required ?? []) if (args[name] === undefined || args[name] === null || args[name] === '') problems.push(`„${name}“ fehlt`);
  for (const [name, value] of Object.entries(args)) {
    const prop = root.properties?.[name];
    if (!prop || value === undefined || value === null) continue;
    const types = Array.isArray(prop.type) ? prop.type : prop.type ? [prop.type] : [];
    const actual = Array.isArray(value) ? 'array' : typeof value === 'number' ? (Number.isInteger(value) ? 'integer' : 'number') : typeof value;
    const ok = !types.length || types.some((type) => type === actual || (type === 'number' && actual === 'integer') || (type === 'integer' && actual === 'number' && Number.isInteger(value)));
    if (!ok) problems.push(`„${name}“ muss ${types.join('/')} sein, nicht ${actual}`);
    else if (prop.enum && !prop.enum.includes(value)) problems.push(`„${name}“ muss einer von ${prop.enum.map(String).join(', ')} sein`);
  }
  return problems.length ? problems.join('; ') : null;
}
