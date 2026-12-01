# Provider und Laufzeiten

Stand: 01.12.2026. Kostenlose Angebote ändern sich häufig – Agentix speichert zu jedem Anbieter Quelle und Prüfdatum und zeigt fehlende Werte als `UNKNOWN`.

| Provider | Adapter | Kosten in Agentix | Browser-Chat (CORS, gemessen) | Cloud-Worker | Limits (Quelle) |
|---|---|---|---|---|---|
| OpenRouter | OpenAI-kompatibel | nur `:free`-Modelle und `openrouter/free` erlaubt | ja | ja | 20/min, 50/Tag ohne Guthabenkauf ([Help Center](https://openrouter.zendesk.com/hc/en-us/articles/39501163636379)); Kontostatus live über `/api/v1/key` |
| Google AI Studio (Gemini) | nativ (inkl. Streaming, Thinking-Budget) | Free-Tier nach Bestätigung „keine Abrechnung“ | ja | ja | projektabhängig, nur in AI Studio sichtbar → `UNKNOWN` |
| Groq | OpenAI-kompatibel | Free-Tier nach Bestätigung | ja | ja | pro Modell; live über Rate-Limit-Header (`vom Anbieter bestätigt`) |
| Mistral | OpenAI-kompatibel | Free-Tier nach Bestätigung | ja | ja | nicht veröffentlicht → `UNKNOWN` |
| Hugging Face Inference Providers | OpenAI-kompatibel (Router) | Free-Tier nach Bestätigung | ja | ja | kleines Monatsguthaben → `UNKNOWN` |
| Ollama Cloud | OpenAI-kompatibel | Free-Tier nach Bestätigung | **nein** | ja | nicht veröffentlicht → `UNKNOWN` |
| **Ollama im Cloud-Runner** | OpenAI-kompatibel (lokal im Worker) | kostenlos, kein Konto | – | ja | keine API-Limits; CPU, 16 GB RAM, Kontext 16 384 |
| Ollama auf eigenem PC | OpenAI-kompatibel | kostenlos | – | optionaler lokaler Worker | eigene Hardware |
| Eigener Endpunkt | OpenAI-kompatibel (nur öffentliche HTTPS-URL) | nur nach Bestätigung „kostenlos“ | je nach Server | ja | `UNKNOWN` |
| GitHub Models | – | **blockiert: am 30.07.2026 eingestellt** | – | – | [Changelog](https://github.blog/changelog/2026-07-30-github-models-is-now-retired/) |
| OpenAI, DeepSeek, Kimi, Together, Cerebras | OpenAI-kompatibel | kostenpflichtig → im Zero-Cost-Modus blockiert | – | – | – |

## Routing

Pro Schritt wählt der Router aus den aktivierten Modellen: Pflichtfähigkeiten (z. B. Tool Calling) → Kostenpolitik → Erreichbarkeit in der Umgebung (Browser/Runner) → Ressourcenstatus (Kontingent, 429-Sperre) → Bewertung (Qualität, Geschwindigkeit, Spielraum). Bei 429 oder erschöpftem Kontingent wechselt der Agent automatisch auf eine **gleichwertige kostenlose** Alternative; ein Modell ohne Tool Calling ersetzt nie ein Agentenmodell (CI-getestet). Ohne Alternative pausiert der Auftrag gesichert bis zum Reset.

## Modellinstallation (Open Weights)

1. **Katalog**: Hugging Face Hub (GGUF), echte Dateigrößen je Quantisierung.
2. **Download**: erst im Worker, direkt von Hugging Face (`ollama pull hf.co/<repo>:<quant>`).
3. **Speicherung**: Actions-Cache des Projekt-Repos (max. 10 GB, Verfall nach 7 Tagen ohne Nutzung).
4. **Registrierung**: Eintrag im Modellverzeichnis (`models/…`).
5. **Inferenz**: nach dem Download prüft der Runner die Fähigkeiten über `ollama /api/show`; Modelle ohne Tool-Unterstützung werden für Agenten nicht verwendet.
