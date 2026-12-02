// CORS-Vorabprüfung (Preflight) aller Anbieter-Endpunkte aus Sicht der Agentix-Web-App. Kein Schlüssel nötig, keine
// Modellaufrufe, keine Kosten: nur OPTIONS-Anfragen. Ergebnis als Tabelle im CI-Log.
const ORIGIN = 'https://rxplxcxd.github.io';
const targets = {
  openrouter: 'https://openrouter.ai/api/v1/chat/completions',
  gemini: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse',
  groq: 'https://api.groq.com/openai/v1/chat/completions',
  mistral: 'https://api.mistral.ai/v1/chat/completions',
  huggingface: 'https://router.huggingface.co/v1/chat/completions',
  cerebras: 'https://api.cerebras.ai/v1/chat/completions',
  'github-models': 'https://models.github.ai/inference/chat/completions',
  'ollama-cloud': 'https://ollama.com/v1/chat/completions',
  nvidia: 'https://integrate.api.nvidia.com/v1/chat/completions',
  ovhcloud: 'https://oai.endpoints.kepler.ai.cloud.ovh.net/v1/chat/completions',
  zai: 'https://api.z.ai/api/paas/v4/chat/completions',
  cloudflare: 'https://api.cloudflare.com/client/v4/accounts/x/ai/v1/chat/completions',
  sambanova: 'https://api.sambanova.ai/v1/chat/completions',
  cohere: 'https://api.cohere.ai/compatibility/v1/chat/completions',
  'github-app-manifest': 'https://api.github.com/app-manifests/test/conversions',
  'fcm-registration': 'https://fcmregistrations.googleapis.com/v1/projects/x/registrations',
  // Chat-Werkzeuge im Browser (Recherche, Transkription) – entscheidet, ob ohne Cloud-Worker möglich
  'groq-stt': 'https://api.groq.com/openai/v1/audio/transcriptions',
  'openai-compatible-stt (mistral)': 'https://api.mistral.ai/v1/audio/transcriptions',
  tavily: 'https://api.tavily.com/search',
  'brave-search': 'https://api.search.brave.com/res/v1/web/search?q=test',
  'wikipedia (origin=*)': 'https://de.wikipedia.org/w/api.php?action=query&list=search&format=json&origin=*&srsearch=test',
  'jina-reader': 'https://r.jina.ai/https://example.com',
  'github-api': 'https://api.github.com/user/repos',
  pollinations: 'https://gen.pollinations.ai/v1/chat/completions',
  siliconflow: 'https://api.siliconflow.com/v1/chat/completions',
};
const rows = [];
for (const [id, url] of Object.entries(targets)) {
  try {
    const response = await fetch(url, { method: 'OPTIONS', headers: { Origin: ORIGIN, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'authorization,content-type' }, signal: AbortSignal.timeout(10_000) });
    const allowOrigin = response.headers.get('access-control-allow-origin');
    const allowHeaders = (response.headers.get('access-control-allow-headers') ?? '').toLowerCase();
    const ok = (allowOrigin === '*' || allowOrigin === ORIGIN) && (allowHeaders === '*' || allowHeaders.includes('authorization'));
    rows.push({ id, status: response.status, allowOrigin, allowHeaders: allowHeaders.slice(0, 60), browser: ok ? 'JA' : 'NEIN' });
  } catch (error) { rows.push({ id, status: 'Fehler', allowOrigin: null, allowHeaders: String(error?.message ?? error).slice(0, 60), browser: 'UNBEKANNT' }); }
}
console.table(rows);
console.log(`CORS_PROBE_JSON ${JSON.stringify(Object.fromEntries(rows.map((row) => [row.id, row.browser])))}`);
