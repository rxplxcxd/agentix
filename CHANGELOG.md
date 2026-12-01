# Changelog

## 2.0.0 – 01.12.2026 (Branch `claude/brave-bell-x2lf6p`)

### Neu
- **Cloud-only-Architektur**: Firestore als dauerhafte Task-Engine (Aufträge, Aufgabenbaum, gebündelte Ereignisse, versionierte Checkpoints, Ausführungsjournal, Verbrauchsbuch), kurzlebige Worker in GitHub Actions mit Lease, Heartbeat, Sitzungsgrenze und Self-Chaining.
- **Agenten-Engine**: Orchestrator mit Planung (Abhängigkeiten, Prioritäten, Validierung), eigenständige Subagents mit Datei-Locks, Freigaben, Modi mit echter Wirkung (Think Harder, Deep Research, Coding, Debugging, Planning, Document Analysis, Web Research, Architecture Review, Autonomous), Kontextverdichtung, Recovery ohne Original-Konversation, idempotente externe Aktionen.
- **Werkzeuge**: File/Archive/Download Manager, Python/Node/Befehle, Git/GitHub, Websuche/Webseiten, Playwright-Browser und Web-Vorschau, Blender (headless Cycles), Unreal (Analyse, C++, INI, Build mit Engine), FFmpeg, Ergebnisgalerie.
- **Resource Manager** als Pflicht-Gate mit Zero-Cost-Politik, Schwellen, Reservierungen, Prognosen, Live-Headern und Datenqualitäten; Ressourcen-Dashboard und Limit-Panel im Chat.
- **Model Hub** (OpenRouter, Hugging Face GGUF, Provider-Listen) und **Ollama-Laufzeit im Cloud-Runner**.
- **Komplett neue PWA** (Preact, iOS first): Chat mit Streaming, Live Activity Timeline mit aufklappbaren Gruppen, Arbeitsbereich (Aktivität, Aufgaben, Agenten, Dateien mit Diff, Ergebnisse, Checkpoints, Ressourcen), Setup-Assistent ohne Terminal, Automatisierungen mit Zeitplan-Wächter, Dark/Light/System, Reduced Motion, Safe Areas, PNG-Homescreen-Icons.
- **Optionaler lokaler Worker** (derselbe Runner, Start per Doppelklick).
- Einmalige Übernahme von Chats der Vorgängerversion.
- Tests: Unit, Integration (inkl. SIGKILL-Recovery), Firestore-Emulator, Browser-E2E (iPhone), Online-CI.

### Korrigiert (durch Tests gefunden)
- Transaktionale Firestore-Lesezugriffe blockierten → `batchGet`.
- Schwebender Arbeitsbereich-Knopf verdeckte Auftragssteuerung; Recovery-Knopf aktualisierte sich nicht bei abgelaufener Lease.
- Optionaler Setup-Schritt zeigte ein zweites Tresorformular; leerer Chat scrollte die Überschrift weg; verschachtelte Sheets wurden abgeschnitten; lange Titel überlagerten Icons.
- Bestätigte kostenlose Eigen-Endpunkte wurden als Ersatzmodell abgelehnt.
- **GitHub Models** (am 30.07.2026 von GitHub eingestellt) als eingestellt markiert und blockiert.

### Entfernt
- Alte Vanilla-UI (`src/main.ts` u. a.), lokaler Windows-Dienst `worker/server.mjs` und Startskripte (ersetzt durch den Runner im lokalen Modus), veraltete Dokumente (START_HERE, IMPLEMENTATION_STATUS, REQUIREMENTS, API_KEYS, TROUBLESHOOTING → SETUP.md).

## 0.1.0 – vor dem Umbau
Freiraum: lokale PWA mit IndexedDB, Firebase-Sync, Windows-PC-Dienst für Provider und Ollama.
