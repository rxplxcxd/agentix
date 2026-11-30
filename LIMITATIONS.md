# Aktuelle Grenzen

## Hosting und lokale Ausführung

GitHub Pages stellt die statische PWA bereit. Es betreibt weder die Agenten-Engine noch einen Windows-Worker. Für Modellaufrufe muss der Freiraum Local Worker auf dem Gerät laufen, dessen Browser die App verwendet. Ein Telefon kann daher nicht automatisch den Worker eines anderen PCs über GitHub Pages erreichen. Firebase synchronisiert Workspace-Daten, nicht lokale Modellgewichte, Worker-Prozesse oder beliebige Projektordner.

GitHub Pages und Firebase Spark haben Limits und Bedingungen, die sich ändern können. „Forever free“ ist kein dauerhaftes oder unbegrenztes Serviceversprechen. GitHub Pages Free setzt außerdem ein öffentliches Repository voraus.

## Provider und KI-Aufrufe

Der Local Worker unterstützt derzeit Gemini, OpenRouter, Groq, DeepSeek, Together AI, Cerebras und Hugging Face Inference Providers. Neue Provider benötigen eine konkrete Adapterimplementierung. Eine universelle Laufzeit für jedes Modell oder jeden Anbieter ist noch nicht vorhanden. Verfügbare Modelle und Kontingente hängen von den aktuellen Anbieter-APIs ab.

`FREE_ONLY` blockiert Cloud-Aufrufe, bis der Nutzer den Gratiszugang eines Providers ausdrücklich bestätigt. OpenRouter erfordert dafür außerdem eine Modell-ID mit `:free`. Die App kann weder Rechnungsdaten noch verbleibendes Kontingent verlässlich abrufen und kann nicht garantieren, dass ein Anbieter ein Gratisangebot beibehält. Im Zweifelsfall bleibt der Cloud-Aufruf blockiert.

Ein echter Modellaufruf wurde ohne einen persönlichen Anbieter-Key nicht gegen ein Konto verifiziert. Modelltests und Provider-Tests benötigen eine selbst eingetragene, gültige Konfiguration. API-Keys nicht in den Chat, das Git-Repository oder ein Frontend-Environment-File eintragen.

## Lokale Modelle und Hardware

Der Model Hub durchsucht Hugging Face und verwaltet Installationen über Ollama. Er unterstützt derzeit keinen allgemeinen GGUF-/Safetensors-Downloader, keine llama.cpp-Verwaltung und keine automatische GPU-/VRAM-Erkennung. Die Hardwareansicht liest CPU und RAM vom Worker; GPU/VRAM sowie eine belastbare Kompatibilitätsbewertung bleiben unbekannt.

Vor einer Ollama-Installation müssen Ollama, das konkrete Modell, Downloadgröße und ausreichender Speicher auf dem PC verfügbar sein. Ein Hugging-Face-Eintrag bedeutet nicht, dass das Modell in Ollama ausführbar ist. Tatsächlicher Modell-Download und Inferenztest sind erst möglich, wenn Ollama installiert ist und auf dem Gerät läuft.

## Agenten-Engine und Software-Runner

Agentenläufe sind browsergebunden und auf sechs Modell-/Werkzeugrunden je Lauf begrenzt. Checkpoints und eine manuelle Wiederaufnahme sind vorhanden; eine permanente Queue mit autonomer Weiterarbeit nach Tab-Schließen, Hintergrund-Worker, Scheduling, Recovery nach Prozessabsturz oder Multiuser-Leases fehlen.

Die vorhandenen Agentenwerkzeuge lesen und bearbeiten App-eigene Projekte, Notizen und Aufgaben. Es gibt noch keine Runner für Python, Blender, Unreal Engine oder GitHub, keine Screenshots aus externen Programmen und keine echten Live-Previews dieser Programme.

## Anmeldung und Daten

Google-Auth und Firestore sind im Frontend vorbereitet. Der tatsächliche Login und die Synchronisierung hängen davon ab, dass Google Auth, autorisierte Domains, Firestore und die Regeln im Firebase-Projekt aktiviert wurden. Realtime Database wird nicht genutzt. Die Firestore-Regeln wurden mit dem Emulator auf Syntax geprüft; ein vollständiger eingeloggter Lese-/Schreibtest in deinem Firebase-Projekt wurde nicht ausgeführt.

Firebase trennt persönliche Daten über UIDs. Teamfreigaben, Rollen, geteilte Projekte, Konfliktauflösung bei parallelen Änderungen und automatische versionierte Backups sind nicht implementiert.

## Oberfläche und PWA

Die Oberfläche bietet responsive Seiten, Dark-/Light-Theme-Grundlagen und reduzierte Animationen für `prefers-reduced-motion`. Agentenaktivitäten zeigen App-Ereignisse, keine privaten Modellgedanken. Die UI besitzt noch keine echte Push-Benachrichtigungsinfrastruktur, virtuelle lange Listen oder Vorschauen für externe Runner-Ergebnisse.
