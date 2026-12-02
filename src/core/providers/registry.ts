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
  /** Direkter Aufruf aus dem Browser (CORS). Gemessen per Preflight in der CI (scripts/cors-probe.mjs, 01.12.2026); 'unknown' erkennt die App selbst. */
  browserCors: boolean | 'unknown';
  runnerSecret: string;
  modelsEndpoint: boolean;
  statusEndpoint: 'openrouter-key' | null;
  suggestedModels: string[];
  notes: string[];
  /** Im Runner ohne Zusatzschlüssel nutzbar (z. B. GitHub Models mit GITHUB_TOKEN). */
  runnerBuiltin: boolean;
  local: boolean;
  /** Platzhalter {account} in der Basis-URL (z. B. Cloudflare-Account-ID). */
  accountParam?: { label: string; placeholder: string; pattern: string; help: string } | null;
  /** Stand der Angaben: offiziell bestätigt, nur Drittquellen, unbekannt. */
  evidence?: 'official' | 'third-party' | 'conflicting' | 'unknown';
  /** Tageslimit gilt für das ganze Konto (alle kostenlosen Modelle), nicht je Modell. */
  accountWideDailyLimit?: boolean;
  /** Dienst eingestellt – wird nie aufgerufen und nur zur Erklärung angezeigt. */
  retired?: { at: string; source: string } | null;
}

const VERIFIED = '2026-11-30';

export const PROVIDER_TEMPLATES: ProviderTemplate[] = [
  {
    id: 'github-models', label: 'GitHub Models (eingestellt)', kind: 'openai', baseUrl: 'https://models.github.ai/inference',
    keyRequired: true, keyLabel: 'GitHub-Token', keyUrl: null, signupUrl: null,
    docsUrl: 'https://github.blog/changelog/2026-07-30-github-models-is-now-retired/',
    defaultCostClass: 'unknown', freeRequiresConfirmation: true,
    freeTierSummary: 'GitHub hat GitHub Models am 30.07.2026 eingestellt (Katalog, Inferenz-API und Playground). Eine CI-Prüfung am 01.12.2026 bestätigt: die Endpunkte liefern keine Modellantworten mehr.',
    limits: [], limitsVerifiedAt: '2026-12-01',
    sources: [{ label: 'GitHub Changelog – GitHub Models is now retired', url: 'https://github.blog/changelog/2026-07-30-github-models-is-now-retired/' }],
    dailyResetTimeZone: null, browserCors: false, runnerSecret: 'GITHUB_TOKEN', modelsEndpoint: false, statusEndpoint: null,
    suggestedModels: [], notes: ['Nicht mehr nutzbar.'], runnerBuiltin: false, local: false,
    retired: { at: '2026-07-30', source: 'https://github.blog/changelog/2026-07-30-github-models-is-now-retired/' },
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
    runnerBuiltin: false, local: false, accountWideDailyLimit: true,
  },
  {
    id: 'gemini', label: 'Google AI Studio · Gemini', kind: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    keyRequired: true, keyLabel: 'Gemini API-Key', keyUrl: 'https://aistudio.google.com/apikey', signupUrl: 'https://aistudio.google.com/',
    docsUrl: 'https://ai.google.dev/gemini-api/docs/rate-limits',
    defaultCostClass: 'free-tier', freeRequiresConfirmation: true,
    freeTierSummary: 'Free-Tier ohne Abrechnung. Limits sind projektabhängig und nur in AI Studio sichtbar. Im Free-Tier können Inhalte zur Produktverbesserung genutzt werden.',
    limits: [], limitsVerifiedAt: VERIFIED,
    sources: [{ label: 'Gemini API – Rate limits', url: 'https://ai.google.dev/gemini-api/docs/rate-limits' }],
    dailyResetTimeZone: 'America/Los_Angeles', browserCors: true, runnerSecret: 'GEMINI_API_KEY', modelsEndpoint: true, statusEndpoint: null,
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
    dailyResetTimeZone: null, browserCors: true, runnerSecret: 'GROQ_API_KEY', modelsEndpoint: true, statusEndpoint: null,
    suggestedModels: ['openai/gpt-oss-120b', 'qwen/qwen3.6-27b', 'openai/gpt-oss-20b'], notes: ['Mit hinterlegter Zahlungsmethode wechselt das Konto in den kostenpflichtigen Developer-Tarif.', 'llama-3.3-70b-versatile wurde laut Groq am 16.08.2026 abgeschaltet.'],
    runnerBuiltin: false, local: false,
  },
  {
    id: 'mistral', label: 'Mistral (Experiment-Plan)', kind: 'openai', baseUrl: 'https://api.mistral.ai/v1',
    keyRequired: true, keyLabel: 'Mistral API-Key', keyUrl: 'https://console.mistral.ai/api-keys', signupUrl: 'https://console.mistral.ai/',
    docsUrl: 'https://docs.mistral.ai/deployment/laplateforme/tier/',
    defaultCostClass: 'free-tier', freeRequiresConfirmation: true,
    freeTierSummary: 'Kostenloser „Experiment“-Plan zum Testen (laut Mistral ohne Karte). Eine Abrechnungsseite nennt HTTP 402 ohne Guthaben – widersprüchlich; Agentix sperrt den Anbieter automatisch, falls 402 kommt.',
    limits: [], limitsVerifiedAt: null, sources: [{ label: 'Mistral – Tiers', url: 'https://docs.mistral.ai/deployment/laplateforme/tier/' }],
    dailyResetTimeZone: null, browserCors: true, runnerSecret: 'MISTRAL_API_KEY', modelsEndpoint: true, statusEndpoint: null,
    suggestedModels: ['mistral-small-latest'], notes: ['Limits nicht offiziell verifiziert → UNKNOWN.'], runnerBuiltin: false, local: false,
  },
  {
    id: 'huggingface', label: 'Hugging Face Inference Providers', kind: 'openai', baseUrl: 'https://router.huggingface.co/v1',
    keyRequired: true, keyLabel: 'Hugging Face Token (Inference)', keyUrl: 'https://huggingface.co/settings/tokens', signupUrl: 'https://huggingface.co/join',
    docsUrl: 'https://huggingface.co/docs/inference-providers/pricing',
    defaultCostClass: 'free-tier', freeRequiresConfirmation: true,
    freeTierSummary: 'Kleines monatliches Gratisguthaben; danach nur mit Zahlungsmethode.',
    limits: [], limitsVerifiedAt: null, sources: [{ label: 'Hugging Face – Inference Providers pricing', url: 'https://huggingface.co/docs/inference-providers/pricing' }],
    dailyResetTimeZone: null, browserCors: true, runnerSecret: 'HF_TOKEN', modelsEndpoint: true, statusEndpoint: null,
    suggestedModels: [], notes: [], runnerBuiltin: false, local: false,
  },
  {
    id: 'ollama-cloud', label: 'Ollama Cloud', kind: 'openai', baseUrl: 'https://ollama.com/v1',
    keyRequired: true, keyLabel: 'Ollama API-Key', keyUrl: 'https://ollama.com/settings/keys', signupUrl: 'https://ollama.com/signup',
    docsUrl: 'https://docs.ollama.com/cloud',
    defaultCostClass: 'free-tier', freeRequiresConfirmation: true,
    freeTierSummary: 'Free-Plan für leichte Nutzung; konkrete Limits nicht veröffentlicht.',
    limits: [], limitsVerifiedAt: null, sources: [{ label: 'Ollama – Pricing', url: 'https://ollama.com/pricing' }],
    dailyResetTimeZone: null, browserCors: false, runnerSecret: 'OLLAMA_API_KEY', modelsEndpoint: true, statusEndpoint: null,
    suggestedModels: [], notes: ['Limits UNKNOWN.'], runnerBuiltin: false, local: false,
  },
  {
    id: 'ollama-runner', label: 'Ollama im Cloud-Runner (CPU)', kind: 'openai', baseUrl: 'http://127.0.0.1:11434/v1',
    keyRequired: false, keyLabel: '', keyUrl: null, signupUrl: null, docsUrl: 'https://github.com/ollama/ollama/blob/main/docs/openai.md',
    defaultCostClass: 'local', freeRequiresConfirmation: false,
    freeTierSummary: 'Läuft im GitHub-Actions-Runner auf der CPU. Keine API-Limits, aber langsam und durch 16 GB RAM begrenzt.',
    limits: [], limitsVerifiedAt: VERIFIED, sources: [{ label: 'GitHub-hosted runners – Hardware', url: 'https://docs.github.com/en/actions/reference/runners/github-hosted-runners' }],
    dailyResetTimeZone: null, browserCors: false, runnerSecret: '', modelsEndpoint: true, statusEndpoint: null,
    suggestedModels: ['hf.co/Qwen/Qwen2.5-3B-Instruct-GGUF:Q4_K_M'], notes: ['Modellgewichte werden im Actions-Cache (max. 10 GB pro Repo) gehalten.', 'Kontextfenster im Runner: 16 384 Tokens (OLLAMA_CONTEXT_LENGTH).'], runnerBuiltin: true, local: true,
  },
  {
    id: 'ollama-local', label: 'Ollama auf eigenem PC (optional)', kind: 'openai', baseUrl: 'http://127.0.0.1:11434/v1',
    keyRequired: false, keyLabel: '', keyUrl: null, signupUrl: null, docsUrl: 'https://ollama.com/download',
    defaultCostClass: 'local', freeRequiresConfirmation: false, freeTierSummary: 'Lokale Inferenz auf eigener Hardware.',
    limits: [], limitsVerifiedAt: null, sources: [], dailyResetTimeZone: null, browserCors: 'unknown', runnerSecret: '', modelsEndpoint: true, statusEndpoint: null,
    suggestedModels: [], notes: ['Nur verfügbar, wenn der optionale lokale Worker läuft.'], runnerBuiltin: false, local: true,
  },
  {
    id: 'nvidia', label: 'NVIDIA NIM (build.nvidia.com)', kind: 'openai', baseUrl: 'https://integrate.api.nvidia.com/v1',
    keyRequired: true, keyLabel: 'NVIDIA API-Key (nvapi-…)', keyUrl: 'https://build.nvidia.com/settings/api-keys', signupUrl: 'https://build.nvidia.com/',
    docsUrl: 'https://docs.api.nvidia.com/nim/docs/api-quickstart', defaultCostClass: 'free-tier', freeRequiresConfirmation: true,
    freeTierSummary: 'Kostenloser Zugang zum Ausprobieren (Prototyping) ohne Karte, mit NVIDIA-Developer-Konto und Telefonverifizierung. Rate-Limit laut Drittquellen ≈ 40 Anfragen/Minute; das eigene Limit steht im Konto.',
    limits: [], limitsVerifiedAt: '2026-12-01', evidence: 'third-party',
    sources: [{ label: 'NVIDIA NIM API Quickstart', url: 'https://docs.api.nvidia.com/nim/docs/api-quickstart' }, { label: 'Drittquelle: NIM free tier (2026)', url: 'https://mvalentsev.github.io/awesome-free-ai-coding/providers/nvidia-nim/' }],
    dailyResetTimeZone: null, browserCors: false, runnerSecret: 'NVIDIA_API_KEY', modelsEndpoint: true, statusEndpoint: null,
    suggestedModels: ['openai/gpt-oss-120b', 'qwen/qwen3-coder-480b-a35b-instruct', 'meta/llama-3.3-70b-instruct'],
    notes: ['Laut NVIDIA für Prototyping gedacht, nicht für Produktivbetrieb.', 'Ausgelastete Modelle können unter dem Limit mit 429 antworten.'], runnerBuiltin: false, local: false,
  },
  {
    id: 'ovhcloud', label: 'OVHcloud AI Endpoints (anonym)', kind: 'openai', baseUrl: 'https://oai.endpoints.kepler.ai.cloud.ovh.net/v1',
    keyRequired: false, keyLabel: '', keyUrl: null, signupUrl: null,
    docsUrl: 'https://docs.ovhcloud.com/en/guides/public-cloud/ai-machine-learning/ai-endpoints-capabilities', defaultCostClass: 'free-tier', freeRequiresConfirmation: false,
    freeTierSummary: 'Ohne Konto und ohne Schlüssel nutzbar: 2 Anfragen pro Minute je IP und Modell (offizielle Doku). Langsam, aber ein Rückfall, der nie Geld kostet.',
    limits: [{ metric: 'requests', window: 'minute', value: 2, scope: 'model', note: 'anonym, je IP und Modell' }], limitsVerifiedAt: '2026-12-01', evidence: 'official',
    sources: [{ label: 'OVHcloud – AI Endpoints: Capabilities and Limitations', url: 'https://docs.ovhcloud.com/en/guides/public-cloud/ai-machine-learning/ai-endpoints-capabilities' }, { label: 'OVHcloud – Function Calling', url: 'https://help.ovhcloud.com/csm/en-public-cloud-ai-endpoints-function-calling?id=kb_article_view&sysparm_article=KB0071906' }],
    dailyResetTimeZone: null, browserCors: true, runnerSecret: '', modelsEndpoint: true, statusEndpoint: null,
    suggestedModels: ['gpt-oss-120b', 'Meta-Llama-3_3-70B-Instruct'], notes: ['Kein Tageslimit dokumentiert, nur Minutenlimit.', 'Tool Calling laut OVHcloud-Doku für ausgewählte Modelle.'], runnerBuiltin: true, local: false,
  },
  {
    id: 'zai', label: 'Z.ai (GLM-Flash kostenlos)', kind: 'openai', baseUrl: 'https://api.z.ai/api/paas/v4',
    keyRequired: true, keyLabel: 'Z.ai API-Key', keyUrl: 'https://z.ai/manage-apikey/apikey-list', signupUrl: 'https://z.ai/',
    docsUrl: 'https://docs.z.ai/guides/overview/pricing', defaultCostClass: 'paid', freeRequiresConfirmation: true,
    freeTierSummary: 'Laut offizieller Preisliste sind GLM-4.5-Flash (Text) und GLM-4.6V-Flash (Bildverständnis) kostenlos. Alle anderen GLM-Modelle sind kostenpflichtig und bleiben gesperrt.',
    limits: [], limitsVerifiedAt: '2026-12-01', evidence: 'official',
    sources: [{ label: 'Z.ai – Pricing', url: 'https://docs.z.ai/guides/overview/pricing' }],
    dailyResetTimeZone: null, browserCors: false, runnerSecret: 'ZAI_API_KEY', modelsEndpoint: true, statusEndpoint: null,
    suggestedModels: ['glm-4.5-flash'], notes: ['Rate-Limits nicht veröffentlicht (UNKNOWN).'], runnerBuiltin: false, local: false,
  },
  {
    id: 'cloudflare', label: 'Cloudflare Workers AI', kind: 'openai', baseUrl: 'https://api.cloudflare.com/client/v4/accounts/{account}/ai/v1',
    keyRequired: true, keyLabel: 'Cloudflare API-Token (Workers AI)', keyUrl: 'https://dash.cloudflare.com/profile/api-tokens', signupUrl: 'https://dash.cloudflare.com/sign-up',
    docsUrl: 'https://developers.cloudflare.com/workers-ai/platform/pricing/', defaultCostClass: 'free-tier', freeRequiresConfirmation: true,
    freeTierSummary: '10 000 Neurons pro Tag kostenlos (offiziell), Rücksetzung um 00:00 UTC. Darüber hinaus nur mit Workers-Paid-Plan – Agentix nutzt nur das Freikontingent.',
    limits: [], limitsVerifiedAt: '2026-12-01', evidence: 'official',
    sources: [{ label: 'Cloudflare – Workers AI pricing', url: 'https://developers.cloudflare.com/workers-ai/platform/pricing/' }, { label: 'Cloudflare – OpenAI compatibility', url: 'https://developers.cloudflare.com/workers-ai/configuration/open-ai-compatibility/' }],
    dailyResetTimeZone: 'UTC', browserCors: false, runnerSecret: 'CLOUDFLARE_API_TOKEN', modelsEndpoint: false, statusEndpoint: null,
    suggestedModels: ['@cf/meta/llama-3.3-70b-instruct-fp8-fast', '@cf/openai/gpt-oss-120b'],
    notes: ['Function Calling ist bei Cloudflare als Beta und nur für einzelne Modelle ausgewiesen – Tool Calling wird je Modell getestet.'], runnerBuiltin: false, local: false,
    accountParam: { label: 'Cloudflare Account-ID', placeholder: '32 Zeichen, im Dashboard rechts', pattern: '^[a-f0-9]{32}$', help: 'Dashboard → Workers & Pages → rechte Spalte „Account ID“.' },
  },
  {
    id: 'sambanova', label: 'SambaNova Cloud', kind: 'openai', baseUrl: 'https://api.sambanova.ai/v1',
    keyRequired: true, keyLabel: 'SambaNova API-Key', keyUrl: 'https://cloud.sambanova.ai/apis', signupUrl: 'https://cloud.sambanova.ai/',
    docsUrl: 'https://docs.sambanova.ai/cloud/docs/get-started/rate-limits', defaultCostClass: 'free-tier', freeRequiresConfirmation: true,
    freeTierSummary: 'Free-Tier ohne Zahlungsmethode laut Drittquellen (je Modell ≈ 20 Anfragen/Minute, 20/Tag, 200 000 Tokens/Tag); die Anmeldeseite verlangt teils Guthaben – widersprüchlich, daher nur nach deiner Bestätigung.',
    limits: [], limitsVerifiedAt: '2026-12-01', evidence: 'conflicting',
    sources: [{ label: 'SambaNova – Rate limits', url: 'https://docs.sambanova.ai/cloud/docs/get-started/rate-limits' }, { label: 'Drittquelle: SambaNova free tier', url: 'https://pricepertoken.com/endpoints/sambanova/free' }],
    dailyResetTimeZone: null, browserCors: false, runnerSecret: 'SAMBANOVA_API_KEY', modelsEndpoint: true, statusEndpoint: null,
    suggestedModels: ['gpt-oss-120b', 'Meta-Llama-3.3-70B-Instruct', 'DeepSeek-V3.1'], notes: ['Status widersprüchlich – Kostenklasse erst nach erfolgreichem Test und Bestätigung.'], runnerBuiltin: false, local: false,
  },
  {
    id: 'cohere', label: 'Cohere (Trial-Schlüssel)', kind: 'openai', baseUrl: 'https://api.cohere.ai/compatibility/v1',
    keyRequired: true, keyLabel: 'Cohere Trial-Key', keyUrl: 'https://dashboard.cohere.com/api-keys', signupUrl: 'https://dashboard.cohere.com/',
    docsUrl: 'https://docs.cohere.com/docs/rate-limits', defaultCostClass: 'free-tier', freeRequiresConfirmation: true,
    freeTierSummary: 'Trial-Schlüssel kostenlos ohne Karte, laut Cohere nur für Tests und nicht-kommerzielle Nutzung; Monatskontingent laut Drittquellen ≈ 1 000 Aufrufe.',
    limits: [], limitsVerifiedAt: '2026-12-01', evidence: 'third-party',
    sources: [{ label: 'Cohere – Rate limits', url: 'https://docs.cohere.com/docs/rate-limits' }, { label: 'Cohere – OpenAI compatibility', url: 'https://docs.cohere.com/docs/compatibility-api' }],
    dailyResetTimeZone: null, browserCors: true, runnerSecret: 'COHERE_API_KEY', modelsEndpoint: false, statusEndpoint: null,
    suggestedModels: ['command-a-03-2025', 'command-r-plus-08-2024'], notes: ['Nicht-kommerzielle Nutzung – bitte Nutzungsbedingungen beachten.'], runnerBuiltin: false, local: false,
  },
  {
    id: 'pollinations', label: 'Pollinations (kostenloser Schlüssel)', kind: 'openai', baseUrl: 'https://gen.pollinations.ai/v1',
    keyRequired: true, keyLabel: 'Pollinations-API-Key', keyUrl: 'https://enter.pollinations.ai', signupUrl: 'https://enter.pollinations.ai', docsUrl: 'https://enter.pollinations.ai/api/docs',
    defaultCostClass: 'unknown', freeRequiresConfirmation: true,
    freeTierSummary: 'Offene Modelle über einen OpenAI-kompatiblen Endpunkt; kostenloser Schlüssel ohne Karte laut neueren Quellen. Angaben zu Limits widersprechen sich – Agentix misst selbst.',
    limits: [], limitsVerifiedAt: '2026-12-02', evidence: 'conflicting',
    sources: [{ label: 'Pollinations API-Dokumentation', url: 'https://github.com/pollinations/pollinations/blob/master/APIDOCS.md' }, { label: 'free-llm.com: Pollinations', url: 'https://free-llm.com/provider/pollinations-ai' }],
    dailyResetTimeZone: null, browserCors: 'unknown', runnerSecret: 'POLLINATIONS_API_KEY', modelsEndpoint: true, statusEndpoint: null, suggestedModels: [], notes: ['Neu beobachtet (02.12.2026): erst nach erfolgreichem Verbindungstest nutzen.'], runnerBuiltin: false, local: false,
  },
  {
    id: 'siliconflow', label: 'SiliconFlow (kostenlose Modelle)', kind: 'openai', baseUrl: 'https://api.siliconflow.com/v1',
    keyRequired: true, keyLabel: 'SiliconFlow-API-Key', keyUrl: 'https://cloud.siliconflow.com/account/ak', signupUrl: 'https://cloud.siliconflow.com', docsUrl: 'https://docs.siliconflow.com/en/userguide/rate-limits/rate-limit-and-upgradation',
    defaultCostClass: 'unknown', freeRequiresConfirmation: true,
    freeTierSummary: 'Einige kleinere Modelle kostenlos nach Identitätsprüfung; feste Limits laut offizieller Doku, Werte dort nicht genannt.',
    limits: [], limitsVerifiedAt: '2026-12-02', evidence: 'third-party',
    sources: [{ label: 'SiliconFlow: Rate Limits', url: 'https://docs.siliconflow.com/en/userguide/rate-limits/rate-limit-and-upgradation' }],
    dailyResetTimeZone: null, browserCors: 'unknown', runnerSecret: 'SILICONFLOW_API_KEY', modelsEndpoint: true, statusEndpoint: null, suggestedModels: [], notes: ['Nur Modelle, die SiliconFlow als kostenlos kennzeichnet, nutzen; Agentix prüft die Kostenklasse beim Katalogabruf.'], runnerBuiltin: false, local: false,
  },
  ...(['openai', 'deepseek', 'kimi', 'together', 'cerebras'] as const).map((id): ProviderTemplate => ({
    id,
    label: ({ openai: 'OpenAI', deepseek: 'DeepSeek', kimi: 'Kimi / Moonshot', together: 'Together AI', cerebras: 'Cerebras' })[id],
    kind: 'openai',
    baseUrl: ({ openai: 'https://api.openai.com/v1', deepseek: 'https://api.deepseek.com', kimi: 'https://api.moonshot.ai/v1', together: 'https://api.together.xyz/v1', cerebras: 'https://api.cerebras.ai/v1' })[id],
    keyRequired: true, keyLabel: 'API-Key', keyUrl: null, signupUrl: null,
    docsUrl: ({ openai: 'https://platform.openai.com/docs/pricing', deepseek: 'https://api-docs.deepseek.com/quick_start/pricing', kimi: 'https://platform.moonshot.ai/docs/pricing', together: 'https://www.together.ai/pricing', cerebras: 'https://inference-docs.cerebras.ai/support/rate-limits' })[id],
    defaultCostClass: 'paid', freeRequiresConfirmation: false,
    freeTierSummary: id === 'cerebras' ? 'Das kostenlose Angebot (1 Mio. Tokens/Tag ohne Karte) wurde laut mehreren Quellen im Juli 2026 durch eine Testphase mit 5 $ Guthaben ersetzt, die eine Zahlungsmethode verlangt – daher gesperrt.' : 'Kostenpflichtige Abrechnung pro Token.',
    limits: [], limitsVerifiedAt: VERIFIED, sources: [], dailyResetTimeZone: null, browserCors: id === 'cerebras' ? true : 'unknown', runnerSecret: `${id.toUpperCase()}_API_KEY`,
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
  if (!template || template.retired) return 'unknown';
  if (template.local) return 'local';
  if (template.id === 'zai') return /-flash$/i.test(model) ? 'free' : 'paid';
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
