/**
 * Intelligent Model Compatibility Engine.
 *
 * Jedes Modell erhält ein Fähigkeitsprofil aus nachvollziehbaren Quellen:
 *  - declared:  vom Anbieter/Katalog gemeldete Fähigkeiten (Tool Calling, Vision, JSON, Kontextfenster)
 *  - measured:  eigene Messungen (Erfolgsquote laut Verbrauchsbuch, Latenz des Verbindungstests, Ressourcenstatus)
 *  - estimated: Heuristik (Qualitätsstufe aus dem Modellnamen) – wird ausdrücklich so gekennzeichnet
 *  - unknown:   keine Datengrundlage
 * Die Bewertung richtet sich nach der konkreten Aufgabe (TaskRequirements), nicht nach der Modellgröße.
 */
import type { GuardDecision } from '../resources/manager';
import type { CompatRating, DataQuality, ModeId, ModelRecord, SwitchProposal, UsageRow } from '../types';

export type Dimension = 'coding' | 'reasoning' | 'toolCalling' | 'structuredOutput' | 'contextWindow' | 'vision' | 'documentAnalysis' | 'webResearch' | 'speed' | 'reliability' | 'availability' | 'cost' | 'freeQuota';
export const DIMENSIONS: Dimension[] = ['coding', 'reasoning', 'toolCalling', 'structuredOutput', 'contextWindow', 'vision', 'documentAnalysis', 'webResearch', 'speed', 'reliability', 'availability', 'cost', 'freeQuota'];
export const DIMENSION_LABEL: Record<Dimension, string> = {
  coding: 'Coding', reasoning: 'Reasoning', toolCalling: 'Tool Calling', structuredOutput: 'Structured Output', contextWindow: 'Kontextfenster', vision: 'Bildverständnis',
  documentAnalysis: 'Dokumentenanalyse', webResearch: 'Web-Recherche', speed: 'Geschwindigkeit', reliability: 'Zuverlässigkeit', availability: 'Verfügbarkeit', cost: 'Kosten', freeQuota: 'Kostenloses Kontingent',
};

export type ScoreSource = 'declared' | 'measured' | 'estimated' | 'unknown';
export interface DimensionScore { value: number | null; source: ScoreSource; note: string }
export interface CapabilityProfile {
  modelKey: string;
  label: string;
  providerId: string;
  dims: Record<Dimension, DimensionScore>;
  contextWindow: number | null;
  toolCalling: boolean;
}

export interface ProfileInputs {
  /** Verbrauchsbuch der letzten Tage für dieses Modell (Erfolgsquote). */
  usage?: UsageRow[];
  /** Ergebnis des Resource Gates (Verfügbarkeit, Restkontingent). */
  decision?: GuardDecision | null;
}

const tierValue = (tier: number) => Math.max(0, Math.min(1, (tier - 1) / 4));
const round = (value: number) => Math.round(value * 100) / 100;

export function buildProfile(model: ModelRecord, inputs: ProfileInputs = {}): CapabilityProfile {
  const caps = new Set(model.capabilities);
  const quality = tierValue(model.qualityTier);
  const ctx = model.contextWindow;
  const ctxValue = ctx == null ? null : round(Math.max(0, Math.min(1, Math.log2(Math.max(ctx, 4096) / 4096) / Math.log2(262_144 / 4096))));
  const tools = caps.has('tools');
  const dims = {} as Record<Dimension, DimensionScore>;
  dims.toolCalling = { value: tools ? 1 : 0, source: 'declared', note: tools ? 'Tool Calling laut Anbieter/Modellliste' : 'kein Tool Calling gemeldet' };
  dims.structuredOutput = caps.has('json') ? { value: 1, source: 'declared', note: 'JSON-Modus gemeldet' } : tools ? { value: 0.7, source: 'estimated', note: 'strukturierte Ausgabe über Tool-Aufrufe' } : { value: null, source: 'unknown', note: 'nicht gemeldet' };
  dims.contextWindow = ctx == null ? { value: null, source: 'unknown', note: 'Kontextfenster unbekannt' } : { value: ctxValue, source: 'declared', note: `${ctx.toLocaleString('de-DE')} Tokens` };
  dims.vision = { value: caps.has('vision') ? 1 : 0, source: 'declared', note: caps.has('vision') ? 'Bildeingabe gemeldet' : 'keine Bildeingabe gemeldet' };
  dims.coding = { value: round(Math.min(1, quality + (caps.has('code') ? 0.15 : 0))), source: caps.has('code') ? 'declared' : 'estimated', note: caps.has('code') ? `Code-Modell, Stufe ${model.qualityTier}` : `Qualitätsstufe ${model.qualityTier} (heuristisch)` };
  dims.reasoning = { value: round(Math.min(1, quality + (caps.has('reasoning') ? 0.15 : 0))), source: caps.has('reasoning') ? 'declared' : 'estimated', note: caps.has('reasoning') ? `Reasoning-Modell, Stufe ${model.qualityTier}` : `Qualitätsstufe ${model.qualityTier} (heuristisch)` };
  dims.documentAnalysis = { value: round(ctxValue == null ? quality * 0.7 : quality * 0.5 + ctxValue * 0.5), source: 'estimated', note: 'aus Qualitätsstufe und Kontextfenster' };
  dims.webResearch = { value: tools ? round(quality * 0.6 + (ctxValue ?? 0.3) * 0.4) : 0, source: tools ? 'estimated' : 'declared', note: tools ? 'über Agentix-Suchwerkzeuge (benötigt Tool Calling)' : 'ohne Tool Calling keine Werkzeug-Recherche' };
  const latency = model.lastTest?.latencyMs;
  dims.speed = latency != null ? { value: round(Math.max(0, Math.min(1, 1 - latency / 20_000))), source: 'measured', note: `Verbindungstest ${Math.round(latency)} ms` } : { value: tierValue(model.speedTier), source: 'estimated', note: `Geschwindigkeitsstufe ${model.speedTier} (heuristisch)` };
  const totals = (inputs.usage ?? []).reduce((acc, row) => ({ requests: acc.requests + row.requests, failed: acc.failed + row.failed + row.rateLimited }), { requests: 0, failed: 0 });
  if (totals.requests >= 5) dims.reliability = { value: round(Math.max(0, 1 - totals.failed / totals.requests)), source: 'measured', note: `${totals.requests - totals.failed}/${totals.requests} Aufrufe erfolgreich (Verbrauchsbuch)` };
  else if (model.lastTest) dims.reliability = { value: model.lastTest.ok ? 0.7 : 0.2, source: 'measured', note: `letzter Verbindungstest ${model.lastTest.ok ? 'erfolgreich' : 'fehlgeschlagen'}` };
  else dims.reliability = { value: null, source: 'unknown', note: 'noch keine Messwerte' };
  const decision = inputs.decision;
  if (decision) {
    const level = decision.allowed ? decision.level : 'blocked';
    dims.availability = { value: level === 'ok' ? 1 : level === 'warn' ? 0.7 : level === 'critical' ? 0.4 : 0, source: 'measured', note: decision.allowed ? (decision.reasons[0] ?? 'verfügbar') : decision.reasons[0] ?? 'blockiert' };
    const ratios = decision.snapshots.filter((snapshot) => snapshot.ratio != null && snapshot.quality !== 'UNKNOWN');
    if (ratios.length) {
      const worst = ratios.reduce((a, b) => ((a.ratio ?? 0) >= (b.ratio ?? 0) ? a : b));
      dims.freeQuota = { value: round(Math.max(0, 1 - (worst.ratio ?? 0))), source: worst.quality === 'PROVIDER_CONFIRMED' || worst.quality === 'DIRECTLY_MEASURED' ? 'measured' : 'estimated', note: `${worst.label}: ${worst.remaining ?? '?'} von ${worst.limit ?? '?'} übrig (${worst.quality})` };
    } else dims.freeQuota = { value: null, source: 'unknown', note: 'Restkontingent UNKNOWN' };
  } else {
    dims.availability = { value: null, source: 'unknown', note: 'nicht geprüft' };
    dims.freeQuota = { value: null, source: 'unknown', note: 'Restkontingent UNKNOWN' };
  }
  const costValue = model.costClass === 'free' || model.costClass === 'local' ? 1 : model.costClass === 'free-tier' ? 0.8 : model.costClass === 'unknown' ? 0.3 : 0;
  dims.cost = { value: costValue, source: model.costClass === 'unknown' ? 'unknown' : 'declared', note: { free: 'kostenlos', local: 'eigene Rechenzeit (Runner)', 'free-tier': 'kostenloses Kontingent', unknown: 'Kosten unbekannt – nur mit bestätigtem kostenlosem Zugang', paid: 'kostenpflichtig' }[model.costClass] };
  return { modelKey: model.id, label: model.label, providerId: model.providerId, dims, contextWindow: ctx, toolCalling: tools };
}

// ───────────────────────────── Anforderungen ─────────────────────────────

export type TaskKind = 'coding' | 'research' | 'documents' | 'architecture' | 'planning' | 'general';
export interface TaskRequirements {
  kind: TaskKind;
  /** Werkzeuge, die der Agent für die offene Arbeit braucht. */
  tools: string[];
  needsToolCalling: boolean;
  needsStructuredOutput: boolean;
  needsVision: boolean;
  /** Mindestkontext: Handoff-Paket + Werkzeugschemas + Antwortreserve. */
  minContextTokens: number;
  /** Kontext, mit dem ohne Verdichtung weitergearbeitet werden kann. */
  preferredContextTokens: number;
  /** Mindestniveau je Dimension (0–1), abgeleitet aus Aufgabe und Modi. */
  minimum: Partial<Record<Dimension, number>>;
  /** Gewichtung für die Rangfolge. */
  weights: Partial<Record<Dimension, number>>;
  summary: string;
}

export function deriveRequirements(input: { modes: ModeId[]; tools: string[]; taskText: string; historyTokens: number; handoffTokens: number; toolSchemaTokens: number; needsVision?: boolean }): TaskRequirements {
  const text = input.taskText.toLowerCase();
  const modes = new Set(input.modes);
  const has = (...names: string[]) => names.some((name) => input.tools.includes(name));
  let kind: TaskKind = 'general';
  if (modes.has('coding') || modes.has('debugging') || /\b(code|bug|test|refactor|implement|programm|funktion|klasse|build)\w*/.test(text) || has('edit_file', 'run_command', 'git_commit')) kind = 'coding';
  if (modes.has('deep-research') || modes.has('web-research') || /recherch|research|quellen/.test(text)) kind = 'research';
  if (modes.has('document-analysis')) kind = 'documents';
  if (modes.has('architecture-review')) kind = 'architecture';
  if (modes.has('planning') && kind === 'general') kind = 'planning';
  const minimum: Partial<Record<Dimension, number>> = { toolCalling: 1 };
  const weights: Partial<Record<Dimension, number>> = { toolCalling: 2, reliability: 1.5, availability: 2, freeQuota: 1, cost: 1, speed: 0.5, contextWindow: 1 };
  const strict = modes.has('think-harder') || kind === 'architecture';
  if (kind === 'coding') { minimum.coding = strict ? 0.75 : 0.5; weights.coding = 3; weights.reasoning = 1.5; weights.structuredOutput = 1; }
  else if (kind === 'research') { minimum.webResearch = 0.3; weights.webResearch = 3; weights.reasoning = 1.5; weights.documentAnalysis = 1; }
  else if (kind === 'documents') { minimum.documentAnalysis = 0.4; weights.documentAnalysis = 3; weights.contextWindow = 2.5; }
  else if (kind === 'architecture') { minimum.reasoning = 0.75; weights.reasoning = 3; weights.coding = 1.5; }
  else { minimum.reasoning = strict ? 0.75 : 0.25; weights.reasoning = 2; weights.coding = 1; }
  // Agentix übergibt Bilder bisher als Dateien/Werkzeugergebnisse, nicht als Modelleingabe; Vision ist nur Pflicht, wenn ausdrücklich verlangt.
  const needsVision = input.needsVision ?? false;
  const minContextTokens = Math.max(6000, input.handoffTokens + input.toolSchemaTokens + 2500);
  const preferredContextTokens = Math.max(minContextTokens, input.historyTokens + input.toolSchemaTokens + 2500);
  return {
    kind, tools: input.tools, needsToolCalling: true, needsStructuredOutput: input.tools.length > 0, needsVision, minContextTokens, preferredContextTokens, minimum, weights,
    summary: `${({ coding: 'Coding', research: 'Recherche', documents: 'Dokumentenanalyse', architecture: 'Architektur', planning: 'Planung', general: 'Allgemein' } as const)[kind]}-Aufgabe · Tool Calling (${input.tools.length} Werkzeuge) · Kontext ≥ ${minContextTokens.toLocaleString('de-DE')} Tokens`,
  };
}

// ───────────────────────────── Matching ─────────────────────────────

export interface CompatAssessment {
  modelKey: string;
  label: string;
  providerId: string;
  rating: CompatRating;
  score: number;
  blockers: string[];
  warnings: string[];
  reasons: string[];
  needsCompaction: boolean;
  profile: CapabilityProfile;
}

/**
 * Bewertet ein Ersatzmodell für eine konkrete Aufgabe und vergleicht es mit dem bisherigen Modell.
 * - unsuitable: harte Anforderung verletzt (Tool Calling, Mindestkontext, Kosten, Verfügbarkeit) → nie automatisch
 * - limited:    alle harten Anforderungen erfüllt, aber ein Aufgaben-Mindestniveau unterschritten → nur mit Zustimmung
 * - mostly:     geeignet, mit Einschränkungen (Verdichtung nötig, schwächer als bisher, unbekannte Werte)
 * - full:       erfüllt alle Anforderungen ohne Einschränkung
 */
export function assessCompatibility(requirements: TaskRequirements, candidate: CapabilityProfile, previous: CapabilityProfile | null, options: { costAllowed: boolean; costReason?: string | null }): CompatAssessment {
  const blockers: string[] = []; const warnings: string[] = []; const reasons: string[] = [];
  const d = candidate.dims;
  if (!options.costAllowed) blockers.push(options.costReason ?? 'Kostenpolitik: nicht als kostenlos bestätigt.');
  if (requirements.needsToolCalling && !candidate.toolCalling) blockers.push('Kein Tool Calling – die benötigten Werkzeuge wären nicht nutzbar.');
  if (requirements.needsVision && d.vision.value === 0) blockers.push('Keine Bildeingabe.');
  if (candidate.contextWindow != null && candidate.contextWindow < requirements.minContextTokens) blockers.push(`Kontextfenster ${candidate.contextWindow.toLocaleString('de-DE')} < Mindestbedarf ${requirements.minContextTokens.toLocaleString('de-DE')} Tokens (Übergabepaket + Werkzeuge).`);
  if (d.availability.value === 0) blockers.push(`Nicht verfügbar: ${d.availability.note}`);
  let needsCompaction = false;
  if (candidate.contextWindow == null) warnings.push('Kontextfenster unbekannt – Übergabepaket wird konservativ gekürzt.');
  else if (candidate.contextWindow < requirements.preferredContextTokens) { needsCompaction = true; warnings.push(`Kleineres Kontextfenster (${candidate.contextWindow.toLocaleString('de-DE')}) – Verlauf wird verdichtet, Arbeit läuft über das Übergabepaket weiter.`); }
  const belowMinimum: string[] = [];
  for (const [dimension, minimum] of Object.entries(requirements.minimum) as Array<[Dimension, number]>) {
    if (dimension === 'toolCalling') continue;
    const value = d[dimension].value;
    if (value == null) warnings.push(`${DIMENSION_LABEL[dimension]}: unbekannt.`);
    else if (value + 1e-9 < minimum) belowMinimum.push(`${DIMENSION_LABEL[dimension]} ${Math.round(value * 100)} % < benötigt ${Math.round(minimum * 100)} % (${d[dimension].note})`);
  }
  if (previous) {
    for (const dimension of ['coding', 'reasoning', 'contextWindow'] as Dimension[]) {
      const before = previous.dims[dimension].value; const after = d[dimension].value;
      if (before != null && after != null && before - after > 0.25 && (requirements.weights[dimension] ?? 0) >= 1) warnings.push(`${DIMENSION_LABEL[dimension]} schwächer als ${previous.label} (${Math.round(after * 100)} % statt ${Math.round(before * 100)} %).`);
    }
  }
  if (d.reliability.value != null && d.reliability.value < 0.5) warnings.push(`Geringe gemessene Zuverlässigkeit: ${d.reliability.note}.`);
  if (d.availability.value != null && d.availability.value < 1 && d.availability.value > 0) warnings.push(`Kontingent: ${d.availability.note}`);
  // Gewichtete Punktzahl (unbekannte Werte zählen neutral mit 0,5)
  let total = 0; let weightSum = 0;
  for (const [dimension, weight] of Object.entries(requirements.weights) as Array<[Dimension, number]>) {
    const value = d[dimension].value ?? 0.5;
    total += value * weight; weightSum += weight;
  }
  let score = weightSum ? Math.round((total / weightSum) * 100) : 0;
  if (needsCompaction) score -= 5;
  if (blockers.length) score = 0;
  let rating: CompatRating;
  if (blockers.length) rating = 'unsuitable';
  else if (belowMinimum.length) { rating = 'limited'; warnings.unshift(...belowMinimum); }
  else if (warnings.length) rating = 'mostly';
  else rating = 'full';
  if (candidate.toolCalling) reasons.push('Tool Calling vorhanden');
  if (candidate.contextWindow) reasons.push(`Kontext ${candidate.contextWindow.toLocaleString('de-DE')}`);
  reasons.push(d.cost.note);
  if (d.freeQuota.value != null) reasons.push(d.freeQuota.note);
  return { modelKey: candidate.modelKey, label: candidate.label, providerId: candidate.providerId, rating, score: Math.max(0, score), blockers, warnings, reasons, needsCompaction, profile: candidate };
}

export const RATING_LABEL: Record<CompatRating, string> = { full: 'Vollständig geeignet', mostly: 'Weitgehend geeignet', limited: 'Eingeschränkt geeignet', unsuitable: 'Nicht geeignet' };
const RATING_ORDER: Record<CompatRating, number> = { full: 0, mostly: 1, limited: 2, unsuitable: 3 };

export function rankAssessments(assessments: CompatAssessment[]) {
  return [...assessments].sort((a, b) => RATING_ORDER[a.rating] - RATING_ORDER[b.rating] || b.score - a.score);
}

/** Darf ein Modell ohne Rückfrage übernehmen? Nur „vollständig“ oder „weitgehend“ geeignet. */
export const autoEligible = (rating: CompatRating) => rating === 'full' || rating === 'mostly';

export function toProposal(assessment: CompatAssessment): SwitchProposal {
  const quota = assessment.profile.dims.freeQuota;
  const quality: DataQuality = quota.source === 'measured' ? 'DIRECTLY_MEASURED' : quota.source === 'estimated' ? 'LOCALLY_ESTIMATED' : 'UNKNOWN';
  return {
    modelKey: assessment.modelKey, label: assessment.label, providerId: assessment.providerId, rating: assessment.rating, score: assessment.score,
    reasons: assessment.reasons.slice(0, 6), blockers: assessment.blockers.slice(0, 6), warnings: assessment.warnings.slice(0, 6),
    contextWindow: assessment.profile.contextWindow,
    remaining: quota.value == null ? null : { text: quota.note, quality },
  };
}
