# PROJECT_STATUS – Agentix

> Einstiegspunkt für jede neue Arbeitssitzung. Zuerst diese Datei, dann `TASKS.md`, `ARCHITECTURE.md`, `DECISIONS.md` lesen.

Stand: 01.12.2026 · Branch `claude/brave-bell-x2lf6p`, ausgeliefert auf `main` (GitHub Pages)

## 1. Ausgangslage (Audit des Bestands vor dem Umbau)

Analysiert wurden alle Dateien: `src/*.ts` (UI, Store, Firebase, Agent, Worker-Client), `worker/server.mjs` (lokaler Windows-PC-Dienst), `firestore.rules`, `public/sw.js`, Manifest, Pages-Workflow, Startskripte und 12 Markdown-Dokumente.

### 1.1 Was vollständig funktionierte
| Bereich | Befund |
|---|---|
| Build | `tsc -b && vite build` lief; GitHub-Pages-Workflow deployt bei Push auf `main`. |
| Lokale Persistenz | IndexedDB-Workspace (Projekte, Chats, Aufgaben) inkl. Export/Import. |
| Lokaler Worker | `127.0.0.1:4318`, Pairing-Token, Origin-Allowlist, AES-256-GCM-Tresor mit scrypt, SSRF-Schutz für eigene Endpunkte, Provider-Adapter (Gemini + OpenAI-kompatibel), Ollama-Verwaltung, HF-Suche, 429-Erkennung, Nutzungszähler. |
| FREE_ONLY-Grundlogik | Cloud-Provider gesperrt bis zur Bestätigung; OpenRouter nur `:free`. |
| Firebase | Google-Login per Popup (Desktop) und UID-getrennte Firestore-Ablage. |

### 1.2 Nur teilweise implementiert
- **Agent**: läuft nur im geöffneten Browser, max. 6 Runden, Werkzeuge nur für App-Notizen/Aufgaben.
- **Checkpoints**: nur ein Zähler + Journaltext, kein rekonstruierbarer Zustand.
- **Recovery**: setzt laufende Aufgaben auf „pausiert“; Fortsetzen manuell; Kontext hängt an der Original-Konversation.
- **Ressourcen**: nur lokale Zähler des PC-Dienstes, keine Prognose, keine Reservierung, keine Worker-Daten.
- **Model Hub**: Installation nur über lokales Ollama am PC.

### 1.3 Visuelle Attrappen / Frontend ohne Backend
- **Auf dem iPhone funktionierte keine einzige Modellanfrage**: alle Inferenz lief über `127.0.0.1:4318`, das auf iOS nicht existiert. Für „iOS first“ war die App damit faktisch ein leerer Rahmen.
- „Agenten“-Seite = Liste der Aufgaben; es gab keine eigenständigen Agenteninstanzen.
- „Dateien“ = Textnotizen in Projekten; keine echten Dateien.
- „Automatisierungen“ = Hinweisseite (ehrlich beschriftet, ohne Funktion).
- `⌘ K`-Hinweis ohne Tastaturkürzel; „···“-Chatmenü per `window.prompt`.
- Wort-für-Wort-„Reveal“-Animation täuschte Streaming vor (bis 3,6 s Verzögerung bei bereits fertiger Antwort).

### 1.4 Problematische Architekturentscheidungen
1. Gesamte UI wurde bei jeder Änderung per `innerHTML` neu gerendert → Scroll-Sprünge, Fokusverlust, schlechte Performance auf Mobilgeräten.
2. Ganzer Workspace als ein Objekt; Chats mit allen Nachrichten in **einem** Firestore-Dokument (1-MiB-Limit) und Sync nach jedem Speichern (Schreib-Amplifikation gegen 20 000 Writes/Tag).
3. `signInWithRedirect` auf iOS bei abweichender `authDomain` (`firebaseapp.com` ≠ `github.io`) – scheitert in Safari wegen Storage-Partitionierung.
4. Kein PNG-`apple-touch-icon`, keine Safe-Area-Behandlung, kein `100dvh` → iOS-Homescreen-App unpassend.
5. UI-Flows über `window.prompt/confirm/alert`.
6. Ollama-Katalog per HTML-Scraping von ollama.com (undokumentiert, fragil).
7. Worker nur auf demselben Gerät erreichbar → widerspricht „kein dauerhaft laufender PC“.

### 1.5 Doppelungen
- `renderChatList` und `renderChatRows` fast identisch; Providerlisten doppelt in Worker und UI.
- 12 überlappende Markdown-Dokumente (START_HERE, SETUP, REQUIREMENTS, IMPLEMENTATION_STATUS, LIMITATIONS …).

### 1.6 Erhalten und weiterverwendet
Tresor-Kryptodesign, Provider-Adapterlogik, SSRF-Schutz, FREE_ONLY-Regel für OpenRouter, 429-Erkennung, UID-Isolation in Firestore, IndexedDB-Offline-Modus, Export/Import, Playfair Display, Reduced-Motion-Unterstützung, Pages-Workflow, optionaler lokaler Worker.

## 2. Umsetzungsstand (01.12.2026)

Die Zielarchitektur steht in `ARCHITECTURE.md`, Kosten/Limits in `COST_MATRIX.md`, Entscheidungen in `DECISIONS.md`, Arbeitspakete in `TASKS.md`, Einrichtung in `SETUP.md`.

### 2.1 Funktioniert und ist durch Tests belegt
| Bereich | Nachweis |
|---|---|
| Cloud-Worker-Kette: Auftrag → Lease → Arbeit → Checkpoint → harter Abbruch → neuer Worker (frischer Klon) → Fortsetzung | `tests/integration/recovery.test.ts` (Dateispeicher), `tests/emulator/runner.test.ts` (Firestore mit Regeln), Browser-E2E |
| Exklusive Lease bei gleichzeitigen Workern, Feldpfade, Zähler, Idempotenz-Journal | `tests/emulator/firestore.test.ts` |
| Firestore-Regeln: Nutzertrennung, gesperrte Pfade, keine Klartext-Schlüssel, Validierung | `tests/emulator/firestore.test.ts` |
| Freigabe-Fluss (Worker wartet, endet kontrolliert, führt nach Zustimmung genau einmal aus) | `tests/integration/policies.test.ts` |
| Zero-Cost: kostenpflichtiges Modell wird vor jedem Netzwerkaufruf blockiert; Auftrag wartet mit Begründung | `tests/integration/policies.test.ts` |
| 429 → automatischer Wechsel auf gleichwertiges kostenloses Modell; ohne Alternative gesicherte Pause mit Weckzeit | `tests/integration/policies.test.ts` |
| Alle Werkzeuge einzeln (Dateien, Archive, Download, Python, Node, Befehle, Git, Browser, Web-Vorschau, Unreal, FFmpeg, Ergebnisse) | `tests/integration/tools.test.ts` |
| Sandbox: Pfadflucht, Symlinks, keine Shell, Timeouts, Secret-Scrubbing, Zip-Slip | `tests/unit/sandbox.test.ts` |
| Browser (iPhone-15-Pro-Profil): Navigation aller Bereiche, Registrierung, Setup-Assistent mit echter Sealed-Box-Verschlüsselung, Provider-Test, Agentenauftrag mit Live-Timeline, Worker-Abbruch, „Neuen Worker starten“, Arbeitsbereich-Tabs, Ressourcen-Dashboard mit korrekten Qualitätskennzeichnungen | `tests/e2e/app.e2e.ts` (Screenshots unter `test-results/e2e/`) |
| Mit echtem Internet in GitHub Actions: CORS-Matrix, OpenRouter-Katalog (472 Modelle, 13 kostenlos), Hugging-Face-GGUF mit Dateigrößen, Wikipedia-Suche, Blender-Rendering, Ollama-Installation + Inferenz | `tests/online/online.test.ts`, CI-Artefakt `online-report` |

### 2.1a Neu in 2.1 (01.12.2026), durch Tests belegt
| Bereich | Nachweis |
|---|---|
| Worker-Fehler in Produktion behoben (`beginTransaction` → Transaktion beim ersten Lesen), Fehler sichtbar in der App, fehlende Schlüssel werden automatisch hinterlegt | GitHub-Actions-Logs der fehlgeschlagenen Läufe; `tests/emulator/*`; Browser-Test „Worker scheitert beim Start“ |
| Master Supervisor: Wechsel bei 429, Ausfall, Tageskontingent, kleinerem Kontext, anderen Tool-Fähigkeiten, automatische Auswahl, Nutzerauswahl, Ablehnung ungeeigneter/kostenpflichtiger Modelle, Absturz während der Übergabe, Supervisor-Absturz, Nutzerwunsch, Manual Lock | `tests/integration/handoff.test.ts` (10), `tests/unit/supervisor.test.ts` (8) |
| Integration Hub mit echten MCP-Servern (offizielle SDKs, Protokoll 2026-07-28 und 2025, stdio und HTTP), API-Integration, Registry, Berechtigungen, Freigaben, Reconnect, Schwärzung, Zero-Cost, Worker-Verbindungstest | `tests/integration/mcp.test.ts` (3), Regeltests im Emulator |
| Anweisungen an laufende Agenten | `tests/integration/steering.test.ts` |
| Integration Store, Schreibmaschinen-Effekt, Befehlspalette, Vorlagen, Layout ohne Überläufe auf iPhone und Desktop | `tests/e2e/app.e2e.ts` (11 Tests) |

### 2.2 Umgesetzt, aber nur eingeschränkt prüfbar
- OAuth-Anmeldung bei Remote-MCP-Servern (Notion, Linear, Atlassian, Dropbox …): über das offizielle MCP-SDK umgesetzt, gegen echte Anbieter erst mit deinem Konto prüfbar.
- Katalogeinträge mit Anbieterkonto oder eigener Instanz (GitHub-MCP per Docker, Supabase, Firebase, Home Assistant, n8n …): Konfiguration nach Herstellerangaben; der Verbindungstest in der App zeigt das echte Ergebnis.
- Echte Inferenz bei Gemini, Groq, Mistral, OpenRouter: braucht deine Schlüssel. Der Setup-Assistent testet jeden Anbieter live („Testen & Modelle registrieren“).
- Echte GitHub-Aktionen (Workflow-Dispatch, Secrets, Push, Pull Request) gegen dein Konto: Browser-Logik gegen einen Test-Doppelgänger der GitHub-API geprüft; der echte Durchlauf erfolgt beim ersten Einrichten (Schritt „Testlauf starten“).
- Self-Chaining nach 5 h 30 min: Logik und Budgetgrenzen implementiert, kein mehrstündiger Echtlauf durchgeführt.
- Darstellung auf echtem iPhone (Safari/WebKit): geprüft mit Chromium im iPhone-Profil; WebKit stand in der Testumgebung nicht zur Verfügung.

### 2.3 Fehlt bzw. bewusst nicht enthalten
- GitHub Models (eingestellt am 30.07.2026), garantierte GPU-Rechenzeit, Unreal-Builds ohne installierte Engine, Godot/Unity/C#/PDF/Datenbank-Runner, Teams/Rollen.

### 2.4 Deine manuellen Schritte (alle im Browser) – Details in SETUP.md
0. **Nach dem Update auf 2.1: Firestore-Regeln neu veröffentlichen** (Einrichtung → Datenbank → „Regeln kopieren“ → Firebase-Konsole).
1. Firebase-Konsole: E-Mail/Passwort und Google aktivieren; Firestore-Regeln aus dem Assistenten veröffentlichen.
2. In Agentix anmelden, Tresor-Passphrase festlegen.
3. Fein granularen GitHub-Token für das Projekt-Repository erstellen und eintragen.
4. Projekt-Repository wählen → „Worker installieren“ → „Testlauf starten“ (ggf. Actions im Repository aktivieren).
5. Mindestens einen kostenlosen Anbieter einrichten (z. B. OpenRouter-Schlüssel, Gemini-Schlüssel ohne Abrechnung) oder ein Open-Weights-Modell für den Runner registrieren.

## 3. Testläufe

| Lauf | Ergebnis |
|---|---|
| Lokal `npx vitest run` (Unit + Integration inkl. SIGKILL-Recovery, Freigaben, Zero-Cost, 429-Wechsel, alle Werkzeuge) | 51/51 bestanden |
| Lokal Firebase-Emulator (`vitest.emulator.config.ts`) | 6/6 bestanden |
| Lokal Browser-E2E, iPhone-15-Pro-Profil (`vitest.e2e.config.ts`) | 7/7 bestanden, Screenshots in `test-results/e2e/` |
| CI 46554061677 – Online-Job (echtes Internet) | bestanden: CORS-Matrix, OpenRouter-Katalog, HF-GGUF, Wikipedia, **Blender-Rendering (124 KB PNG)**, **Ollama-Inferenz (≈ 0,9 s)**, **echter Agentenlauf mit Qwen2.5-3B im Runner: Datei per Werkzeug erstellt, Checkpoint, abgeschlossen in 111 s inkl. 2,1 GB Download** |
| CI 46554061677 – GitHub Models | Endpunkt liefert `text/plain "OK"` statt Katalog → Einstellung bestätigt, Anbieter blockiert |
| CI 46554710301 (Branch, final) | beide Jobs bestanden (Unit/Integration/Emulator/E2E + Online) |
| GitHub Pages 46555162936 (main @ cc28568) | Build und Deploy erfolgreich – neue App unter https://rxplxcxd.github.io/agentix/ |
| Lokal 2.1: Unit + Integration | 73/73 bestanden |
| Lokal 2.1: Firebase-Emulator | 7/7 bestanden |
| Lokal 2.1: Browser-E2E (iPhone + Desktop-Layout) | 11/11 bestanden |
| CI 46554061677 – Test-Job | Unit/Integration/Emulator grün; E2E-Testartefakt (fehlende CORS-Header im Test-Doppelgänger) behoben |

### Nächste sinnvolle Schritte
1. Manuelle Einrichtung laut SETUP.md durchführen (≈ 15 min) und den ersten echten Auftrag starten.
2. Optional: Zeitplan-Wächter aktivieren, damit wartende Aufträge auch ohne geöffnete App fortgesetzt werden.
3. Weitere Runner (Godot/Unity/.NET) erst nach Bedarf.
