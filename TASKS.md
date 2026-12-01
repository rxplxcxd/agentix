# TASKS

Status: `[x]` erledigt und getestet · `[~]` umgesetzt, nur teilweise testbar · `[ ]` offen · `[!]` blockiert

## Phase 1–2 – Audit und Architektur
- [x] Repository-Audit (PROJECT_STATUS.md §1), Free-Tier-Recherche (COST_MATRIX.md), Zielarchitektur, Entscheidungen

## Phase 3 – Agenten-Engine
- [x] Datenmodell (Runs, Tasks, Events, Checkpoints, Journal, Agents, Artifacts, Workers, Usage)
- [x] Orchestrator mit Planung, Abhängigkeiten, Validierung, Nachfassen bei offenen Aufgaben
- [x] Lease/Heartbeat (Transaktion, Konkurrenztest), versionierte Checkpoints mit Integritätsprüfung, Recovery, Idempotenz-Journal
- [x] Self-Chaining und kontrolliertes Pausieren vor Limits (Tages-/Kettenbudget)
- [x] Subagents als eigenständige Instanzen, parallel, mit Datei-Locks
- [~] Self-Chaining per `workflow_dispatch` – Logik implementiert; ein echter Kettenlauf über 6 h wurde nicht ausgeführt

## Phase 4 – Model Hub & Ressourcen
- [x] Provider-Registry mit Quellen, Prüfdatum, gemessener CORS-Fähigkeit; GitHub Models als eingestellt blockiert
- [x] Kostenpolitik, Resource Gate, Schwellen, Reservierungen, Prognose, 429-Sperre, Live-Header
- [x] Router mit Fähigkeitsprüfung und automatischem kostenlosen Ersatz
- [x] Kataloge OpenRouter/Hugging Face (CI mit echten Daten), Provider-Listen
- [x] Ollama im Runner (Installation, GGUF-Download, Inferenz – CI)
- [~] Gemini/Groq/Mistral/OpenRouter-Inferenz: Adapter implementiert, echte Aufrufe brauchen deinen Schlüssel (Test über den Setup-Assistenten)

## Phase 5 – Tools
- [x] File, Archive, Download, Python, Node, Befehle, Git (lokal getestet)
- [x] Browser-Automation, Web-Vorschau Desktop/iPhone (Playwright, lokal getestet)
- [x] Websuche Wikipedia, fetch_url (CI)
- [x] Blender: Szene per Skript + Cycles-Rendering (CI)
- [~] Unreal: Analyse, C++-Gerüst, INI getestet; Build/Test nur mit installierter Engine (nicht testbar ohne Engine)
- [~] GitHub-Push/PR/Issue: Logik + Idempotenz implementiert; gegen echtes GitHub erst im Betrieb (Push gegen lokales Remote getestet)
- [ ] Godot/Unity/C#/PDF/Datenbank-Runner (geplant, in der UI als „geplant“ gekennzeichnet)

## Phase 6–7 – UI/UX und Live-Agent
- [x] Designsystem, Navigation (Desktop-Sidebar, iPhone-Drawer), Chat mit Streaming, Scrollverhalten
- [x] Live-Timeline, aufklappbare Gruppen, Datei-Aktivität + Diff, Aufgabenbaum, Subagent-Dashboard, Ergebnisgalerie, Checkpoints, Ressourcen-Panel im Chat
- [x] Model Hub, Ressourcen-Dashboard, Automatisierungen, Einstellungen, Setup-Assistent
- [~] Visuelle Prüfung auf echtem iPhone/WebKit: getestet mit Chromium im iPhone-15-Pro-Profil; Safari/WebKit nicht verfügbar in der Testumgebung

## Phase 8 – Tests
- [x] Unit, Integration, Emulator, Browser-E2E, Online-CI (siehe PROJECT_STATUS.md §3)

## Phase 10 – Master Supervisor & Modellübergabe
- [x] Kompatibilitäts-Engine, Übergabepaket v1, Auslöser, Modi auto/ask/lock, Validierung, QA, Recovery (10 Runner-Abnahmetests, 8 Unit-Tests)
- [x] Oberfläche: Modellauswahl-Karte, Reiter „Modelle“, Wechselmodus je Auftrag und als Standard
- [~] Ask-Modus-Auswahl in der App: Schreibpfad getestet (Runner-Test setzt dieselben Felder), kein eigener Browser-Test

## Phase 11 – Integration Hub
- [x] MCP-Client (SDK v2, 2026-07-28 + 2025), stdio/HTTP/SSE, API-Adapter, Tool Registry, Berechtigungen, Journal, Timeline, Monitoring, Zero-Cost (3 Runner-Abnahmetests mit echten MCP-Servern, Regeltests)
- [x] Integration Store mit Katalog, Detailseiten, Installation, Schlüsseln, Browser-/Worker-Test, Registry-Suche, eigener Server, JSON-Import (Browser-Test)
- [~] OAuth (PKCE) über das MCP-SDK: umgesetzt, gegen echte Anbieter (Notion, Linear …) noch nicht getestet
- [~] Katalogeinträge mit Anbieterkonto (GitHub-Docker, Notion, Linear, Supabase …): Konfiguration aus Herstellerangaben, echter Test erst mit deinem Konto

## Phase 12 – UX
- [x] Schreibmaschinen-Effekt, Befehlspalette, Anweisungen an laufende Agenten, Weiterarbeiten, Vorlagen, Benachrichtigungen, Bericht-Export
- [x] Layout-Prüfung aller Seiten (iPhone + Desktop) als automatischer Test

## Phase 9 – Deployment
- [x] CI-Workflow, Pages-Workflow, Worker-Workflow-Vorlage, Dokumentation
- [ ] Manuelle Schritte des Nutzers (SETUP.md): Firestore-Regeln veröffentlichen, Anmeldearten aktivieren, Token/Repository/Provider einrichten
