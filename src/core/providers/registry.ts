import type { CostClass } from '../types';

export interface DocumentedLimit {
  metric: 'requests' | 'input-tokens-per-request' | 'output-tokens-per-request' | 'tokens';
  window: 'minute' | 'day' | 'month' | 'request';
  value: number;
  scope: 'model' | 'account';
  tier?: string;
  note?: string;
}

export interface ProviderTemplate {
  id: string;
  label: string;
  kind: 'openai' | 'gemini';
  baseUrl: string;
  keyRequired: boolean;
  keyLabel: string;
  keyUrl: string | null;
  signupUrl: string | null;
  docsUrl: string;
  defaultCostClass: CostClass;
  /** Kostenlose Nutzung erfordert, dass der Nutzer bestätigt, keine Zahlungsmethode/Paid-Opt-in zu haben. */
  freeRequiresConfirmation: boolean;
  freeTierSummary: string;
  limits: DocumentedLimit[];
  limitsVerifiedAt: string | null;
  sources: Array<{ label: string; url: string }>;
  /** Rücksetzzeitpunkt der Tageslimits, wenn offiziell belegt. */
  dailyResetTimeZone: string | null;
  /** Direkter Aufruf aus dem Browser (CORS) – 'unknown' wird beim Test ermittelt. */
  browserCors: boolean | 'unknown';
  runnerSecret: string;
  modelsEndpoint: boolean;
  statusEndpoint: 'openrouter-key' | null;
  suggestedModels: string[];
  notes: string[];
  /** Im Runner ohne Zusatzschlüssel nutzbar (z. B. GitHub Models mit GITHUB_TOKEN). */
  runnerBuiltin: boolean;
  local: boolean;
}

const VERIFIED = '2026-11-30';

export const PROVIDER_TEMPLATES: ProviderTemplate[] = [
  {
    id: 'github-models', label: 'GitHub Models', kind: 'openai', baseUrl: 'https://models.github.ai/inference',
    keyRequired: true, keyLabel: 'GitHub-Token mit Berechtigung „Models: read“', keyUrl: 'https://github.com/settings/personal-access-tokens/new', signupUrl: 'https://github.com/signup',
    docsUrl: 'https://docs.github.com/en/github-models/use-github-models/prototyping-with-ai-models',
    defaultCostClass: 'free-tier', freeRequiresConfirmation: true,
    freeTierSummary: 'Kostenlose, ratenbegrenzte Nutzung für jedes GitHub-Konto. Kosten entstehen nur bei aktivem Paid-Opt-in.',
    limits: [
      { metric: 'requests', window: 'minute', value: 15, scope: 'model', tier: 'low', note: 'Copilot Free' },
      { metric: 'requests', window: 'day', value: 150, scope: 'model', tier: 'low', note: 'Copilot Free' },
      { metric: 'requests', window: 'minute', value: 10, scope: 'model', tier: 'high', note: 'Copilot Free' },
      { metric: 'requests', window: 'day', value: 50, scope: 'model', tier: 'high', note: 'Copilot Free' },
      { metric: 'input-tokens-per-request', window: 'request', value: 8000, scope: 'model', note: 'Copilot Free' },
      { metric: 'output-tokens-per-request', window: 'request', value: 4000, scope: 'model', note: 'Copilot Free' },
    ],
    limitsVerifiedAt: VERIFIED,
    sources: [{ label: 'GitHub Docs – Prototyping with AI models', url: 'https://docs.github.com/en/github-models/use-github-models/prototyping-with-ai-models' }],
    dailyResetTimeZone: null, browserCors: 'unknown', runnerSecret: 'GITHUB_TOKEN', modelsEndpoint: true, statusEndpoint: null,
    suggestedModels: ['openai/gpt-4.1-mini', 'openai/gpt-4.1', 'meta/llama-3.3-70b-instruct', 'mistral-ai/mistral-small-2503', 'deepseek/deepseek-v3-0324'],
    notes: ['Im GitHub-Actions-Runner ohne zusätzlichen Schlüssel über GITHUB_TOKEN (permissions: models: read) nutzbar.', 'Kleine Kontextgrenzen im Free-Tier (8 000 Input-Tokens pro Anfrage).'],
    runnerBuiltin: true, local: false,
  },
  {
    id: 'openrouter', label: 'OpenRouter (:free-Modelle)', kind: 'openai', baseUrl: 'https://openrouter.ai/api/v1',
    keyRequired: true, keyLabel: 'OpenRouter API-Key', keyUrl: 'https://openrouter.ai/settings/keys', signupUrl: 'https://openrouter.ai/',
    docsUrl: 'https://openrouter.ai/docs/api/reference/limits',
    defaultCostClass: 'paid', freeRequiresConfirmation: false,
    freeTierSummary: 'Nur Modelle mit Suffix „:free“ sind kostenlos. Ohne gekauftes Guthaben 50 Anfragen pro Tag.',
    limits: [
      { metric: 'requests', window: 'minute', value: 20, scope: 'account', note: ':free-Modelle' },
      { metric: 'requests', window: 'day', value: 50, scope: 'account', note: ':free-Modelle, ohne ≥10 $ Guthabenkauf (sonst 1 000)' },
    ],
    limitsVerifiedAt: VERIFIED,
    sources: [{ label: 'OpenRouter Help Center – Free usage limits', url: 'https://openrouter.zendesk.com/hc/en-us/articles/39501163636379' }],
    dailyResetTimeZone: null, browserCors: true, runnerSecret: 'OPENROUTER_API_KEY', modelsEndpoint: true, statusEndpoint: 'openrouter-key',
    suggestedModels: ['openrouter/free'], notes: ['Kostenpflichtige Modell-IDs werden in FREE_ONLY immer blockiert.'],
    runnerBuiltin: false, local: false,
  },
  {
    id: 'gemini', label: 'Google AI Studio · Gemini', kind: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    keyRequired: true, keyLabel: 'Gemini API-Key', keyUrl: 'https://aistudio.google.com/apikey', signupUrl: 'https://aistudio.google.com/',
    docsUrl: 'https://ai.google.dev/gemini-api/docs/rate-limits',
    defaultCostClass: 'free-tier', freeRequiresConfirmation: true,
    freeTierSummary: 'Free-Tier ohne Abrechnung. Limits sind projektabhängig und nur in AI Studio sichtbar. Im Free-Tier können Inhalte zur Produktverbesserung genutzt werden.',
    limits: [], limitsVerifiedAt: VERIFIED,
    sources: [{ label: 'Gemini API – Rate limits', url: 'https://ai.google.dev/gemini-api/docs/rate-limits' }],
    dailyResetTimeZone: null, browserCors: true, runnerSecret: 'GEMINI_API_KEY', modelsEndpoint: true, statusEndpoint: null,
    suggestedModels: ['gemini-2.5-flash', 'gemini-2.5-flash-lite'],
    notes: ['Nur kostenlos, solange im Google-Cloud-Projekt des Schlüssels keine Abrechnung aktiviert ist.'],
    runnerBuiltin: false, local: false,
  },
  {
    id: 'groq', label: 'Groq', kind: 'openai', baseUrl: 'https://api.groq.com/openai/v1',
    keyRequired: true, keyLabel: 'Groq API-Key', keyUrl: 'https://console.groq.com/keys', signupUrl: 'https://console.groq.com/',
    docsUrl: 'https://console.groq.com/docs/rate-limits',
    defaultCostClass: 'free-tier', freeRequiresConfirmation: true,
    freeTierSummary: 'Free-Plan ohne Karte, Limits pro Modell und Organisation (live über Rate-Limit-Header).',
    limits: [], limitsVerifiedAt: VERIFIED,
    sources: [{ label: 'Groq – Rate limits', url: 'https://console.groq.com/docs/rate-limits' }],
    dailyResetTimeZone: null, browserCors: 'unknown', runnerSecret: 'GROQ_API_KEY', modelsEndpoint: true, statusEndpoint: null,
    suggestedModels: ['openai/gpt-oss-120b', 'llama-3.3-70b-versatile'], notes: ['Mit hinterlegter Zahlungsmethode wechselt das Konto in den kostenpflichtigen Developer-Tarif.'],
    runnerBuiltin: false, local: false,
  },
  {
    id: 'mistral', label: 'Mistral (Experiment-Plan)', kind: 'openai', baseUrl: 'https://api.mistral.ai/v1',
    keyRequired: true, keyLabel: 'Mistral API-Key', keyUrl: 'https://console.mistral.ai/api-keys', signupUrl: 'https://console.mistral.ai/',
    docsUrl: 'https://docs.mistral.ai/deployment/laplateforme/tier/',
    defaultCostClass: 'free-tier', freeRequiresConfirmation: true,
    freeTierSummary: 'Kostenloser „Experiment“-Plan mit Telefonverifizierung; Limits im Konto sichtbar.',
    limits: [], limitsVerifiedAt: null, sources: [{ label: 'Mistral – Tiers', url: 'https://docs.mistral.ai/deployment/laplateforme/tier/' }],
    dailyResetTimeZone: null, browserCors: 'unknown', runnerSecret: 'MISTRAL_API_KEY', modelsEndpoint: true, statusEndpoint: null,
    suggestedModels: ['mistral-small-latest'], notes: ['Limits nicht offiziell verifiziert → UNKNOWN.'], runnerBuiltin: false, local: false,
  },
  {
    id: 'huggingface', label: 'Hugging Face Inference Providers', kind: 'openai', baseUrl: 'https://router.huggingface.co/v1',
    keyRequired: true, keyLabel: 'Hugging Face Token (Inference)', keyUrl: 'https://huggingface.co/settings/tokens', signupUrl: 'https://huggingface.co/join',
    docsUrl: 'https://huggingface.co/docs/inference-providers/pricing',
    defaultCostClass: 'free-tier', freeRequiresConfirmation: true,
    freeTierSummary: 'Kleines monatliches Gratisguthaben; danach nur mit Zahlungsmethode.',
    limits: [], limitsVerifiedAt: null, sources: [{ label: 'Hugging Face – Inference Providers pricing', url: 'https://huggingface.co/docs/inference-providers/pricing' }],
    dailyResetTimeZone: null, browserCors: 'unknown', runnerSecret: 'HF_TOKEN', modelsEndpoint: true, statusEndpoint: null,
    suggestedModels: [], notes: [], runnerBuiltin: false, local: false,
  },
  {
    id: 'ollama-cloud', label: 'Ollama Cloud', kind: 'openai', baseUrl: 'https://ollama.com/v1',
    keyRequired: true, keyLabel: 'Ollama API-Key', keyUrl: 'https://ollama.com/settings/keys', signupUrl: 'https://ollama.com/signup',
    docsUrl: 'https://docs.ollama.com/cloud',
    defaultCostClass: 'free-tier', freeRequiresConfirmation: true,
    freeTierSummary: 'Free-Plan für leichte Nutzung; konkrete Limits nicht veröffentlicht.',
    limits: [], limitsVerifiedAt: null, sources: [{ label: 'Ollama – Pricing', url: 'https://ollama.com/pricing' }],
    dailyResetTimeZone: null, browserCors: 'unknown', runnerSecret: 'OLLAMA_API_KEY', modelsEndpoint: true, statusEndpoint: null,
    suggestedModels: [], notes: ['Limits UNKNOWN.'], runnerBuiltin: false, local: false,
  },
  {
    id: 'ollama-runner', label: 'Ollama im Cloud-Runner (CPU)', kind: 'openai', baseUrl: 'http://127.0.0.1:11434/v1',
    keyRequired: false, keyLabel: '', keyUrl: null, signupUrl: null, docsUrl: 'https://github.com/ollama/ollama/blob/main/docs/openai.md',
    defaultCostClass: 'local', freeRequiresConfirmation: false,
    freeTierSummary: 'Läuft im GitHub-Actions-Runner auf der CPU. Keine API-Limits, aber langsam und durch 16 GB RAM begrenzt.',
    limits: [], limitsVerifiedAt: VERIFIED, sources: [{ label: 'GitHub-hosted runners – Hardware', url: 'https://docs.github.com/en/actions/reference/runners/github-hosted-runners' }],
    dailyResetTimeZone: null, browserCors: false, runnerSecret: '', modelsEndpoint: true, statusEndpoint: null,
    suggestedModels: ['qwen2.5-coder:7b', 'qwen3:4b', 'llama3.2:3b'], notes: ['Modellgewichte werden im Actions-Cache (max. 10 GB pro Repo) gehalten.'], runnerBuiltin: true, local: true,
  },
  {
    id: 'ollama-local', label: 'Ollama auf eigenem PC (optional)', kind: 'openai', baseUrl: 'http://127.0.0.1:11434/v1',
    keyRequired: false, keyLabel: '', keyUrl: null, signupUrl: null, docsUrl: 'https://ollama.com/download',
    defaultCostClass: 'local', freeRequiresConfirmation: false, freeTierSummary: 'Lokale Inferenz auf eigener Hardware.',
    limits: [], limitsVerifiedAt: null, sources: [], dailyResetTimeZone: null, browserCors: 'unknown', runnerSecret: '', modelsEndpoint: true, statusEndpoint: null,
    suggestedModels: [], notes: ['Nur verfügbar, wenn der optionale lokale Worker läuft.'], runnerBuiltin: false, local: true,
  },
  ...(['openai', 'deepseek', 'kimi', 'together', 'cerebras'] as const).map((id): ProviderTemplate => ({
    id,
    label: ({ openai: 'OpenAI', deepseek: 'DeepSeek', kimi: 'Kimi / Moonshot', together: 'Together AI', cerebras: 'Cerebras' })[id],
    kind: 'openai',
    baseUrl: ({ openai: 'https://api.openai.com/v1', deepseek: 'https://api.deepseek.com', kimi: 'https://api.moonshot.ai/v1', together: 'https://api.together.xyz/v1', cerebras: 'https://api.cerebras.ai/v1' })[id],
    keyRequired: true, keyLabel: 'API-Key', keyUrl: null, signupUrl: null,
    docsUrl: ({ openai: 'https://platform.openai.com/docs/pricing', deepseek: 'https://api-docs.deepseek.com/quick_start/pricing', kimi: 'https://platform.moonshot.ai/docs/pricing', together: 'https://www.together.ai/pricing', cerebras: 'https://inference-docs.cerebras.ai/support/rate-limits' })[id],
    defaultCostClass: 'paid', freeRequiresConfirmation: false,
    freeTierSummary: id === 'cerebras' ? 'Free-Tier laut mehreren Quellen 2026 beendet; Starter-Guthaben erfordert Karte.' : 'Kostenpflichtige Abrechnung pro Token.',
    limits: [], limitsVerifiedAt: VERIFIED, sources: [], dailyResetTimeZone: null, browserCors: 'unknown', runnerSecret: `${id.toUpperCase()}_API_KEY`,
    modelsEndpoint: true, statusEndpoint: null, suggestedModels: [], notes: ['Im Zero-Cost-Modus vollständig blockiert.'], runnerBuiltin: false, local: false,
  })),
];

export const CUSTOM_TEMPLATE: ProviderTemplate = {
  id: 'custom', label: 'Eigener OpenAI-kompatibler Endpunkt', kind: 'openai', baseUrl: '', keyRequired: true, keyLabel: 'API-Key', keyUrl: null, signupUrl: null,
  docsUrl: 'https://platform.openai.com/docs/api-reference/chat', defaultCostClass: 'unknown', freeRequiresConfirmation: true,
  freeTierSummary: 'Kosten unbekannt – nur nutzbar, wenn du bestätigst, dass der Endpunkt kostenlos ist.', limits: [], limitsVerifiedAt: null, sources: [],
  dailyResetTimeZone: null, browserCors: 'unknown', runnerSecret: 'CUSTOM_API_KEY', modelsEndpoint: true, statusEndpoint: null, suggestedModels: [], notes: [], runnerBuiltin: false, local: false,
};

export function providerTemplate(id: string): ProviderTemplate | null {
  return PROVIDER_TEMPLATES.find((item) => item.id === id) ?? (id === 'custom' || id.startsWith('custom_') ? CUSTOM_TEMPLATE : null);
}

/** Kostenklasse eines konkreten Modells. */
export function modelCostClass(providerTemplateId: string, model: string, pricing?: { inputPerMTok: number | null; outputPerMTok: number | null } | null): CostClass {
  const template = providerTemplate(providerTemplateId);
  if (!template) return 'unknown';
  if (template.local) return 'local';
  if (template.id === 'openrouter') {
    if (model === 'openrouter/free' || model.endsWith(':free')) return 'free';
    if (pricing && pricing.inputPerMTok === 0 && pricing.outputPerMTok === 0) return 'free';
    return 'paid';
  }
  return template.defaultCostClass;
}

/** Prüft eine Basis-URL eines eigenen Endpunkts (nur öffentliche HTTPS-Ziele, keine Zugangsdaten in der URL). */
export function validateCustomBaseUrl(value: string): string {
  let url: URL;
  try { url = new URL(value.trim()); } catch { throw new Error('Die API-Basis-URL ist ungültig.'); }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  const isIp = /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(':');
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || isIp || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error('Eigene Provider benötigen eine öffentliche HTTPS-URL ohne Zugangsdaten, Query oder IP-Adresse.');
  }
  return url.toString().replace(/\/$/, '');
}
