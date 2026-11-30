import type { AgentEvent } from '../src/core/types';

const ROLE_NAME: Record<string, string> = { research: 'Research Agent', coding: 'Coding Agent', architecture: 'Architecture Agent', testing: 'Testing Agent', design: 'Design Agent', asset: 'Asset Agent', documentation: 'Documentation Agent', qa: 'QA Agent', main: 'Hauptagent' };

/**
 * Erzeugt verständliche Statusmeldungen ausschließlich aus tatsächlichen Ereignissen.
 * Gedrosselt, damit der Nutzer nicht mit Meldungen überflutet wird.
 */
export class Narrator {
  private lastAt = 0;
  private lastPhase = '';
  private phaseAt = new Map<string, number>();
  private seenRead = false;

  constructor(private emit: (title: string, agentId: string, taskId: string | null) => void, private agentRoles: () => Map<string, string>) {}

  observe(event: AgentEvent) {
    if (event.kind === 'status' || event.kind === 'message') { this.lastAt = Date.now(); return; }
    const phase = this.phaseFor(event);
    if (!phase) return;
    const now = Date.now();
    const important = phase.key.startsWith('error') || phase.key === 'subagent';
    if (!important && now - this.lastAt < 12_000) return;
    if (now - (this.phaseAt.get(phase.key) ?? 0) < 45_000 && phase.key === this.lastPhase) return;
    this.lastAt = now; this.lastPhase = phase.key; this.phaseAt.set(phase.key, now);
    this.emit(phase.text, event.agentId, event.taskId);
  }

  private prefix(agentId: string) {
    if (agentId === 'main') return 'Ich';
    const role = this.agentRoles().get(agentId);
    return `Der ${ROLE_NAME[role ?? ''] ?? 'Subagent'}`;
  }

  private phaseFor(event: AgentEvent): { key: string; text: string } | null {
    const who = this.prefix(event.agentId);
    const verb = (first: string, third: string) => (who === 'Ich' ? first : third);
    const args = (event.data?.args ?? {}) as Record<string, unknown>;
    if (event.kind === 'tool' && event.status === 'error') return { key: `error:${event.tool}`, text: `${who} ${verb('habe', 'hat')} einen Fehler bei ${event.tool} gefunden und ${verb('untersuche', 'untersucht')} gerade die Ursache.` };
    if (event.status !== 'started' && event.kind !== 'file') return null;
    switch (event.tool) {
      case 'list_files': case 'read_file': case 'search_files':
        if (this.seenRead && event.agentId === 'main') return null;
        this.seenRead = true;
        return { key: 'analyze', text: `${who} ${verb('analysiere', 'analysiert')} gerade die Projektstruktur.` };
      case 'write_file': case 'edit_file': return { key: 'edit', text: `${who} ${verb('bearbeite', 'bearbeitet')} gerade ${event.file?.path ?? String(args.path ?? 'Dateien')}.` };
      case 'run_command': {
        const line = `${args.command ?? ''} ${(args.args as string[] | undefined)?.join(' ') ?? ''}`;
        if (/test|pytest|jest|vitest|mocha|spec/.test(line)) return { key: 'test', text: `${who} ${verb('führe', 'führt')} gerade die Tests aus.` };
        if (/build|compile|tsc|make|cargo|gradle/.test(line)) return { key: 'build', text: `${who} ${verb('überprüfe', 'überprüft')} den Build.` };
        if (/install|pip|npm i|apt/.test(line)) return { key: 'install', text: `${who} ${verb('installiere', 'installiert')} die benötigten Abhängigkeiten.` };
        return { key: 'command', text: `${who} ${verb('führe', 'führt')} „${line.trim().slice(0, 60)}“ aus.` };
      }
      case 'run_python': return { key: 'python', text: `${who} ${verb('führe', 'führt')} ein Python-Skript aus.` };
      case 'download_file': return { key: 'download', text: `${who} ${verb('lade', 'lädt')} die benötigten Dateien herunter.` };
      case 'archive_extract': return { key: 'extract', text: `${who} ${verb('entpacke', 'entpackt')} ${String(args.path ?? 'ein Archiv')}.` };
      case 'web_search': return { key: 'research', text: `${who} ${verb('recherchiere', 'recherchiert')}: „${String(args.query ?? '').slice(0, 80)}“.` };
      case 'fetch_url': case 'browser_open': return { key: 'read-web', text: `${who} ${verb('lese', 'liest')} Quellen im Web.` };
      case 'git_commit': case 'git_push': return { key: 'git', text: `${who} ${verb('sichere', 'sichert')} den aktuellen Projektstand im Repository.` };
      case 'blender_run': case 'blender_render': return null; // Blender-Tools melden ihren Status selbst
      case 'spawn_subagent': return { key: 'subagent', text: `${who} ${verb('teile', 'teilt')} die Arbeit auf: ein ${ROLE_NAME[String(args.role)] ?? 'Subagent'} übernimmt „${String(args.instructions ?? '').slice(0, 80)}“.` };
      default: return null;
    }
  }
}
