# Provider- und Modellunterstützung

Die Benutzeroberfläche und die Schlüsselverwaltung sind providerneutral. Cloud-Modelle und lokale Modelle sind getrennt: der Provider führt Cloud-Inferenz aus, Ollama lädt lokale Gewichte auf den PC. Modelllisten kommen live vom tatsächlichen Provider-Endpunkt. Der lokale Model Hub durchsucht außerdem Ollamas öffentlichen Katalog und lädt Variantendaten.

## Unterstützte Provider

| Provider | Adapter | Modelldiscovery | Verwendung |
|---|---|---|---|
| Google AI Studio / Gemini | Gemini `generateContent` | Gemini-Modellliste, nur chatfähige Modelle | API-Key und Modell in der Maske; kann als automatisch abgesicherter Fallback dienen, wenn FREE_ONLY bestätigt ist und kein Limit erkannt wurde. |
| OpenAI | OpenAI-kompatibel | `/models` | API-Key plus vom Anbieter gemeldete Modell-ID. |
| OpenRouter | OpenAI-kompatibel | `/models`; unter FREE_ONLY nur `:free`-Modelle | API-Key; `openrouter/free` ist ebenfalls zugelassen. Keine kostenpflichtigen Modell-IDs im Chat. |
| Groq | OpenAI-kompatibel | `/models` | API-Key und verfügbare Modell-ID. |
| DeepSeek | OpenAI-kompatibel | `/models` | API-Key und verfügbare Modell-ID. |
| Kimi / Moonshot AI | OpenAI-kompatibel, `https://api.moonshot.ai/v1` | `/models` | API-Key und verfügbare Modell-ID. |
| Together AI | OpenAI-kompatibel | `/models` | API-Key und verfügbare Modell-ID. |
| Cerebras | OpenAI-kompatibel | `/models` | API-Key und verfügbare Modell-ID. |
| Hugging Face Inference Providers | OpenAI-kompatibler Router | `/models` | API-Key und verfügbare Modell-ID; Hugging Face-Zugang wird nicht pauschal als kostenlos gewertet. |
| Eigener Provider | OpenAI Chat Completions kompatibel | `/models`, sofern vom Endpunkt unterstützt | Benutzerdefinierter Name, öffentliche HTTPS-Basis-URL, API-Key und Modell-ID. Private/Loopback-Ziele und Redirects werden blockiert. |
| Ollama | Lokale Ollama API | installierte und laufende Modelle | Läuft auf dem PC. Der Model Hub kann Modelle aus der Ollama Library laden, testen, verwenden, stoppen und löschen. |

OpenRouter, DeepSeek und Kimi-Endpunkte werden durch die OpenAI-kompatible Abstraktion angesprochen; Gemini verwendet seinen eigenen Adapter. Ein beliebiger API-Key reicht nicht für ein proprietäres, inkompatibles Protokoll: dafür ist ein zusätzlicher Adapter nötig.

## Einrichtung in der App

1. Starte `start-freiraum.bat` und öffne **KI einrichten**.
2. Verbinde den PC mit einem Klick und richte den lokalen verschlüsselten Schlüsselspeicher ein.
3. Wähle den Provider oder „Eigener OpenAI-kompatibler Anbieter“.
4. Lade die Modellliste vom echten Provider-Endpunkt oder trage die genaue Modell-ID ein.
5. Gib den Schlüssel ausschließlich im Passwortfeld ein. Er wird lokal mit AES-256-GCM verschlüsselt abgelegt.
6. Bestätige „kostenlos“ nur, nachdem du die Konditionen für genau diesen Provider, dieses Modell und dein Konto geprüft hast. Ohne Bestätigung bleibt der Provider blockiert.
7. Öffne **Model Hub → Cloud-Modelle → Modelle synchronisieren** und wähle ein Cloud-Modell für den Chat. Für lokale Modelle öffne **Ollama Store**, suche zum Beispiel nach Qwen oder Llama, lade Varianten, prüfe die Größenangabe und wähle **Installieren**. Der echte Downloadfortschritt erscheint in der App; nach erfolgreichem Pull wird das Modell für den Chat ausgewählt.

## Nutzung und Free-Tier-Status

Der PC-Dienst protokolliert keine Prompts oder Antworten. Er zählt Anfragen und, wenn die Antwort es meldet, Input-/Output-Tokens pro Provider und Modell. Ein Provider-Limit (z. B. HTTP 429) pausiert das betroffene Modell; du kannst den Status nach einer manuellen Prüfung beim Provider zurücksetzen.

Diese Messung ist **keine** genaue Anzeige des verbleibenden Free-Tiers: Anbieterlimits variieren nach Modell und Projekt, können geändert werden und können auch außerhalb dieser App verbraucht werden. Der Model Hub zeigt gemeldete Eigenschaften und erfindet keine Qualitätseinstufungen. Preise und Kostenstatus bleiben unbekannt, außer ein Provider gibt eine eindeutige Information zurück oder der Anwender bestätigt sie. Gemini-Limits lassen sich in [Google AI Studio](https://aistudio.google.com/rate-limit) ansehen.

Wenn ein anderes Modell fehlschlägt, wird Gemini nur dann automatisch als Fallback versucht, wenn ein Gemini-Key gespeichert, Provider und Free-Only-Zugang aktiviert, ein Modell gesetzt und kein Gemini-Limit erkannt wurde. Wenn Gemini selbst ein Limit meldet, wird es pausiert. Die App schaltet nie automatisch auf einen anderen kostenpflichtigen Provider um.

## Formatgrenzen

- Cloud-Modelle werden beim gewählten Cloud-Provider ausgeführt; ihre Gewichte werden nicht über den Model Hub auf diesen PC geladen.
- Hugging Face-Suchergebnisse sind Entdeckungsdaten. Eine Repository-ID beweist weder eine kostenlose Inferenz-API noch lokale Kompatibilität oder eine geeignete Lizenz.
- Der Local Model Manager durchsucht Ollama.com und installiert gewählte Ollama-Library-Varianten. Größenangaben stammen aus Ollamas Katalog und können variieren; den verfügbaren lokalen Speicher prüfst du vor dem Start. Beliebige GGUF-/Safetensors-Dateien und eine generische `llama.cpp`-Runtime sind noch nicht integriert.
- Ein OpenAI-kompatibler Endpoint garantiert nicht, dass jedes Modell dieselben Tool-Calling-, Vision- oder Kontextfähigkeiten besitzt. Der Provider muss die Funktion tatsächlich unterstützen.

## Externe technische Referenzen

- [OpenRouter: Free models und Modell-IDs](https://openrouter.ai/collections/free-models)
- [Kimi/Moonshot: OpenAI-kompatibler API-Endpunkt](https://www.kimi.ai/code/docs/en/kimi-code-cli/configuration/providers)
- [Google Gemini: Rate Limits](https://ai.google.dev/gemini-api/docs/rate-limits)
- [Google Gemini: Preise und Free Tier](https://ai.google.dev/gemini-api/docs/pricing)
