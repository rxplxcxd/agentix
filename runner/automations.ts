/**
 * Automationen im Worker: Auslöser prüfen (Zeitplan, manuell, Home-Assistant-Zustand, GitHub-Ereignis per Abfrage),
 * Workflows ausführen bzw. fortsetzen (Verzögerung, Freigabe), Verlauf schreiben, benachrichtigen.
 * Kein eigener Server: Ereignis-Auslöser werden bei jedem Worker-Lauf (Zeitplan des Workflows) abgefragt.
 */
import type { Automation } from '../src/core/automation';
import { nextOccurrence } from '../src/core/automation';
import { runnerSecretName } from '../src/core/integrations/policy';
import { CATEGORIES, shouldNotify, type NotificationRecord, type NotifyPrefs } from '../src/core/notifications';
import { createRun, workBranchFor } from '../src/core/runs';
import { errorMessage, truncate } from '../src/core/util';
import { newExecution, runWorkflow, type ExecutionState, type WorkflowDef, type WorkflowHost } from '../src/core/workflow';
import { ModelHub } from './models';
import { parseServiceAccount, sendPush, type PushDoc } from './push';
import type { Repo } from './repo';
import { assertPublicUrl } from './tools/code';

export interface WorkflowAutomation extends Automation {
  workflow?: WorkflowDef | null;
  execution?: ExecutionState | null;
  approvals?: Record<string, boolean>;
  history?: Array<Pick<ExecutionState, 'id' | 'startedAt' | 'endedAt' | 'status' | 'error' | 'trigger' | 'dryRun'> & { steps: ExecutionState['log'] }>;
  runRequestedAt?: string | null;
  triggerState?: Record<string, string | number> | null;
}

interface Context { repo: Repo; secrets: Record<string, string>; github: { owner: string; repo: string; baseBranch: string; token: string; apiUrl: string } | null; log: (line: string) => void; fetcher?: typeof fetch }

async function homeAssistant(ctx: Context) {
  const installed = (await ctx.repo.store.query<{ catalogId?: string | null; enabled?: boolean; config?: Record<string, string> }>(ctx.repo.path('integrations'))).map((doc) => doc.data).find((item) => item.catalogId === 'home-assistant' && item.enabled !== false);
  const url = (installed?.config?.ha_url ?? ctx.secrets.HA_URL ?? '').replace(/\/$/, '');
  // Worker-Secrets werden ohne Präfix AGENTIX_SECRET_ abgelegt (siehe runner/index.ts takeSecrets).
  const token = ctx.secrets[runnerSecretName('home-assistant', 'HA_TOKEN').replace(/^AGENTIX_SECRET_/, '')] ?? ctx.secrets.HA_TOKEN ?? '';
  if (!url || !token) throw new Error('Home Assistant ist nicht verbunden (Integrationen → Home Assistant: URL und Zugriffstoken).');
  if (!/^https:\/\//.test(url) && process.env.AGENTIX_ALLOW_PRIVATE_FETCH !== '1') throw new Error('Home Assistant muss per HTTPS erreichbar sein.');
  return { url, token };
}

async function notifyUser(ctx: Context, category: 'automation-ran' | 'automation-failed' | 'needs-input', title: string, body: string, force = false): Promise<string> {
  const doc = (await ctx.repo.store.get<PushDoc>(ctx.repo.path('meta', 'push')).catch(() => null))?.data ?? null;
  const prefs = { ...(doc?.prefs ?? {}) } as NotifyPrefs;
  // Ausdrücklicher Benachrichtigungsschritt: gilt als gewünscht, Ruhezeit bleibt aber gültig.
  if (force) prefs.categories = { ...(prefs.categories ?? {}), [category]: true };
  const decision = shouldNotify(prefs, category);
  const account = parseServiceAccount(ctx.secrets.AGENTIX_FCM_SERVICE_ACCOUNT);
  let sent = 0; let skipped = decision.reason ?? (account ? null : 'Web-Push nicht eingerichtet');
  if (decision.send && account) { const result = await sendPush(ctx.repo, process.env.AGENTIX_FIREBASE_PROJECT_ID ?? '', account, { event: category === 'automation-failed' ? 'failed' : category === 'needs-input' ? 'approval' : 'completed', title, body, link: doc?.appUrl ?? '', tag: `automation-${category}`, category, urgent: CATEGORIES[category].priority === 'high' }, ctx.fetcher); sent = result.sent; skipped = result.skipped; }
  const record: NotificationRecord = { at: new Date().toISOString(), category, title, body, runId: null, sent, skipped };
  const history = (await ctx.repo.store.get<{ items?: NotificationRecord[] }>(ctx.repo.path('meta', 'notifications')).catch(() => null))?.data.items ?? [];
  await ctx.repo.store.commit([{ type: 'set', path: ctx.repo.path('meta', 'notifications'), data: { items: [record, ...history].slice(0, 50), updatedAt: record.at } }]).catch(() => undefined);
  return sent ? `an ${sent} Gerät(e) gesendet` : `nicht gesendet: ${skipped}`;
}

function workerHost(ctx: Context, auto: WorkflowAutomation, state: { save: (execution: ExecutionState) => Promise<void> }): WorkflowHost {
  const fetcher = ctx.fetcher ?? fetch;
  let hub: ModelHub | null = null;
  return {
    now: () => new Date(),
    async haGet(entity) {
      const ha = await homeAssistant(ctx);
      const response = await fetcher(`${ha.url}/api/states/${encodeURIComponent(entity)}`, { headers: { Authorization: `Bearer ${ha.token}` }, signal: AbortSignal.timeout(20_000) });
      if (response.status === 404) throw new Error(`Entität ${entity} gibt es in Home Assistant nicht.`);
      if (!response.ok) throw new Error(`Home Assistant antwortet mit HTTP ${response.status}.`);
      const data = await response.json() as { state: string; attributes?: Record<string, unknown> };
      return { state: data.state, attributes: data.attributes ?? {} };
    },
    async haCall(domain, service, data) {
      const ha = await homeAssistant(ctx);
      const response = await fetcher(`${ha.url}/api/services/${domain}/${service}`, { method: 'POST', headers: { Authorization: `Bearer ${ha.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(data), signal: AbortSignal.timeout(20_000) });
      if (!response.ok) throw new Error(`Home Assistant: ${domain}.${service} fehlgeschlagen (HTTP ${response.status}).`);
      return `${domain}.${service} ausgeführt (${String(data.entity_id ?? '')})`;
    },
    async http(method, url, body) {
      const target = await assertPublicUrl(url, true);
      const response = await fetcher(target, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body, redirect: 'follow', signal: AbortSignal.timeout(30_000) });
      const text = (await response.text()).slice(0, 1_000_000);
      return { status: response.status, text };
    },
    notify: (title, body) => notifyUser(ctx, 'automation-ran', title, body, true),
    async aiDecide(question, options, vars) {
      hub ??= new ModelHub(ctx.repo, ctx.secrets, 'runner', () => undefined);
      if (!hub.models.length) await hub.load();
      const route = await hub.route({ required: [], preferQuality: false });
      if (!route.chosen) throw new Error('Kein kostenloses Modell für die KI-Entscheidung verfügbar.');
      const context = truncate(JSON.stringify(vars), 3000);
      const response = await hub.chat(route.chosen, { messages: [{ role: 'system', content: `Antworte mit GENAU einer dieser Möglichkeiten und sonst nichts: ${options.join(' | ')}` }, { role: 'user', content: `${question}\n\nDaten: ${context}` }], maxTokens: 20 }, { purpose: 'agent-step', holder: `automation:${auto.id}`, estimate: { inputTokens: 1200, outputTokens: 20 } });
      return response.text ?? '';
    },
    async startAgent(prompt, capabilities) {
      const runId = `run_auto_${auto.id.slice(-8)}_${Date.now().toString(36)}`;
      const run = createRun({ id: runId, title: `${auto.title}: ${prompt.split('\n')[0].slice(0, 60)}`, prompt, projectId: auto.projectId, modes: auto.modes ?? [], repo: ctx.github ? { owner: ctx.github.owner, name: ctx.github.repo, baseBranch: ctx.github.baseBranch, workBranch: workBranchFor(runId) } : null });
      if (capabilities.length) run.capabilities = capabilities;
      await ctx.repo.store.commit([{ type: 'set', path: ctx.repo.path('runs', runId), data: run as unknown as Record<string, unknown> }]);
      return `Auftrag ${runId} angelegt (läuft im nächsten Worker-Schritt)`;
    },
    async loadSubflow(id) { return (await ctx.repo.store.get<WorkflowAutomation>(ctx.repo.path('automations', id)))?.data.workflow ?? null; },
    approved: (stepId) => auto.approvals?.[stepId] ?? null,
    save: (execution) => state.save(execution),
  };
}

/** Ist ein Ereignis-Auslöser eingetreten? Liefert Variablen für den Lauf und den neuen Vergleichszustand. */
async function checkTrigger(ctx: Context, auto: WorkflowAutomation): Promise<{ fire: boolean; vars: Record<string, unknown>; triggerState: Record<string, string | number> | null; label: string }> {
  const trigger = auto.workflow!.trigger;
  const now = Date.now();
  if (auto.runRequestedAt) return { fire: true, vars: {}, triggerState: auto.triggerState ?? null, label: 'manuell' };
  if (trigger.kind === 'schedule') return { fire: Boolean(auto.nextRunAt && Date.parse(auto.nextRunAt) <= now), vars: {}, triggerState: null, label: 'Zeitplan' };
  if (trigger.kind === 'ha-state') {
    const ha = await homeAssistant(ctx);
    const response = await (ctx.fetcher ?? fetch)(`${ha.url}/api/states/${encodeURIComponent(trigger.entity)}`, { headers: { Authorization: `Bearer ${ha.token}` }, signal: AbortSignal.timeout(20_000) });
    if (!response.ok) throw new Error(`Home Assistant: ${trigger.entity} nicht lesbar (HTTP ${response.status}).`);
    const current = (await response.json() as { state: string }).state;
    const previous = auto.triggerState?.state as string | undefined;
    const changed = previous !== undefined && previous !== current;
    const fire = changed && (!trigger.to || current === trigger.to) && (!trigger.from || previous === trigger.from);
    return { fire, vars: { ereignis: { entity: trigger.entity, from: previous ?? null, to: current } }, triggerState: { state: current }, label: `${trigger.entity}: ${previous ?? '?'} → ${current}` };
  }
  if (trigger.kind === 'github') {
    const token = ctx.github?.token ?? ctx.secrets.GITHUB_TOKEN;
    if (!token) throw new Error('Kein GitHub-Zugang im Worker.');
    const kind = trigger.event === 'pull_request' ? 'pulls' : 'issues';
    const response = await (ctx.fetcher ?? fetch)(`${ctx.github?.apiUrl ?? 'https://api.github.com'}/repos/${trigger.repo}/${kind}?state=open&sort=created&direction=desc&per_page=10`, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' } });
    if (!response.ok) throw new Error(`GitHub ${trigger.repo}: HTTP ${response.status}`);
    const items = (await response.json() as Array<{ number: number; title: string; html_url: string; pull_request?: unknown; user?: { login: string } }>).filter((item) => trigger.event === 'pull_request' || !item.pull_request);
    const lastSeen = Number(auto.triggerState?.lastNumber ?? 0);
    const newest = items[0]?.number ?? lastSeen;
    // Erste Abfrage merkt sich nur den Stand (kein Auslösen für alte Einträge).
    const fresh = auto.triggerState ? items.filter((item) => item.number > lastSeen) : [];
    const pick = fresh.at(-1);
    return { fire: Boolean(pick), vars: pick ? { ereignis: { number: pick.number, title: pick.title, url: pick.html_url, author: pick.user?.login ?? '', repo: trigger.repo } } : {}, triggerState: { lastNumber: pick ? pick.number : newest }, label: pick ? `${trigger.event === 'pull_request' ? 'PR' : 'Issue'} #${pick.number}` : '' };
  }
  return { fire: false, vars: {}, triggerState: null, label: '' };
}

/** Alle Workflow-Automationen prüfen, fortsetzen und ausführen. Gibt Anzahl der Läufe zurück. */
export async function processWorkflows(ctx: Context): Promise<number> {
  const list = (await ctx.repo.store.query<WorkflowAutomation>(ctx.repo.path('automations'), { where: [['enabled', '==', true]] })).map((doc) => doc.data).filter((auto) => auto.workflow);
  let runs = 0;
  for (const auto of list) {
    const path = ctx.repo.path('automations', auto.id);
    try {
      let execution: ExecutionState | null = null; let triggerState = auto.triggerState ?? null; let fired = false;
      const waiting = auto.execution?.status === 'waiting' ? auto.execution : null;
      if (waiting) {
        const ready = waiting.waiting?.kind === 'delay' ? Boolean(waiting.waiting.until && Date.parse(waiting.waiting.until) <= Date.now()) : waiting.waiting?.kind === 'approval' ? auto.approvals?.[waiting.waiting.stepId] != null : false;
        if (!ready) continue;
        execution = waiting;
      } else {
        const check = await checkTrigger(ctx, auto);
        triggerState = check.triggerState;
        if (!check.fire) { if (JSON.stringify(triggerState) !== JSON.stringify(auto.triggerState ?? null)) await ctx.repo.store.commit([{ type: 'update', path, data: { triggerState } }]); continue; }
        fired = true;
        execution = newExecution(auto.id, auto.workflow!, check.label, false, new Date(), check.vars);
      }
      runs += 1;
      ctx.log(`Automation „${auto.title}“: ${waiting ? 'setzt fort' : `startet (${execution.trigger})`}.`);
      const result = await runWorkflow(auto.workflow!, workerHost(ctx, auto, { save: async () => undefined }), execution);
      const summary = { id: result.id, startedAt: result.startedAt, endedAt: result.endedAt, status: result.status, error: result.error, trigger: result.trigger, dryRun: false, steps: result.log.slice(-40) };
      const history = [summary, ...(auto.history ?? []).filter((item) => item.id !== result.id)].slice(0, 20);
      const next = auto.workflow!.trigger.kind === 'schedule' && fired ? nextOccurrence(auto.workflow!.trigger.schedule, new Date()).toISOString() : auto.nextRunAt;
      await ctx.repo.store.commit([{ type: 'update', path, data: { execution: result.status === 'waiting' ? result : null, history, triggerState, runRequestedAt: null, lastRunAt: result.startedAt, nextRunAt: next, updatedAt: new Date().toISOString(), ...(result.status !== 'waiting' ? { approvals: {} } : {}) } }]);
      if (result.status === 'failed') await notifyUser(ctx, 'automation-failed', `Automation fehlgeschlagen: ${auto.title}`, truncate(result.error ?? 'unbekannt', 180));
      else if (result.status === 'waiting' && result.waiting?.kind === 'approval') await notifyUser(ctx, 'needs-input', `Freigabe für „${auto.title}“`, result.waiting.question ?? 'Bitte in Agentix bestätigen.');
      else if (result.status === 'completed') await notifyUser(ctx, 'automation-ran', `Automation ausgeführt: ${auto.title}`, `${result.log.filter((entry) => entry.status === 'ok').length} Schritte erfolgreich.`);
    } catch (error) {
      ctx.log(`Automation „${auto.title}“: ${errorMessage(error)}`);
      await ctx.repo.store.commit([{ type: 'update', path, data: { lastError: errorMessage(error).slice(0, 300), runRequestedAt: null, updatedAt: new Date().toISOString() } }]).catch(() => undefined);
    }
  }
  return runs;
}
