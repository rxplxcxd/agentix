/**
 * Auslöser, Wechselmodi und Übergabe-Validierung des Master Supervisors (deterministisch, ohne KI).
 */
import { ProviderError } from '../providers/chat';
import { ResourceBlockedError } from '../resources/manager';
import type { HandoffValidationCheck, ModelPolicy, SwitchTrigger } from '../types';
import { autoEligible, rankAssessments, type CompatAssessment } from './compat';
import type { HandoffPackage } from './handoff';

export const TRIGGER_LABEL: Record<SwitchTrigger, string> = {
  'rate-limit': 'Rate Limit erreicht', 'daily-quota': 'Tageskontingent ausgeschöpft', 'monthly-quota': 'Monatskontingent ausgeschöpft', unavailable: 'Modell nicht verfügbar',
  'provider-outage': 'Provider-Ausfall', 'context-window': 'Kontextfenster erreicht', 'model-error': 'Modellfehler', 'resource-budget': 'Ressourcenbudget erschöpft', 'user-request': 'Wechsel vom Nutzer angefordert', recovery: 'Wiederaufnahme mit anderem Modell',
};

export interface ClassifiedFailure { trigger: SwitchTrigger; detail: string; resumeAt: string | null }

/** Ordnet einen Fehler eines Modellaufrufs einem Wechsel-Auslöser zu – oder null, wenn kein Wechsel sinnvoll ist. */
export function classifyFailure(error: unknown): ClassifiedFailure | null {
  if (error instanceof ResourceBlockedError) {
    const decision = error.decision;
    const exhausted = decision.snapshots.find((snapshot) => snapshot.status === 'exhausted' || snapshot.status === 'blocked');
    const period = exhausted?.period;
    const resumeAt = decision.resumeAt;
    const detail = decision.reasons[0] ?? error.message;
    if (decision.code === 'request-too-large') return { trigger: 'context-window', detail, resumeAt: null };
    if (decision.code === 'cost') return { trigger: 'resource-budget', detail, resumeAt: null };
    if (decision.code === 'protection') return { trigger: 'resource-budget', detail, resumeAt };
    if (decision.code === 'rate-limit') return { trigger: period === 'day' || period === 'rolling-24h' ? 'daily-quota' : period === 'month' ? 'monthly-quota' : 'rate-limit', detail, resumeAt };
    if (decision.code === 'quota') return { trigger: period === 'month' ? 'monthly-quota' : period === 'minute' ? 'rate-limit' : 'daily-quota', detail, resumeAt };
    return { trigger: 'resource-budget', detail, resumeAt };
  }
  if (error instanceof ProviderError) {
    const resumeAt = error.retryAfterMs ? new Date(Date.now() + error.retryAfterMs).toISOString() : null;
    const window = error.rateLimit?.window;
    switch (error.kind) {
      case 'rate-limit': return { trigger: window === 'day' || (error.retryAfterMs ?? 0) > 3 * 3600_000 ? 'daily-quota' : 'rate-limit', detail: error.message, resumeAt };
      case 'quota': return { trigger: /month|monat/i.test(error.message) ? 'monthly-quota' : 'daily-quota', detail: error.message, resumeAt };
      case 'not-found': case 'auth': return { trigger: 'unavailable', detail: error.message, resumeAt: null };
      case 'server': case 'network': case 'timeout': return { trigger: 'provider-outage', detail: error.message, resumeAt };
      case 'unsupported': return { trigger: 'model-error', detail: error.message, resumeAt: null };
      case 'blocked': return { trigger: 'resource-budget', detail: error.message, resumeAt };
      case 'bad-request':
        // HTTP 400 nach Inhalt: Kontext → größeres Fenster; Werkzeug-/Schemafehler oder nicht unterstützte Parameter → anderes Modell.
        if (/context|too long|maximum.*tokens|token limit|prompt is too long/i.test(error.message)) return { trigger: 'context-window', detail: error.message, resumeAt: null };
        if (/safety|content policy|content_filter|moderation/i.test(error.message)) return null;
        return { trigger: 'model-error', detail: error.message, resumeAt: null };
    }
  }
  return null;
}

export type SwitchDecision =
  | { action: 'switch'; target: CompatAssessment; ranked: CompatAssessment[] }
  | { action: 'ask'; ranked: CompatAssessment[]; reason: string }
  | { action: 'pause'; ranked: CompatAssessment[]; reason: string };

/**
 * Entscheidet gemäß Modus:
 * - auto: bestes „vollständig/weitgehend geeignetes“ kostenloses Modell; nur eingeschränkt geeignete → Rückfrage; keines → Pause
 * - ask:  Vorschläge an den Nutzer (ungeeignete werden nie angeboten)
 * - lock: kein Wechsel; Auftrag wird gesichert und pausiert
 */
export function decideSwitch(policy: ModelPolicy, assessments: CompatAssessment[], context: { trigger: SwitchTrigger; requestedTarget?: string | null }): SwitchDecision {
  const ranked = rankAssessments(assessments);
  const offerable = ranked.filter((item) => item.rating !== 'unsuitable');
  if (context.requestedTarget) {
    // Nutzerwunsch, proaktiver Wechsel oder Wiederaufnahme mit bereits geroutetem Modell: Ziel prüfen, nie ungeprüft übernehmen.
    const target = ranked.find((item) => item.modelKey === context.requestedTarget);
    if (target && target.rating !== 'unsuitable') return { action: 'switch', target, ranked };
    if (context.trigger === 'user-request') {
      if (!target) return { action: 'pause', ranked, reason: 'Das gewünschte Modell ist nicht registriert oder in dieser Umgebung nicht erreichbar.' };
      return { action: 'pause', ranked, reason: `Wechsel abgelehnt – ${target.label} ist nicht geeignet: ${target.blockers.join(' ')}` };
    }
  }
  if (policy.mode === 'lock') return { action: 'pause', ranked, reason: `Manual Model Lock: ${policy.lockedModel ?? 'festgelegtes Modell'} ist nicht verfügbar – der Auftrag wird gesichert und pausiert.` };
  if (!offerable.length) return { action: 'pause', ranked, reason: 'Kein geeignetes kostenloses Ersatzmodell verfügbar – der Auftrag wird gesichert und pausiert.' };
  if (policy.mode === 'ask') return { action: 'ask', ranked: offerable, reason: 'Ask Before Switching: bitte ein Ersatzmodell auswählen.' };
  const best = offerable.find((item) => autoEligible(item.rating));
  if (best) return { action: 'switch', target: best, ranked };
  return { action: 'ask', ranked: offerable, reason: 'Nur eingeschränkt geeignete Ersatzmodelle verfügbar – ein automatischer Wechsel würde die Qualitätsanforderungen senken. Bitte bestätigen.' };
}

// ───────────────────────────── Validierung nach Übergabe ─────────────────────────────

export interface HandoffAck {
  projectGoal?: unknown; completedTaskIds?: unknown; openTaskIds?: unknown; documentsReviewed?: unknown;
  requiredTools?: unknown; nextTaskId?: unknown; nextAction?: unknown; uncertain?: unknown;
}

const asList = (value: unknown) => (Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []);
const words = (text: string) => new Set(text.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter((word) => word.length >= 4));

/**
 * Prüft die Bestätigung des übernehmenden Modells gegen den tatsächlichen Plattformzustand.
 * Dateiverfügbarkeit wird vom Supervisor selbst gemessen (filesAvailable) und nicht dem Modell geglaubt.
 */
export function validateHandoffAck(pkg: HandoffPackage, ack: HandoffAck, facts: { availableTools: string[]; filesAvailable: { ok: boolean; missing: string[] } }): { passed: boolean; uncertain: boolean; checks: HandoffValidationCheck[] } {
  const checks: HandoffValidationCheck[] = [];
  const goal = typeof ack.projectGoal === 'string' ? ack.projectGoal.trim() : '';
  const goalWords = words(goal);
  const requestWords = words(`${pkg.request.title} ${pkg.request.prompt} ${pkg.request.agentInstructions ?? ''}`);
  const overlap = [...goalWords].filter((word) => requestWords.has(word)).length;
  checks.push({ item: 'goal', ok: goal.length >= 12 && (overlap >= 1 || requestWords.size === 0), note: goal ? (overlap ? `Ziel erfasst (${overlap} Bezugsbegriffe)` : 'Ziel ohne Bezug zum Auftrag') : 'kein Projektziel angegeben' });
  const expectedDone = new Set(pkg.completedTasks.map((task) => task.id));
  const expectedOpen = new Set(pkg.openTasks.map((task) => task.id));
  const claimedDone = new Set(asList(ack.completedTaskIds));
  const claimedOpen = new Set(asList(ack.openTaskIds));
  const missingDone = [...expectedDone].filter((id) => !claimedDone.has(id));
  const wrongDone = [...claimedDone].filter((id) => !expectedDone.has(id));
  checks.push({ item: 'tasks', ok: !missingDone.length && !wrongDone.length, note: missingDone.length || wrongDone.length ? `Abweichung beim Aufgabenstatus: fehlend ${missingDone.join(', ') || '–'}, falsch als erledigt ${wrongDone.join(', ') || '–'}` : `${expectedDone.size} erledigte Aufgaben korrekt erkannt` });
  const missingOpen = [...expectedOpen].filter((id) => !claimedOpen.has(id));
  const wrongOpen = [...claimedOpen].filter((id) => !expectedOpen.has(id));
  checks.push({ item: 'open-tasks', ok: !missingOpen.length && !wrongOpen.length, note: missingOpen.length || wrongOpen.length ? `Offene Aufgaben abweichend: fehlend ${missingOpen.join(', ') || '–'}, unbekannt/erledigt ${wrongOpen.join(', ') || '–'}` : `${expectedOpen.size} offene Aufgaben erkannt` });
  const docs = asList(ack.documentsReviewed);
  const knownDocs = new Set(pkg.documentation.map((doc) => doc.path));
  const unknownDocs = docs.filter((doc) => !knownDocs.has(doc));
  checks.push({ item: 'documentation', ok: knownDocs.size === 0 ? true : docs.length > 0 && unknownDocs.length === 0, note: knownDocs.size === 0 ? 'keine Projektdokumentation vorhanden' : unknownDocs.length ? `unbekannte Dokumente: ${unknownDocs.join(', ')}` : docs.length ? `${docs.length} Dokumente geladen` : 'keine Dokumentation bestätigt' });
  checks.push({ item: 'files', ok: facts.filesAvailable.ok, note: facts.filesAvailable.ok ? 'Alle Checkpoint-Dateien im Arbeitsbereich vorhanden' : `Fehlende Dateien: ${facts.filesAvailable.missing.slice(0, 8).join(', ')}` });
  const tools = asList(ack.requiredTools);
  const unavailable = tools.filter((tool) => !facts.availableTools.includes(tool));
  checks.push({ item: 'tools', ok: unavailable.length === 0, note: unavailable.length ? `Nicht freigegebene Werkzeuge angefordert: ${unavailable.join(', ')}` : `Werkzeuge verfügbar${tools.length ? `: ${tools.join(', ')}` : ''}` });
  const nextId = typeof ack.nextTaskId === 'string' && ack.nextTaskId ? ack.nextTaskId : null;
  const nextAction = typeof ack.nextAction === 'string' ? ack.nextAction.trim() : '';
  const nextOk = nextAction.length >= 8 && (pkg.nextStep.taskId ? nextId !== null && expectedOpen.has(nextId) : nextId === null || expectedOpen.has(nextId));
  checks.push({ item: 'next-step', ok: nextOk, note: nextOk ? `Nächster Schritt: ${nextId ?? '–'} – ${nextAction.slice(0, 120)}` : `Nächster Schritt nicht nachvollziehbar (erwartet eine offene Aufgabe, z. B. ${pkg.nextStep.taskId ?? '–'})` });
  const uncertain = ack.uncertain === true;
  // Fehlende Dateien sind ein Zustandsproblem, kein Verständnisproblem – sie blockieren nicht, werden aber gemeldet.
  const passed = checks.filter((check) => check.item !== 'files').every((check) => check.ok);
  return { passed, uncertain, checks };
}

/** Werkzeuge, die im Analysemodus (Unsicherheit nach Übergabe) erlaubt sind. */
export const ANALYSIS_TOOLS = ['list_files', 'read_file', 'search_files', 'file_info', 'file_history', 'git_status', 'git_diff', 'git_log', 'archive_list', 'report_status', 'save_note', 'confirm_handoff'];

export const CONFIRM_HANDOFF_SPEC = {
  name: 'confirm_handoff',
  description: 'Bestätigt nach einer Modellübergabe, dass du den wiederhergestellten Zustand verstanden hast. Muss vor weiteren Änderungen aufgerufen werden.',
  parameters: {
    type: 'object',
    properties: {
      projectGoal: { type: 'string', description: 'Projektziel in eigenen Worten' },
      completedTaskIds: { type: 'array', items: { type: 'string' }, description: 'IDs der erledigten Aufgaben laut Paket' },
      openTaskIds: { type: 'array', items: { type: 'string' }, description: 'IDs der offenen Aufgaben laut Paket' },
      documentsReviewed: { type: 'array', items: { type: 'string' }, description: 'berücksichtigte Dokumente (Pfade aus dem Paket)' },
      requiredTools: { type: 'array', items: { type: 'string' }, description: 'Werkzeuge für die nächsten Schritte' },
      nextTaskId: { type: 'string', description: 'ID der nächsten Aufgabe' },
      nextAction: { type: 'string', description: 'nächster konkreter Arbeitsschritt' },
      uncertain: { type: 'boolean', description: 'true, wenn etwas unklar ist' },
    },
    required: ['projectGoal', 'openTaskIds', 'nextAction'],
  },
} as const;
