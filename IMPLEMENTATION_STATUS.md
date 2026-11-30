# Implementierungs- und Prüfstatus

Stand: 30. November 2026

## In diesem Stand implementiert

- Responsive PWA mit Chats, Projekten, Aufgaben, Model Hub, Providerverwaltung, Ressourcen und Einstellungen. Playfair Display ist lokal eingebunden; Dark/Light/System und `prefers-reduced-motion` sind unterstützt.
- GitHub Actions baut und veröffentlicht die statische PWA nach GitHub Pages.
- Windows-Einstieg per Doppelklick auf `start-freiraum.bat`: prüft Node.js 22+, startet den PC-Dienst verborgen, öffnet die PWA und speichert keine Keys in GitHub. Der lokale Dienst lässt sich in der App stoppen.
- Ein-Klick-Verbindung zwischen der Pages-Origin und localhost; Provider-Tresor mit Scrypt-Keyableitung und AES-256-GCM. Das Speicherpasswort wird in der PWA eingegeben und nicht in Dateien abgelegt.
- Provideradapter: Google AI Studio/Gemini, OpenAI, OpenRouter, Groq, DeepSeek, Kimi/Moonshot, Together AI, Cerebras und Hugging Face Inference Providers.
- Mehrere benutzerdefinierte OpenAI-kompatible Provider mit Name, öffentlicher HTTPS-Basis-URL, API-Key und Modell-ID. Private/Loopback-Ziele und HTTP-Redirects werden blockiert.
- Provider-Modelllisten aus dem tatsächlichen `/models`- oder Gemini-Model-Endpunkt und Auswahl im Model Hub. Provider, Modell und Key bleiben getrennte Konfigurationen.
- `FREE_ONLY`: Cloud-Anbieter bleiben bis zur ausdrücklichen Benutzerbestätigung gesperrt. OpenRouter akzeptiert nur `:free` und `openrouter/free`. Es gibt keinen automatischen kostenpflichtigen Providerwechsel.
- Gemini-Fallback: wird bei Fehlern des ausgewählten anderen Modells nur dann versucht, wenn Gemini gespeichert, aktiviert, als kostenlos bestätigt und für das konfigurierte Modell nicht wegen HTTP 429 pausiert ist.
- Nutzungserfassung pro Provider/Modell: Anfragezahlen und gemeldete Input-/Output-Tokens, ohne Prompts oder Antworten zu protokollieren. Bei HTTP 429 wird dieses Modell pausiert; die UI verlinkt für Gemini zu AI Studio. Verbleibendes externes Kontingent wird korrekt als unbekannt angezeigt.
- Ollama-Verwaltung: lokale Modelle erkennen, aus der Ollama Library herunterladen, testen/laden, im Chat verwenden, entladen und entfernen. Hugging Face-Suche dient der Modellentdeckung und behauptet keine lokale Kompatibilität.
- Ollama Store in der PWA: Ollama-Katalogsuche, Variantenliste mit Größen-/Kontexthinweisen, manuelle Modell-ID als Ausweichweg und echtes Download-Streaming über den lokalen Worker.
- Google-Login und UID-getrennter Firestore-Workspace-Sync im Client; Firebase-Webkonfiguration ist öffentliche Client-Konfiguration, kein Admin-Key.
- Lokale Chat-/Projekt-/Aufgabenhaltung, Export/Import und begrenzter Agentenlauf mit App-internen Werkzeugen, Checkpoints und Freigaben.

## In diesem Stand tatsächlich geprüft

- `npm run build -- --base=/agentix/` erfolgreich (TypeScript und Vite). Es bleibt eine Vite-Warnung wegen eines JavaScript-Bundles über 500 kB.
- `node --check worker/server.mjs` erfolgreich.
- Windows-Startskripte mit PowerShell-AST-Parser auf Syntax geprüft.
- Worker-Katalogintegration gegen Ollama.com erfolgreich: `qwen3.5` gefunden, Tagliste mit 40 Varianten geladen und Größenangaben für konkrete Varianten aus der echten Library-Seite zurückgegeben.
- Isolierter Worker-Integrationstest mit temporärem Datenspeicher und Dummy-Keys: Version/Status, nicht zugelassene Origin abgewiesen, App-Verbindung, Tresorentsperrung, Registry für OpenAI/Gemini/Kimi/OpenRouter/DeepSeek/Groq/Together/Cerebras/Hugging Face, eigener HTTPS-Provider registriert, OpenRouter-Paid-ID durch `FREE_ONLY` blockiert, Dummy-Keys nicht im API-Resultat oder Klartext gespeichert, App-Shutdown erfolgreich.
- Tatsächliche lokale Ollama-Verbindung: Worker erkennt Ollama `0.40.19`; Ollama meldet **0 installierte Modelle**. Deshalb konnten Download, Modellstart und Inferenz noch nicht end-to-end geprüft werden.

## Nicht geprüft oder derzeit nicht verfügbar

- Kein echter Cloud-Provider-Key wurde verwendet. Der Gemini-Key, der im Chattext und Bild veröffentlicht wurde, wurde nicht in das Repository oder den Worker übernommen. Vor Verwendung muss er in AI Studio widerrufen und neu erstellt werden.
- Keine echte Gemini-, OpenAI-, OpenRouter-, DeepSeek- oder Kimi-Inferenz. Dazu muss ein neuer gültiger Provider-Key lokal in die Maske eingegeben werden; eine isolierte Worker-Prüfung ist kein Nachweis für das Anbieter-Konto.
- Die Cloud-Provider-Modellkataloge wurden ohne echte Schlüssel nicht live gegen OpenRouter, Gemini, DeepSeek oder Kimi getestet. Ollama-Katalogsuche und Variantenabfrage wurden dagegen live getestet.
- Keine echte Ollama-Modellinstallation oder Inferenz, weil derzeit 0 Modelle installiert sind.
- Keine Browser-Visual-QA auf der Produktionsseite und kein echter Google-Login/Firestore-Lese-/Schreibtest gegen Firebase in diesem Lauf.
- Provider-Restkontingente und tatsächliche Kosten werden nicht von Anbietern abgerufen. Die App misst nur Aufrufe über diesen PC-Dienst; Nutzung außerhalb der App ist unsichtbar. Ein erkanntes Limit wird nicht als konkrete Restmenge dargestellt.

## Noch fehlend aus den Gesamtanforderungen

- Persistente autonome Task-Queue, Continuous Task Execution, Browser-übergreifende Recovery, Heartbeat und Prozess-Recovery.
- Software-Runner für Python, Blender, Unreal Engine und GitHub-Aktionen; echte Screenshots, Live-Preview und Dateivorschauen dieser Runner.
- Beliebige GGUF-/Safetensors-Installation, llama.cpp-Runtime und automatische Hardware-/VRAM-Kompatibilitätsprüfung.
- Teamrollen, gemeinsame Projekte und Multiuser-Leases für parallele Agentenläufe. Firebase speichert derzeit persönliche UID-Workspaces, aber keine gemeinsame Agentenlaufzeit.
- Exakte providerweite Kosten- und Kontingentdaten. Eine Google-AI-Studio-Projektverknüpfung zu Billing oder externe Key-Nutzung ist für die App nicht auslesbar.
- Durchgängiges Live-Streaming und lange virtualisierte Aktivitätslisten.

## Manuelle nächste Schritte

1. In Google AI Studio das geteilte Gemini-Key widerrufen. Neues Key nur in **KI einrichten** eingeben.
2. ZIP des Repositorys herunterladen, entpacken, Node.js 22+ installieren und `start-freiraum.bat` doppelklicken.
3. In der PWA den PC verbinden, lokales Speicherpasswort festlegen und gewünschte Provider-Keys in der Maske eingeben. Das kostenlose Kontingent jedes Modells vor der Free-Only-Bestätigung beim Anbieter prüfen.
4. Für lokale Modellinferenz mindestens ein Ollama-Modell im Model Hub installieren. Auf diesem PC ist Ollama bereits erreichbar, aber die Modellliste ist leer.
5. Firebase Auth/Firestore-Regeln nur aktivieren und veröffentlichen, wenn Google-Login und Sync gewünscht sind.

Eine vollständige Bedienungsanleitung steht in [START_HERE.md](START_HERE.md). Die Providergrenzen sind in [PROVIDERS.md](PROVIDERS.md) festgehalten.
