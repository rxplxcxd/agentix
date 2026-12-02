/**
 * Budget für kostenpflichtige Modelle (z. B. OpenAI). Grundsätze: standardmäßig aus, nur mit festem Höchstbetrag,
 * keine automatische Aufladung, nie als automatischer Ersatz. Kosten berechnet Agentix aus den vom Anbieter gemeldeten
 * Tokens × Listenpreis – das ist eine Schätzung, nicht die Rechnung des Anbieters.
 */
export interface Price { inputPerMTok: number; outputPerMTok: number }

/** OpenAI-Listenpreise in USD je 1 Mio. Tokens (Stand der Agentix-Daten: Juni 2026 – vor Nutzung auf openai.com/api/pricing prüfen). */
export const OPENAI_PRICES_CHECKED = '2026-06';
export const OPENAI_PRICES: Array<[RegExp, Price]> = [
  [/^gpt-5-nano/, { inputPerMTok: 0.05, outputPerMTok: 0.4 }],
  [/^gpt-5-mini/, { inputPerMTok: 0.25, outputPerMTok: 2 }],
  [/^gpt-5(\.\d+)?(-chat)?(-\d{4}|$)/, { inputPerMTok: 1.25, outputPerMTok: 10 }],
  [/^gpt-4\.1-nano/, { inputPerMTok: 0.1, outputPerMTok: 0.4 }],
  [/^gpt-4\.1-mini/, { inputPerMTok: 0.4, outputPerMTok: 1.6 }],
  [/^gpt-4\.1(-\d{4}|$)/, { inputPerMTok: 2, outputPerMTok: 8 }],
  [/^gpt-4o-mini(-\d{4}|$)/, { inputPerMTok: 0.15, outputPerMTok: 0.6 }],
  [/^gpt-4o(-\d{4}|$)/, { inputPerMTok: 2.5, outputPerMTok: 10 }],
  [/^o4-mini(-\d{4}|$)/, { inputPerMTok: 1.1, outputPerMTok: 4.4 }],
  [/^o3-mini(-\d{4}|$)/, { inputPerMTok: 1.1, outputPerMTok: 4.4 }],
  [/^o3(-\d{4}|$)/, { inputPerMTok: 2, outputPerMTok: 8 }],
];

/** Nur Text-Chatmodelle von OpenAI anbieten (keine Embeddings, Audio, Bilder, Realtime …). */
export function isOpenAIChatModel(id: string) {
  return /^(gpt-|o\d)/.test(id) && !/(embedding|tts|whisper|transcribe|audio|realtime|image|dall-e|search|moderation|instruct|computer-use|codex|deep-research|-pro\b)/.test(id);
}
/** OpenAI-Reasoning-Modelle: kein temperature, max_completion_tokens statt max_tokens. */
export const isOpenAIReasoning = (id: string) => /^(o\d|gpt-5)/.test(id) && !/-chat/.test(id);

export function priceFor(templateId: string, modelId: string, pricing?: { inputPerMTok: number | null; outputPerMTok: number | null } | null): Price | null {
  if (pricing?.inputPerMTok != null && pricing.outputPerMTok != null) return { inputPerMTok: pricing.inputPerMTok, outputPerMTok: pricing.outputPerMTok };
  if (templateId === 'openai') return OPENAI_PRICES.find(([pattern]) => pattern.test(modelId))?.[1] ?? null;
  return null;
}

/** Kosten in Euro aus gemeldeten Tokens (USD-Preise × Umrechnungskurs). */
export function costEur(usage: { inputTokens: number; outputTokens: number }, price: Price, usdToEur: number) {
  return ((usage.inputTokens * price.inputPerMTok + usage.outputTokens * price.outputPerMTok) / 1_000_000) * usdToEur;
}

export interface BudgetSettings { limitEur: number | null; usdToEur: number }
export const DEFAULT_BUDGET: BudgetSettings = { limitEur: null, usdToEur: 0.92 };
export interface BudgetDoc { spentEur?: number; since?: string; byRun?: Record<string, number> }

/** Darf ein kostenpflichtiger Aufruf starten? Schätzung der Höchstkosten des Aufrufs muss ins Restbudget passen. */
export function budgetAllows(settings: BudgetSettings, spentEur: number, worstCaseEur: number | null): { allowed: boolean; reason: string } {
  if (!settings.limitEur || settings.limitEur <= 0) return { allowed: false, reason: 'Kein Budget festgelegt – kostenpflichtige Aufrufe sind gesperrt.' };
  const left = settings.limitEur - spentEur;
  if (left <= 0) return { allowed: false, reason: `Budget von ${settings.limitEur.toFixed(2)} € erreicht – weitere kostenpflichtige Aufrufe sind gestoppt.` };
  if (worstCaseEur == null) return { allowed: false, reason: 'Preis des Modells unbekannt – Kosten nicht kontrollierbar, daher gesperrt.' };
  if (worstCaseEur > left) return { allowed: false, reason: `Dieser Aufruf könnte bis ${worstCaseEur.toFixed(3)} € kosten, übrig sind ${left.toFixed(3)} €.` };
  return { allowed: true, reason: `Restbudget ${left.toFixed(2)} €` };
}
