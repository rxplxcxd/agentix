# PROVIDER_MATRIX – Kostenlose Modell-Anbieter (Stand 01.12.2026)

**Nachweisstatus:** **O** = offiziell bestätigt (Anbieter-Doku/Preisseite) · **T** = durch eigene API-Tests bestätigt ·
**M** = gemessen (Rate-Limit-Header im Betrieb) · **D** = nur Drittquellen · **W** = widersprüchlich · **U** = unbekannt.

Hinweis zur Recherche: Die offiziellen Doku-Seiten waren aus der Entwicklungsumgebung per DNS gesperrt. Angaben mit **O**
stammen aus den Suchergebnissen der offiziellen Domains (Zitat der Seite), alles andere ist als **D/W/U** gekennzeichnet.
Agentix misst die tatsächlichen Limits im Betrieb (Header, 429-Antworten) und markiert sie als **M**. Kein Anbieter wird als
„dauerhaft kostenlos“ behauptet.

| Anbieter | Kostenlos? | Karte nötig? | Limits | Reset | Tool Calling | Streaming | Multimodal | Auth | Status in Agentix |
|---|---|---|---|---|---|---|---|---|---|
| **OpenRouter** (`:free`) | ja, nur `:free`-Modelle (O) | nein (O) | 20 Anfragen/min, 50/Tag konto-weit ohne ≥10 $ Guthabenkauf (O) | täglich (U) | je Modell laut `supported_parameters` (O) | ja | je Modell laut Modalitäten (O) | Bearer | ✅ konto-weites Tageslimit sperrt den Anbieter |
| **Google AI Studio / Gemini** | Free-Tier ohne Abrechnung (O) | nein (O) | je Modell/Projekt, nur in AI Studio sichtbar (O) | **00:00 Pacific** (O) | Textmodelle laut Doku (O); Bild-/TTS-Modelle nein | ja | Bild/Audio/Video-Eingabe (Familie, als Schätzung markiert) | `x-goog-api-key` | ✅ eigener Adapter; Free-Tier-Inhalte können zur Produktverbesserung genutzt werden (O) |
| **Groq** | Free-Plan (O) | nein (O) | je Modell/Organisation, Live-Header (O/M) | laut Header | gpt-oss, Qwen, Llama-4 (Familien-Schätzung, Test bestätigt) | ja | einzelne Modelle | Bearer | ✅ `llama-3.3-70b-versatile` am 16.08.2026 abgeschaltet (O) |
| **Mistral** (Experiment) | laut Mistral kostenlos zum Testen (O) | nein (O) | RPS/TPM/Monat je Organisation (O, Werte nur im Konto) | monatlich (U) | ja (Familie) | ja | Pixtral-Modelle | Bearer | 🟡 **W**: Eine Abrechnungsseite nennt HTTP 402 ohne Guthaben → bei 402 sperrt Agentix den Anbieter automatisch |
| **Hugging Face Inference Providers** | kleines Monatsguthaben (O) | danach ja | Guthaben (U) | monatlich | je Provider | ja | je Modell | Bearer | 🟡 nur mit Bestätigung |
| **NVIDIA NIM** (build.nvidia.com) | Prototyping-Zugang (D) | nein, Telefonverifizierung (D) | ≈ 40 Anfragen/min (D), Konto zeigt eigenes Limit | U | viele Modelle (Familie) | ja | einzelne Modelle | Bearer `nvapi-…` | ✅ neu – laut NVIDIA nicht für Produktivbetrieb |
| **OVHcloud AI Endpoints** | **anonym ohne Konto** (O) | nein (O) | **2 Anfragen/min je IP und Modell** (O) | Minute | laut OVH-Doku für ausgewählte Modelle (O) | ja | einzelne Modelle | keine | ✅ neu – langsamer, aber kostenloser Rückfall ohne Schlüssel |
| **Z.ai** (GLM) | **GLM-4.5-Flash, GLM-4.6V-Flash kostenlos** (O) | U | nicht veröffentlicht (U) | U | GLM-4.5 (Familie) | ja | GLM-4.6V-Flash: Bild | Bearer | ✅ neu – alle anderen GLM-Modelle als kostenpflichtig gesperrt |
| **Cloudflare Workers AI** | **10 000 Neurons/Tag** (O) | nein für Free-Plan (O) | Neurons/Tag (O) | **00:00 UTC** (D) | Beta, nur einzelne Modelle (O) | ja | einzelne Modelle | Bearer + Account-ID | ✅ neu – Browser-Aufrufe nicht möglich → Test/Sync im Worker |
| **SambaNova Cloud** | **W** (Drittquellen: ja; Anmeldung teils Guthaben) | **W** | je Modell ≈ 20/min, 20/Tag, 200k Tokens/Tag (D) | U | einzelne Modelle | ja | – | Bearer | 🟡 neu, nur nach Bestätigung |
| **Cohere** (Trial) | Trial-Schlüssel (D) | nein (D) | ≈ 1 000 Aufrufe/Monat (D) | monatlich | ja (Command) | ja | – | Bearer | 🟡 neu – nur nicht-kommerziell (D) |
| **Ollama im Cloud-Runner** | ja (eigene CPU) | nein | keine API-Limits, langsam | – | modellabhängig (per `/api/show` geprüft) | ja | – | – | ✅ |
| **Ollama Cloud** | Free-Plan (O) | U | nicht veröffentlicht (U) | U | modellabhängig | ja | – | Bearer | 🟡 |
| **GitHub Models** | **eingestellt am 30.07.2026** (O) | – | – | – | – | – | – | – | ❌ nie aufgerufen |
| **Cerebras** | kostenloses Angebot im Juli 2026 durch 5-$-Testphase **mit Zahlungsmethode** ersetzt (D, mehrere Quellen) | **ja** | – | – | – | – | – | – | ❌ gesperrt (kostenpflichtig) |
| OpenAI, DeepSeek, Kimi, Together | kostenpflichtig | ja | – | – | – | – | – | – | ❌ im Zero-Cost-Modus gesperrt |

## Durch eigene Tests bestätigt (T)
In der Entwicklungsumgebung lagen keine Anbieter-Schlüssel des Nutzers vor; die Testsuite prüft alle Adapter gegen einen
skriptgesteuerten OpenAI-kompatiblen Testserver (Streaming, Tool Calling, Header). Echte Bestätigungen (T) entstehen im
Model Hub („Schnelltest“/„Alle Tests“) bzw. per Worker-Aufgabe `model-tests:<provider>` und werden je Modell mit Datum
gespeichert. Siehe MODEL_CATALOG.md.

## Kostenregeln (unverändert, unverhandelbar)
- Kostenpflichtige Modelle sind standardmäßig gesperrt; FREE_ONLY ist ohne ausdrückliche Bestätigung nicht abschaltbar.
- Automatischer Ersatz ist immer kostenlos (`automaticPaidFallback: false`).
- HTTP 402 / „payment required“ sperrt den Anbieter und verlangt eine Nutzeraktion – Agentix aktiviert nie Abrechnung.

## Quellen
- OpenRouter Free-Limits: https://openrouter.zendesk.com/hc/en-us/articles/39501163636379
- Gemini Rate Limits (Reset Pacific): https://ai.google.dev/gemini-api/docs/rate-limits
- Groq Deprecations: https://console.groq.com/docs/deprecations
- Mistral Usage Limits: https://docs.mistral.ai/admin/billing-usage/usage-limits
- OVHcloud AI Endpoints Limits: https://docs.ovhcloud.com/en/guides/public-cloud/ai-machine-learning/ai-endpoints-capabilities
- Z.ai Pricing: https://docs.z.ai/guides/overview/pricing
- Cloudflare Workers AI Pricing: https://developers.cloudflare.com/workers-ai/platform/pricing/
- NVIDIA NIM (Drittquelle): https://mvalentsev.github.io/awesome-free-ai-coding/providers/nvidia-nim/
- Cerebras (Drittquelle): https://toolfreebie.com/cerebras-free-api/
- SambaNova (Drittquelle): https://pricepertoken.com/endpoints/sambanova/free

## Aufruf direkt aus dem Browser (CORS) – gemessen
Gemessen am 01.12.2026 in der CI (`scripts/cors-probe.mjs`, nur Preflight-Anfragen ohne Schlüssel, Herkunft
`https://rxplxcxd.github.io`). Die Prüfung läuft bei jedem CI-Lauf erneut.

| Anbieter | Browser-Chat | Im Chat |
|---|---|---|
| OpenRouter, Google Gemini, Groq, Mistral, Hugging Face, Cerebras, OVHcloud, Cohere | ✅ erlaubt | direkt, mit Streaming |
| GitHub Models, Ollama Cloud, NVIDIA NIM, Z.ai, Cloudflare Workers AI, SambaNova | ❌ nicht erlaubt | Antwort über den Cloud-Worker (Start meist 30–60 s) |

Eigene Endpunkte: Die App erkennt eine CORS-Sperre selbst (Server ohne CORS erreichbar, mit CORS nicht) und merkt
sie sich je Gerät; danach antwortet der Worker.
