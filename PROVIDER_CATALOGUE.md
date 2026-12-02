# Anbieterkatalog – kostenlose Modellzugänge (Stand 02.12.2026)

Grundregel: Agentix nutzt nur kostenlose Zugänge, aktiviert nie Bezahlung und verlangt bei unklaren Anbietern deine Bestätigung, dass keine Zahlungsmethode hinterlegt ist. Grenzwerte werden zusätzlich **gemessen** (Antwort-Header, eigene Zählung). Was hier „unklar“ heißt, bleibt in der App unklar.

Zugangsarten: **ohne Konto** · **kostenloses Konto** (laufend kostenlos) · **nur Testguthaben** (einmalig) · **kostenpflichtig** · **lokal**.
Verlässlichkeit: **offiziell** (Anbieterseite) · **Drittquellen** · **widersprüchlich**.

| Anbieter | Zugang | Kreditkarte | Kommerziell | Verlässlichkeit | Bemerkung |
|---|---|---|---|---|---|
| OpenRouter (`:free`) | kostenloses Konto | nein | ja | offiziell | 50 Anfragen/Tag; 1.000/Tag erst nach einmaligem Kauf von 10 $ (Agentix kauft nie) |
| Google AI Studio (Gemini) | kostenloses Konto | nein | unklar | offiziell | Eingaben dürfen in der Gratisstufe genutzt werden – nichts Vertrauliches |
| Groq | kostenloses Konto | nein | ja | offiziell | Limits je Modell (Header werden gelesen) |
| Cloudflare Workers AI | kostenloses Konto | nein | ja | offiziell | tägliches Kontingent, Account-ID nötig |
| Z.ai (GLM-Flash) | kostenloses Konto | nein | unklar | offiziell | nur Flash-Modelle kostenlos |
| NVIDIA NIM | kostenloses Konto | nein | nein | Drittquellen | zum Entwickeln/Testen |
| OVHcloud AI Endpoints | ohne Konto | nein | unklar | offiziell | 2 Anfragen/Minute je IP und Modell |
| Cohere | kostenloses Konto (Trial) | nein | nein | offiziell | nur Entwicklung/Tests |
| Ollama Cloud | kostenloses Konto | nein | unklar | Drittquellen | |
| Ollama im Runner / lokal | lokal | nein | ja | offiziell | CPU, langsam |
| Mistral (Experiment) | kostenloses Konto | unklar | nein | **widersprüchlich** | eine Quelle meldet ab Nov. 2026 Ablehnungen für Gratis-Konten |
| Hugging Face | kostenloses Konto | nein | unklar | **widersprüchlich** | kleines Monatsguthaben; eine Quelle meldet Ablehnungen ab Nov. 2026 |
| SambaNova | kostenloses Konto | unklar | unklar | **widersprüchlich** | |
| Pollinations *(neu)* | kostenloses Konto | nein | unklar | **widersprüchlich** | anonymer Zugang laut neueren Quellen entfernt; Endpunkt `gen.pollinations.ai/v1` |
| SiliconFlow *(neu)* | kostenloses Konto | nein | unklar | Drittquellen | Identitätsprüfung; Limits fest, aber nicht öffentlich beziffert |
| Cerebras | nur Testguthaben | ja | unklar | **widersprüchlich** | seit Juli 2026 laut mehreren Quellen nur mit Zahlungsmethode → gesperrt |
| GitHub Models | eingestellt (30.07.2026) | – | – | offiziell | |
| OpenAI, DeepSeek, Kimi, Together | kostenpflichtig | ja | ja | offiziell | im Null-Euro-Modus blockiert |

**Fähigkeiten je Modell** werden nicht aus Beschreibungen übernommen, sondern im Worker getestet (Text, Tool Calling, JSON, …; „KI einrichten → Testen“ bzw. Worker-Aufgabe `model-tests`). Ergebnis und Datum stehen im Modell-Hub.

**Grenzen dieser Recherche:** Direkte Abrufe einiger Übersichtsseiten waren aus der Arbeitsumgebung blockiert; Angaben stammen aus Suchergebnissen und Anbieterdokumentation. Bei Widersprüchen entscheidet der Verbindungstest in Agentix.

Quellen (Suche vom 02.12.2026):
- [OpenRouter: Free LLM API in 2026 – 13 Options Ranked and Compared](https://openrouter.ai/blog/tutorials/free-llm-apis-compared/)
- [freellmapi.co: Best Free LLM APIs in 2026 (no credit card)](https://freellmapi.co/best-free-llm-apis-2026)
- [llms.free: Free LLM APIs and Local Models With Verified Limits](https://llms.free/)
- [klymentiev.com: Free LLM APIs 2026 – tested every night](https://klymentiev.com/blog/free-llm-api)
- [free-llm.com: Pollinations](https://free-llm.com/provider/pollinations-ai) · [Pollinations APIDOCS](https://github.com/pollinations/pollinations/blob/master/APIDOCS.md)
- [SiliconFlow: Rate Limits](https://docs.siliconflow.com/en/userguide/rate-limits/rate-limit-and-upgradation) · [yangmao.ai: SiliconFlow](https://yangmao.ai/en/providers/siliconflow/)
