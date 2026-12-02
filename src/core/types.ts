/**
 * Isomorphes Datenmodell von Agentix. Wird von Web-App und Cloud-Runner gemeinsam verwendet.
 * Alle Zeitstempel sind ISO-8601-Strings (UTC).
 */

export type TaskStatus = 'pending' | 'ready' | 'running' | 'waiting' | 'paused' | 'failed' | 'completed' | 'cancelled';
export const TASK_STATUSES: TaskStatus[] = ['pending', 'ready', 'running', 'waiting', 'paused', 'failed', 'completed', 'cancelled'];

export type ModelCapability = 'chat' | 'tools' | 'vision' | 'reasoning' | 'json' | 'long-context' | 'code' | 'streaming' | 'image-generation' | 'image-editing' | 'audio-input' | 'audio-output' | 'video-input' | 'embeddings' | 'web-search';
export type ModeId = 'think-harder' | 'deep-research' | 'coding' | 'debugging' | 'planning' | 'document-analysis' | 'web-research' | 'architecture-review' | 'autonomous';
export type ToolPermission = 'read' | 'write' | 'execute' | 'network' | 'external';

export type DataQuality = 'PROVIDER_CONFIRMED' | 'DIRECTLY_MEASURED' | 'LOCALLY_ESTIMATED' | 'UNKNOWN' | 'STALE';
export type CostClass = 'free' | 'free-tier' | 'paid' | 'unknown' | 'local';

export interface CostPolicy {
  zeroCostMode: boolean;
  policy: 'FREE_ONLY' | 'ALLOW_PAID';
  paidServicesAllowed: boolean;
  automaticPaidFallback: boolean;
  /** Höchstbetrag für kostenpflichtige Modelle in Euro (null = keiner → gesperrt). */
  budgetEur?: number | null;
  usdToEur?: number;
  /** Laufzeitwert (aus meta/budget), nicht gespeichert. */
  spentEur?: number;
}

export const DEFAULT_COST_POLICY: CostPolicy = { zeroCostMode: true, policy: 'FREE_ONLY', paidServicesAllowed: false, automaticPaidFallback: false };

export interface ResourceThresholds { warn: number; critical: number; blockNew: number; pauseActive: number }
export interface ResourceProtection {
  enabled: boolean;
  autoPause: boolean;
  blockPaidFallbacks: boolean;
  autoModelSwitch: boolean;
  checkpointBeforeEnd: boolean;
  thresholds: ResourceThresholds;
  /** Sicherheitsreserve vor dem Ende einer Worker-Sitzung in Minuten. */
  sessionSafetyMarginMin: number;
}
export const DEFAULT_RESOURCE_PROTECTION: ResourceProtection = {
  enabled: true, autoPause: true, blockPaidFallbacks: true, autoModelSwitch: true, checkpointBeforeEnd: true,
  thresholds: { warn: 0.8, critical: 0.9, blockNew: 0.95, pauseActive: 0.98 },
  sessionSafetyMarginMin: 25,
};

export interface WorkerBudget { maxRuntimeMinPerDay: number; maxChainLength: number; maxSessionMin: number }
export const DEFAULT_WORKER_BUDGET: WorkerBudget = { maxRuntimeMinPerDay: 600, maxChainLength: 8, maxSessionMin: 330 };

export interface GitHubSetup { owner: string; repo: string; defaultBranch: string; private: boolean; installedAt: string | null; runnerSha: string | null; runnerVersion: string | null; secrets: string[]; cron: string | null; sandbox: boolean; workflowHash?: string | null }
export interface SearchSetup { tavily: boolean; brave: boolean; searxngUrl: string | null }

// ───────────── Master Supervisor & Modellübergabe ─────────────
export type ModelSwitchMode = 'auto' | 'ask' | 'lock';
export interface ModelPolicy { mode: ModelSwitchMode; lockedModel: string | null }
export const DEFAULT_MODEL_POLICY: ModelPolicy = { mode: 'auto', lockedModel: null };
export type SwitchTrigger = 'rate-limit' | 'daily-quota' | 'monthly-quota' | 'unavailable' | 'provider-outage' | 'context-window' | 'model-error' | 'resource-budget' | 'user-request' | 'recovery';
export type CompatRating = 'full' | 'mostly' | 'limited' | 'unsuitable';
export interface SwitchProposal {
  modelKey: string; label: string; providerId: string; rating: CompatRating; score: number;
  reasons: string[]; blockers: string[]; warnings: string[];
  contextWindow: number | null;
  /** Kostenloses Restkontingent, soweit bekannt (sonst null = UNKNOWN). */
  remaining: { text: string; quality: DataQuality } | null;
}
export interface PendingModelSwitch {
  handoffSeq: number; agentId: string; trigger: SwitchTrigger; reason: string; fromModel: string | null;
  checkpointSeq: number; requestedAt: string; taskTitle: string | null; mode: ModelSwitchMode; proposals: SwitchProposal[];
}
export interface HandoffValidationCheck { item: 'goal' | 'tasks' | 'documentation' | 'files' | 'open-tasks' | 'tools' | 'next-step'; ok: boolean; note: string }
export interface HandoffRecord {
  id: string; seq: number; runId: string; agentId: string; at: string; updatedAt: string;
  trigger: SwitchTrigger; reason: string; mode: ModelSwitchMode;
  fromModel: string | null; toModel: string | null;
  checkpointSeq: number; packageFormat: string; packageIntegrity: string;
  status: 'started' | 'awaiting-choice' | 'validating' | 'completed' | 'failed' | 'paused' | 'interrupted';
  compat: SwitchProposal | null; candidates: SwitchProposal[];
  recovery: { ok: boolean; notes: string[] } | null;
  validation: { passed: boolean; attempts: number; checks: HandoffValidationCheck[]; analysisTurns: number } | null;
  problems: string[];
  package: unknown;
}
export interface SupervisorState {
  handoffSeq: number;
  /** Nach einem Modellwechsel: unabhängige Prüfung der seitdem gemachten Änderungen. */
  pendingReview: { handoffSeq: number; sinceCommit: string | null; fromModel: string | null; toModel: string; requestedAt: string } | null;
  reviews: number;
}

/** Gespeicherte Arbeitsabläufe (Vorlagen) für wiederkehrende Aufträge. */
export interface WorkflowTemplate { id: string; title: string; prompt: string; agent: boolean; modes: ModeId[]; capabilities?: string[]; projectId: string | null; modelPolicy: ModelPolicy | null; createdAt: string }

/** Web-Push (keine Geheimwerte: VAPID-Schlüssel ist öffentlich; Service-Account liegt nur als Actions-Secret vor). */
export interface PushSettings { vapidKey?: string | null; serviceAccount?: { clientEmail: string; projectId: string; uploadedAt: string } | null; testedAt?: string | null }
/** GitHub App (nur öffentliche Angaben; privater Schlüssel liegt ausschließlich als Actions-Secret vor). */
export interface GitHubAppSettings { appId: number; slug: string; name: string; owner: string; htmlUrl: string; createdAt: string; keyStoredAt: string | null; installationId?: number | null; installedAt?: string | null }
export interface Settings {
  github?: GitHubSetup | null;
  push?: PushSettings | null;
  githubApp?: GitHubAppSettings | null;
  modelSwitch?: ModelPolicy;
  templates?: WorkflowTemplate[];
  notifications?: { enabled: boolean; system: boolean };
  personalization?: import('./personalization').Personalization;
  /** Modellgruppe (Sammlungs-ID) je Agentenrolle. */
  agentGroups?: Partial<Record<import('./collections').AgentGroupRole, string>>;
  /** Letzte automatische Katalog-Synchronisierung. */
  modelSyncAt?: string | null;
  /** Wer neue Aufträge übernimmt: GitHub Actions (Standard), ein eigener Worker im Dauerbetrieb oder beide. */
  workerTarget?: 'github' | 'own' | 'both';
  search?: SearchSetup | null;
  costPolicy: CostPolicy;
  resourceProtection: ResourceProtection;
  workerBudget: WorkerBudget;
  theme: 'system' | 'light' | 'dark';
  defaultChatModel: string | null; // modelKey "provider::model"
  defaultAgentModel: string | null;
  updatedAt: string;
}

export interface ProviderConfig {
  id: string;
  templateId: string;
  label: string;
  baseUrl: string;
  enabled: boolean;
  /** Nutzer hat bestätigt: Kostenloser Zugang, keine Zahlungsmethode beim Anbieter hinterlegt. */
  freeConfirmed: boolean;
  /** Name des GitHub-Actions-Secrets, unter dem der Runner den Schlüssel findet. */
  secretName: string | null;
  hasBrowserSecret: boolean;
  lastTest?: { at: string; ok: boolean; message: string; model?: string };
  createdAt: string;
  updatedAt: string;
}

export interface ModelRecord {
  /** Gelernte Token-Grenze pro Minute (aus x-ratelimit-limit-tokens oder einer 413-Meldung) – Anfragen werden passend verkleinert. */
  tokenBudget?: { perMinute: number; source: string; at: string } | null;
  id: string; // modelKey
  providerId: string;
  modelId: string;
  label: string;
  source: 'provider' | 'openrouter-catalog' | 'github-models-catalog' | 'huggingface' | 'manual';
  capabilities: ModelCapability[];
  contextWindow: number | null;
  maxOutputTokens: number | null;
  license: string | null;
  sizeBytes: number | null;
  quantization: string | null;
  costClass: CostClass;
  pricing: { inputPerMTok: number | null; outputPerMTok: number | null; source: string | null };
  /** Rate-Limit-Stufe laut Anbieterkatalog (z. B. GitHub Models "low"/"high"). */
  rateLimitTier: string | null;
  qualityTier: 1 | 2 | 3 | 4 | 5;
  speedTier: 1 | 2 | 3 | 4 | 5;
  runtimes: Array<'hosted' | 'runner-ollama' | 'local-ollama'>;
  status: { catalog: boolean; downloaded: 'no' | 'runner-cache' | 'local' | 'not-required'; registered: boolean; inferenceReady: boolean | null };
  enabled: boolean;
  lastTest?: { at: string; ok: boolean; message: string; latencyMs?: number };
  /** Herkunft je Fähigkeit: laut Anbieter-API/Doku, durch Test bestätigt/widerlegt, heuristisch. */
  capEvidence?: Partial<Record<ModelCapability, { state: 'yes' | 'no'; source: 'declared' | 'tested' | 'heuristic'; at?: string; note?: string }>>;
  /** Ergebnisse der standardisierten Modelltests. */
  tests?: Partial<Record<ModelTestId, { ok: boolean; at: string; ms: number | null; message: string; where: 'browser' | 'runner' }>>;
  /** Beim Anbieter nicht mehr gelistet (Katalog-Sync) bzw. 404. */
  stale?: boolean;
  updatedAt: string;
}

export type ModelTestId = 'reachable' | 'text' | 'streaming' | 'tools' | 'json' | 'vision';

export interface RepoRef { owner: string; name: string; baseBranch: string; workBranch: string }

export interface Project {
  id: string; name: string; description: string; instructions: string;
  repo: { owner: string; name: string; defaultBranch: string } | null;
  createdAt: string; updatedAt: string;
}

/** Vom Nutzer für einen Chat gewähltes GitHub-Repository (Agenten arbeiten dort auf agentix/*-Branches). */
export interface RepoChoice { owner: string; name: string; defaultBranch: string; private: boolean; canPush?: boolean }
export interface Chat { id: string; title: string; projectId: string | null; archived: boolean; lastMessageAt: string; createdAt: string; updatedAt: string; summary?: string | null; repo?: RepoChoice | null }
export interface ChatMessage {
  id: string; chatId: string; role: 'user' | 'assistant' | 'system'; text: string; createdAt: string;
  providerId?: string; model?: string; runId?: string;
  usage?: { inputTokens: number; outputTokens: number };
  /** progress: Fortschrittsmeldung eines laufenden Agenten (aus echten Ereignissen). */
  kind?: 'progress';
  eventSeqs?: number[];
  /** IDs der Erinnerungen, die in diese Antwort eingeflossen sind (Transparenz). */
  memoryIds?: string[];
  status?: 'streaming' | 'done' | 'error' | 'blocked';
  error?: string;
  /** Antwort kam über den Cloud-Worker, weil der Anbieter keine Browser-Aufrufe erlaubt. */
  relay?: boolean;
  /** Kurzer Hinweis zur Antwort, z. B. automatischer Modellwechsel nach einem Ausfall. */
  notice?: string;
  /** Aktive Fähigkeiten (@-Erwähnungen) dieser Nachricht. */
  capabilities?: string[];
  /** Belegte Quellen (Websuche, Repository, Dateien) – deterministisch gesammelt, nicht vom Modell erfunden. */
  sources?: Array<{ n: number; title: string; url: string | null; origin: string }>;
  /** Angehängte Dateien (nur Name und Größe; Inhalt wird nicht gespeichert). */
  attachments?: Array<{ name: string; bytes: number }>;
}

export interface RunControl {
  pauseRequested: boolean; cancelRequested: boolean; priority: number; approvals: Record<string, 'approved' | 'denied'>;
  /** Nutzer fordert einen Modellwechsel an (target null = Supervisor wählt). */
  modelSwitchRequest?: { target: string | null; at: string } | null;
  /** Auswahl des Nutzers im Modus „Ask Before Switching“. */
  modelSwitchChoice?: { handoffSeq: number; modelKey: string } | null;
  /** Anweisungen des Nutzers an den laufenden Auftrag (ID → Text). */
  instructions?: Record<string, { text: string; at: string }>;
  /** Vom Agenten übernommene Anweisungen (ID → Zeitpunkt). */
  instructionsHandled?: Record<string, string>;
}
export interface Lease { workerId: string; expiresAt: string; heartbeatAt: string; acquiredAt: string }
export interface RunStats { events: number; toolCalls: number; filesRead: number; filesChanged: number; inputTokens: number; outputTokens: number; modelCalls: number; subagents: number; checkpoints: number }

export interface Run {
  id: string;
  title: string;
  prompt: string;
  projectId: string | null;
  chatId: string | null;
  repo: RepoRef | null;
  modes: ModeId[];
  /** Vom Nutzer aktivierte Fähigkeiten (@-Erwähnungen) – Werkzeuge werden vorab geladen. */
  capabilities?: string[];
  status: TaskStatus;
  priority: number;
  preferredModel: string | null;
  control: RunControl;
  lease: Lease | null;
  /** Lease eines Workers, der sich nicht abgemeldet hat (Absturz/Abbruch), zur Anzeige bei der Wiederaufnahme. */
  lastLostLease?: { workerId: string; expiresAt: string; heartbeatAt: string } | null;
  waitingReason: string | null;
  nextWakeAt: string | null;
  pendingApproval: { callId: string; tool: string; args: Record<string, unknown>; reason: string; requestedAt: string; agentId: string } | null;
  /** Modellwechsel-Modus dieses Auftrags (Automatic Smart Switch / Ask Before Switching / Manual Model Lock). */
  modelPolicy?: ModelPolicy;
  pendingModelSwitch?: PendingModelSwitch | null;
  /** Folgeauftrag: setzt auf dem Ergebnis und Arbeitsbranch dieses Auftrags auf. */
  parentRunId?: string | null;
  /** Reine Chat-Antwort über den Worker (Anbieter ohne Browser-Zugriff): ein Modellaufruf, keine Werkzeuge. */
  chatRelay?: { modelKey: string; messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>; gather?: { kind: 'web' | 'research'; queries: string[]; budgetChars: number } | null; capabilities?: string[] } | null;
  /** Letzter Abbruch eines Workers vor/bei der Übernahme (für die Anzeige in der App). */
  workerError?: { at: string; message: string; runUrl: string | null; workerId: string | null } | null;
  supervisor?: SupervisorState;
  checkpointSeq: number;
  lastCheckpointAt: string | null;
  chain: { count: number; sessions: number; runtimeMs: number; lastWorkerKind: string | null };
  stats: RunStats;
  /** Deterministische Ergebnisprüfung vor dem Abschluss (Dateitypen, Projektskripte). */
  validation?: { verdict: 'verified' | 'partial' | 'failed' | 'unverifiable'; checks: Array<{ id: string; label: string; status: 'passed' | 'failed' | 'skipped'; detail: string; durationMs: number }>; at: string; files: number } | null;
  /** Token-Analyse aller Modellaufrufe (geschätzte Aufschlüsselung, gemessene Request-Bytes, gemeldete Cache-Tokens). */
  tokenStats?: { estimatedInput?: number; system?: number; context?: number; toolSchemas?: number; cached?: number; requestBytes?: number; savedTools?: number; savedContext?: number; reportedCalls?: number };
  currentActivity: string | null;
  result: string | null;
  error: string | null;
  createdAt: string; updatedAt: string; startedAt: string | null; endedAt: string | null;
}

export interface TaskNode {
  id: string;
  runId: string;
  parentId: string | null;
  order: number;
  title: string;
  description: string;
  priority: number;
  dependsOn: string[];
  status: TaskStatus;
  requiredTools: string[];
  requiredCapabilities: ModelCapability[];
  inputs: Record<string, unknown>;
  validation: string[];
  agentId: string | null;
  tools: string[];
  result: string | null;
  error: string | null;
  log: Array<{ at: string; text: string }>;
  startedAt: string | null; endedAt: string | null; createdAt: string; updatedAt: string;
  /** Von einem Modell ohne Werkzeuge vorbereitet (ungeprüft), bis ein Modell mit Werkzeugen es übernimmt. */
  prepared?: { by: string; at: string; file: string; kind: 'analysis' | 'draft'; summary: string; validated: boolean; reviewed: boolean } | null;
}

export type EventKind = 'status' | 'message' | 'plan' | 'task' | 'tool' | 'file' | 'checkpoint' | 'subagent' | 'resource' | 'error' | 'approval' | 'artifact' | 'worker' | 'model' | 'handoff' | 'integration';
export type FileOp = 'read' | 'create' | 'modify' | 'delete' | 'download' | 'extract' | 'save' | 'check' | 'move' | 'copy';

export interface AgentEvent {
  id: string;
  seq: number;
  runId: string;
  at: string;
  agentId: string;
  taskId: string | null;
  kind: EventKind;
  tool: string | null;
  status: 'started' | 'ok' | 'error' | 'info' | 'warning' | 'blocked';
  title: string;
  detail: string | null;
  durationMs: number | null;
  callId: string | null;
  file: { op: FileOp; path: string; bytes?: number; diff?: string; beforeRef?: string; afterRef?: string; artifactId?: string } | null;
  data: Record<string, unknown> | null;
}

export interface EventBatch { id: string; runId: string; seq: number; firstSeq: number; lastSeq: number; at: string; events: AgentEvent[] }

export interface CheckpointFile { path: string; sha256: string; bytes: number }
export interface Checkpoint {
  id: string;
  runId: string;
  seq: number;
  version: 1;
  at: string;
  reason: string;
  workerId: string;
  currentTaskId: string | null;
  completedTaskIds: string[];
  pendingTaskIds: string[];
  git: { branch: string | null; commit: string | null; pushed: boolean; dirty: boolean } | null;
  files: CheckpointFile[];
  toolCalls: number;
  errors: string[];
  results: string[];
  model: { providerId: string; model: string } | null;
  usage: { inputTokens: number; outputTokens: number; modelCalls: number };
  resources: Record<string, unknown>;
  memory: { summary: string; notes: string[]; recentEvents: string[] };
  agents: Array<{ id: string; role: string; status: string; summary: string | null }>;
  /** SHA-256 über den kanonischen Inhalt zur Integritätsprüfung. */
  integrity: string;
}

export interface JournalEntry { opKey: string; runId: string; tool: string; args: Record<string, unknown>; status: 'started' | 'done' | 'failed'; result: unknown; startedAt: string; finishedAt: string | null; workerId: string }

export type AgentRole = 'main' | 'research' | 'coding' | 'architecture' | 'testing' | 'design' | 'asset' | 'documentation' | 'qa';
export type AgentStatus = 'initializing' | 'running' | 'waiting' | 'completed' | 'failed' | 'cancelled';
export interface AgentInstance {
  id: string; runId: string; parentId: string | null; name: string; role: AgentRole; taskId: string | null;
  providerId: string | null; model: string | null; status: AgentStatus; currentActivity: string | null;
  files: string[]; result: string | null; error: string | null; turns: number;
  startedAt: string; endedAt: string | null; updatedAt: string;
}

export type ArtifactKind = 'image' | 'video' | 'pdf' | 'code' | 'document' | 'diff' | 'log' | 'archive' | 'build' | 'table' | 'web';
export interface Artifact {
  id: string; runId: string; taskId: string | null; agentId: string | null;
  kind: ArtifactKind; name: string; mime: string; bytes: number; sourceTool: string;
  storage: { type: 'inline'; text?: string; base64?: string } | { type: 'github'; owner: string; repo: string; branch: string; path: string; sha?: string } | { type: 'url'; url: string };
  description: string | null; createdAt: string;
}

export type WorkerKind = 'github-actions' | 'local' | 'self-hosted' | 'browser';
export interface WorkerRecord {
  id: string; kind: WorkerKind; label: string; runId: string | null; status: 'online' | 'stopping' | 'offline';
  startedAt: string; heartbeatAt: string; endedAt: string | null;
  session: { maxMs: number | null; source: 'documentation' | 'configured' | 'unknown'; plannedStopAt: string | null };
  metrics: { cpuCount: number | null; loadAvg1: number | null; memTotal: number | null; memFree: number | null; diskTotal: number | null; diskFree: number | null; gpu: string | null; netRxBytes: number | null; netTxBytes: number | null; measuredAt: string } | null;
  links: { runUrl: string | null };
  activeTasks: number;
}

export interface UsageRow {
  id: string; day: string; providerId: string; model: string;
  requests: number; failed: number; rateLimited: number;
  inputTokens: number; outputTokens: number; cachedTokens: number; reasoningTokens: number;
  /** Anfragen pro UTC-Stunde ("00"–"23") für rollierende 24-h-Fenster und Prognosen. */
  hourly: Record<string, number>;
  lastAt: string | null;
  live: RateLimitSnapshot | null;
  blockedUntil: string | null;
}

export interface RateLimitSnapshot {
  at: string;
  limitRequests: number | null; remainingRequests: number | null; resetRequestsAt: string | null;
  limitTokens: number | null; remainingTokens: number | null; resetTokensAt: string | null;
  window: 'minute' | 'day' | 'unknown';
}

export const nowIso = () => new Date().toISOString();
export const emptyStats = (): RunStats => ({ events: 0, toolCalls: 0, filesRead: 0, filesChanged: 0, inputTokens: 0, outputTokens: 0, modelCalls: 0, subagents: 0, checkpoints: 0 });
export const modelKey = (providerId: string, model: string) => `${providerId}::${model}`;
/** Firestore-Dokument-ID für einen Modellschlüssel (Schrägstriche sind in IDs nicht erlaubt). */
export const modelDocId = (key: string) => key.replace(/\//g, '|');
export function parseModelKey(key: string): { providerId: string; model: string } | null {
  const index = key.indexOf('::');
  if (index <= 0) return null;
  return { providerId: key.slice(0, index), model: key.slice(index + 2) };
}
