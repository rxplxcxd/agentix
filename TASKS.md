# TASKS

Status: `[x]` erledigt und getestet · `[~]` in Arbeit · `[ ]` offen · `[!]` blockiert (Grund angegeben)

## Phase 1 – Audit
- [x] Repository vollständig analysiert → PROJECT_STATUS.md §1

## Phase 2 – Cloud-Architektur
- [x] Free-Tier-Recherche → COST_MATRIX.md
- [x] Zielarchitektur → ARCHITECTURE.md, Entscheidungen → DECISIONS.md

## Phase 3 – Agenten-Engine
- [ ] Datenmodell (Runs, Tasks, Events, Checkpoints, Journal, Agents, Artifacts, Workers, Usage)
- [ ] Orchestrator mit Tool-Loop, Planung, Subtasks, Validierung
- [ ] Lease/Heartbeat, Checkpoints (versioniert, atomar), Recovery, Idempotenz-Journal
- [ ] Self-Chaining und kontrolliertes Pausieren vor Limits
- [ ] Subagents (eigenständige Instanzen, parallel, Datei-Locks)

## Phase 4 – Model Hub & Ressourcen
- [ ] Provider-Registry + Adapter (OpenAI-kompatibel, Gemini, GitHub Models, Ollama)
- [ ] Kostenpolitik ZERO_COST/FREE_ONLY, Resource Gate, Schwellen, Reservierungen, Prognose
- [ ] Router mit Fähigkeitsprüfung
- [ ] Katalog: Hugging Face, OpenRouter, GitHub Models, Provider-`/models`

## Phase 5 – Tools
- [ ] File Manager, Archive Manager, Download Manager
- [ ] Python/Node Runner, Shell (argv, ohne Shell-Interpretation)
- [ ] GitHub/Git Manager
- [ ] Browser Automation (Playwright), Web-Recherche
- [ ] Blender Runner, Unreal Runner (ehrliche Fähigkeitsgrenzen)

## Phase 6/7 – UI/UX & Live-Agent
- [ ] Designsystem, Navigation (iOS first), Chat mit Streaming
- [ ] Live-Timeline mit aufklappbaren Gruppen, Tool-Details, Datei-Aktivität + Diff
- [ ] Aufgabenbaum, Subagent-Dashboard, Ergebnisgalerie, Checkpoints, Ressourcen-Panel im Chat
- [ ] Model Hub, Ressourcen-Dashboard, Automatisierungen, Einstellungen, Setup-Assistent

## Phase 8 – Tests
- [ ] Unit, Integration (Firestore-Emulator), Recovery (Kill-Test), Tools, Rules, E2E (iPhone-Viewport)

## Phase 9 – Deployment
- [ ] CI-Workflow, Worker-Workflow-Vorlage, Pages-Workflow, Dokumentation
