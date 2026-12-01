# Architektur – Agentix (Cloud-only, Zero-Cost)

## 1. Grundidee

Die Agentenarbeit ist **von jeder einzelnen Ausführungsumgebung entkoppelt**. Der dauerhafte Zustand (Aufträge, Aufgabenbaum, Checkpoints, Ereignisse, Ausführungsjournal, Verbrauch) liegt in **Cloud Firestore**. Ausführende Worker sind kurzlebig, austauschbar und dürfen jederzeit enden. Ein Worker übernimmt einen Auftrag nur über eine **Lease** (Mietvertrag mit Ablaufzeit), arbeitet, sichert Checkpoints und gibt ab. Ein anderer Worker setzt später am letzten gültigen Checkpoint fort.

```text
┌──────────────── Browser / iPhone (PWA auf GitHub Pages) ────────────────┐
│ Chat · Live-Timeline · Aufgabenbaum · Subagents · Dateien/Diffs ·        │
│ Ergebnisgalerie · Checkpoints · Ressourcen · Model Hub · Setup-Assistent │
│   ├─ Direkter Chat → Provider-API (nur CORS-fähige, freigegebene)        │
│   ├─ Resource Gate (gleicher Code wie im Worker)                         │
│   └─ GitHub REST (Setup, Secrets, Dispatch, Ergebnisdateien)             │
└───────────────┬───────────────────────────────┬──────────────────────────┘
                │ Firestore SDK (Realtime)      │ workflow_dispatch
┌───────────────▼──────────────┐   ┌────────────▼─────────────────────────┐
│ Firebase (Spark, kostenlos)  │   │ GitHub Actions (Projekt-Repository)  │
│ Auth · Firestore             │◄──┤ Agentix Runner (Node 22)             │
│ users/{uid}/…                │   │  Orchestrator → Resource Manager →   │
│  runs, tasks, events,        │   │  Provider · Tools · Subagents        │
│  checkpoints, journal,       │   │  Checkpoint/Recovery · Lease · Chain │
│  agents, artifacts, usage,   │   └────────────┬─────────────────────────┘
│  workers, providers, models  │                │ git push (WIP-Commits,
└──────────────────────────────┘                │ Ergebnisdateien)
                                   ┌────────────▼─────────────────────────┐
                                   │ GitHub-Repository: Code, Branch      │
                                   │ agentix/<run>, Branch agentix-       │
                                   │ artifacts (Screenshots, Renderings)  │
                                   └──────────────────────────────────────┘
Optional: lokaler PC-Worker oder self-hosted Runner (gleicher Runner-Code).
```

## 2. Komponenten (wie gefordert)

| Komponente | Umsetzung | Ort |
|---|---|---|
| Cloud Task Manager | Firestore-Dokumente `runs/{runId}` + `tasks/{taskId}`; Statusmaschine | `src/core/tasks.ts`, `runner/store/*` |
| Task Queue | `runs` mit `status in (ready, paused, waiting)`, Priorität, `nextWakeAt`; Abfrage sortiert nach Priorität/Alter | `runner/queue.ts` |
| Worker Manager | `workers/{id}`: Heartbeat, Metriken, Sitzungsgrenze; Lease-Vergabe per Firestore-Transaktion mit `updateTime`-Vorbedingung; Dispatch über GitHub API; Self-Chaining | `runner/worker.ts`, `src/web/services/github.ts` |
| Provider Manager | Registry + Adapter (OpenAI-kompatibel, Gemini, GitHub Models, Ollama) | `src/core/providers/*` |
| Checkpoint Manager | versionierte Checkpoints (`seq`), atomarer Commit (Checkpoint + Run-Zeiger in einer Firestore-Transaktion), Git-WIP-Commit, SHA-256 der geänderten Dateien | `runner/checkpoint.ts` |
| Recovery Engine | erkennt abgelaufene Leases, lädt letzten gültigen Checkpoint, prüft Git/Checksummen, rekonstruiert Kontext ohne Original-Konversation | `runner/recovery.ts` |
| Resource Manager | Gate vor **jedem** Provideraufruf: Kostenpolitik, Kontingente, Schwellen, Reservierungen, Prognose | `src/core/resources/*` |
| Agent Orchestrator | Tool-Loop, Planung, Subagents, Modi, Statusmeldungen | `runner/orchestrator.ts`, `runner/agent.ts` |

**Architekturregel:** Agenten erhalten nie einen rohen Provider-Client. `createGatedModelClient()` liefert ausschließlich einen Client, der jeden Aufruf über `ResourceManager.guard()` führt (Kostenpolitik → Budget/Reservierung → Aufruf → Verbrauchsbuchung → Header-Auswertung).

## 3. Datenmodell (Firestore, pro Nutzer unter `users/{uid}`)

| Pfad | Inhalt | Schreibfrequenz |
|---|---|---|
| `settings/main` | Kostenpolitik, Resource Protection, Schwellen, Theme, Defaults | selten |
| `vault/main` | **clientseitig verschlüsselter** Secret-Blob (AES-GCM, PBKDF2) | selten |
| `projects/{id}` | Projekt inkl. verknüpftem Repository | selten |
| `chats/{id}` + `chats/{id}/messages/{id}` | Chat-Metadaten / Nachrichten | pro Nachricht |
| `providers/{id}` | Provider-Konfiguration ohne Secrets, Free-Bestätigung | selten |
| `models/{id}` | registrierte Modelle mit Fähigkeiten & Laufzeitstatus | selten |
| `runs/{id}` | Auftrag, Lease, Kontrolle (Pause/Abbruch/Priorität), Statistik, Checkpoint-Zeiger | Heartbeat ≈ 60 s |
| `runs/{id}/tasks/{id}` | Aufgabenbaum (Parent, Abhängigkeiten, Status, Tools, Validierung, Ergebnis) | pro Statuswechsel |
| `runs/{id}/events/{batch}` | Aktivitätsereignisse, **gebündelt** (ein Write pro Flush) | ≈ alle 2–4 s bei Aktivität |
| `runs/{id}/checkpoints/{seq}` | versionierter Zustand | pro Checkpoint |
| `runs/{id}/journal/{opKey}` | idempotentes Ausführungsjournal externer Aktionen | pro externer Aktion |
| `runs/{id}/agents/{id}` | Haupt- und Subagent-Instanzen | pro Statuswechsel |
| `runs/{id}/artifacts/{id}` | Ergebnis-Metadaten; Inhalt inline (≤ 200 KB) oder im Repo-Branch | pro Ergebnis |
| `workers/{id}` | Worker-Heartbeat und Metriken | ≈ 60 s |
| `usage/{tag}__{provider}__{model}` | Verbrauchsbuch (Requests, Tokens, letzte Rate-Limit-Header) | pro Modellaufruf (atomare Inkremente) |
| `reservations/{resourceKey}` | Reservierungen paralleler Agents | pro Reservierung |

Trennung der Datenarten: **Metadaten/Chat/Status** → Firestore · **Projektdateien** → Git-Repository · **große Ergebnisse** (Screenshots, Renderings, Builds) → Branch `agentix-artifacts` im Repository · **Modellgewichte** → nie in Firestore/Git; beim Inferenzanbieter oder im Actions-Cache des Workers · **temporäre Dateien** → Runner-Dateisystem (flüchtig) · **Logs** → gekürzt in Events, vollständig als Artefakt.

## 4. Lebenszyklus eines Auftrags (mehrstündig, mehrere Sitzungen)

1. Nutzer startet im Chat einen Agentenauftrag → `runs/{id}` (`ready`) + Chatnachricht.
2. Browser löst `workflow_dispatch` im Projekt-Repository aus (oder ein Cron-Wächter findet `ready`).
3. Runner startet, meldet sich (Firebase-Refresh-Token aus GitHub Secret → ID-Token), registriert `workers/{id}`.
4. Lease per Transaktion: nur wenn keine gültige Lease existiert.
5. Recovery: letzter Checkpoint laden, Git-Branch `agentix/<run>` auschecken, Checksummen prüfen, Journal lesen, Kontext rekonstruieren.
6. Orchestrator arbeitet: Plan → Aufgabenbaum → Tool-Aufrufe → Subagents → Validierung. Jede Aktion erzeugt ein Ereignis.
7. Checkpoints: nach jeder abgeschlossenen Teilaufgabe, alle N Tool-Aufrufe, vor riskanten Aktionen und vor Ressourcenende.
8. Ressourcenende naht (Sitzung ≥ Grenze − Sicherheitsreserve, Kontingent ≥ Schwelle): keine neuen Aufgaben, Checkpoint, WIP-Commit + Push, Lease freigeben, Status `paused`/`waiting` mit Grund.
9. Self-Chaining: Ist noch Laufzeitbudget vorhanden, startet der Runner per `workflow_dispatch` einen Nachfolger. Sonst wartet der Auftrag auf das nächste Reset-Fenster (`nextWakeAt`).
10. Absturz (Worker stirbt ohne Abmeldung): Lease läuft ab (Heartbeat fehlt) → nächster Worker übernimmt ab Schritt 4.

## 5. Idempotenz externer Aktionen

Vor jeder Aktion mit Außenwirkung (Push, PR, Issue, Workflow-Dispatch, Datei-Upload) wird `journal/{opKey}` mit `status: started` **exklusiv** angelegt (`currentDocument.exists=false`). Nach Erfolg `status: done` + Ergebnis. Bei Recovery: `done` → gespeichertes Ergebnis zurückgeben; `started` ohne `done` → externen Zustand prüfen (z. B. existiert der PR für den Branch schon?) bevor erneut ausgeführt wird. `opKey` = SHA-256 aus Run, Aufgabe, Tool und normalisierten Argumenten.

## 6. Multi-Model & Routing

Provider-Adapter: OpenAI-kompatibel (OpenRouter, Groq, Mistral, Hugging Face Router, Ollama Cloud, eigene Endpunkte), Gemini (nativ, mit Streaming und Thinking-Budget), Ollama im Runner (Binary aus den GitHub-Releases, GGUF direkt von Hugging Face, Kontext 16 384, Tool-Fähigkeit per `/api/show` verifiziert) und Ollama auf dem eigenen PC. GitHub Models war vorgesehen, wurde aber von GitHub am 30.07.2026 eingestellt (durch CI bestätigt) und ist blockiert. Router wählt pro Aufgabe nach Pflichtfähigkeiten (Tool Calling, Kontext, Vision), Kostenklasse (FREE_ONLY), Verfügbarkeit (429/Reset), verbleibendem Kontingent und Modusgewicht (Think Harder bevorzugt höhere Qualitätsstufe). Ersatz nur mit gleichen Pflichtfähigkeiten.

## 7. Model Hub – klare Trennung

1. **Katalogeintrag** (Discovery): Hugging Face Hub API, OpenRouter-Modellliste, GitHub-Models-Katalog, Provider-`/models`.
2. **Download**: findet nur in der Umgebung statt, die das Modell ausführt (Runner/PC), direkt von der Quelle.
3. **Speicherung der Gewichte**: Actions-Cache des Projekt-Repos (Runner) bzw. lokale Platte (PC); gehostete Modelle beim Anbieter. Nie Firestore/Git.
4. **Registrierung**: `models/{id}` mit Laufzeitzielen und Status je Umgebung.
5. **Inferenz**: nur wenn eine passende Laufzeit verfügbar und getestet ist.

## 8. Sicherheit

- Firebase Auth; Firestore-Regeln: ausschließlich `request.auth.uid == userId`, Allowlist der Sammlungen, Größenprüfungen.
- Secrets im Browser: AES-GCM-verschlüsselter Tresor (PBKDF2-SHA-256, 600 000 Iterationen); Passphrase verlässt das Gerät nie; Firestore speichert nur Chiffretext.
- Secrets für den Worker: GitHub Actions Secrets, im Browser per libsodium-Sealed-Box mit dem Repo-Public-Key verschlüsselt.
- Runner-Sandbox: Pfade auf den Arbeitsbereich begrenzt (Symlink- und `..`-Schutz), Kindprozesse ohne Shell (`argv`), bereinigte Umgebung ohne Tokens, Timeouts, Ausgabelimits, Archiv-Entpacken mit Zip-Slip- und Größen-Schutz.
- Tool-Berechtigungen: `read` · `write` · `execute` · `network` · `external` (Außenwirkung). `external` und destruktive Aktionen außerhalb des Arbeitsbranches benötigen Freigabe; Push nur auf `agentix/*`-Branches.
- Prompt-Injection: Tool-Ausgaben werden als nicht vertrauenswürdige Daten markiert; Freigabe- und Kostenregeln sind Code, nicht Prompt.
- Audit-Log: jedes Tool-Ereignis, jede Freigabe und jede blockierte Kostenaktion wird protokolliert.

## 9. Monitoring-Frequenzen

| Quelle | Intervall |
|---|---|
| Worker-Metriken (CPU/RAM/Disk) | lokal alle 15 s gemessen, alle 60 s geschrieben |
| Lease/Heartbeat | 60 s, Lease-Dauer 5 min (Vergabe per Firestore-Transaktion; Lesen in Transaktionen über `documents:batchGet`) |
| Rate-Limit-Header | bei jedem Aufruf (kostenlos, keine Zusatzanfrage) |
| Provider-Statusendpunkte (z. B. OpenRouter `/key`) | höchstens alle 10 min, nur bei aktiver Nutzung |
| Prognose | clientseitig beim Rendern aus Verbrauchsbuch |
| UI | Firestore-Listener nur für sichtbare Aufträge |

## 9a. Master Supervisor (Modellunabhängigkeit)
- Deterministische Steuerung im Runner (`runner/supervisor.ts`, `src/core/supervisor/*`). Übergaben nur an kontrollierten Punkten (zwischen Modellaufrufen, nach abgeschlossenen Werkzeugaufrufen).
- Ablauf: Checkpoint → Übergabepaket (`agentix.handoff/v1`, aus Aufgabenbaum, Checkpoint, Journal, Ereignissen, Git, Dokumentation) → Kompatibilitätsbewertung aller registrierten Modelle → Kostenprüfung (nie kostenpflichtig) → Auswahl nach Modus → neuer Kontext aus dem Paket → `confirm_handoff`-Validierung gegen den Plattformzustand → Fortsetzung → QA-Prüfung vor Abschluss.
- Persistenz: `runs/{id}.supervisor`, `runs/{id}.pendingModelSwitch`, `runs/{id}/handoffs/{seq}`; unterbrochene Übergaben werden beim nächsten Worker erkannt und mit Validierung abgeschlossen.
- Nutzersteuerung: `control.modelSwitchRequest`, `control.modelSwitchChoice`, `control.instructions` (Anweisungen werden am nächsten kontrollierten Punkt in den Verlauf übernommen und quittiert).

## 9b. Integration Hub
- `users/{uid}/integrations/{id}`: Manifest (bzw. Katalogverweis), Konfiguration, Secret-**Namen**, Berechtigungen, erkannte Werkzeuge, Status, Nutzung. Geheimnisse liegen nur im Browser-Tresor und als GitHub-Secrets (`AGENTIX_SECRET_INT_<ID>_<NAME>`).
- Runner (`runner/integrations.ts`): stdio-Server mit minimaler Umgebung (npm via npx mit fester Version, PyPI in eigener venv, OCI via docker), HTTP-Server mit SSRF-Prüfung; Discovery, Timeouts, 30-k-Ausgabelimit, Rate Limit, Reconnect, Schwärzung, Verbrauchsbuch (`int:<id>`).
- Tool Registry (`src/core/integrations/registry.ts`): native, MCP- und API-Werkzeuge mit einheitlicher ID; der Supervisor wählt pro Aufgabe die relevanten Integrationen, `discover_tools` schaltet weitere frei.
- Berechtigungen: Stufe aus Werkzeugname und Server-Hinweisen (Hinweise können nur verschärfen); Entscheidung auto/Freigabe/gesperrt je Stufe und Werkzeug; alles mit Außenwirkung läuft über das Ausführungsjournal.

## 10. Teststrategie

| Ebene | Inhalt | Wo |
|---|---|---|
| Unit | Kostenpolitik, Resource Manager (Schwellen, 429-Sperre, Live-Header, Reservierungen), Prognose, Router, Task-Engine, Ereignisgruppen, Modi, Sandbox, Archive, Firestore-Kodierung | `tests/unit` |
| Integration | echter Runner-Prozess: SIGKILL-Recovery auf frischem Klon, Freigaben, Zero-Cost-Blockade, 429-Modellwechsel; jedes Werkzeug einzeln | `tests/integration` |
| Emulator | Firestore-Regeln, Runner über Firestore-REST als Nutzer inkl. Lease-Konkurrenz und Recovery | `tests/emulator` |
| Browser-E2E | iPhone-Viewport: Registrierung, Setup-Assistent, Provider, Agentenauftrag, Abbruch, Recovery, Arbeitsbereich | `tests/e2e` |
| Online (CI) | CORS-Matrix, echte Kataloge, Blender-Rendering, Ollama-Inferenz, echter Agentenlauf mit Open-Weights-Modell | `tests/online` |

Als Test-Doppelgänger werden nur das Sprachmodell (deterministischer OpenAI-kompatibler Server) und in der Browser-E2E die GitHub-REST-API eingesetzt; beide sind im Code als solche gekennzeichnet.
