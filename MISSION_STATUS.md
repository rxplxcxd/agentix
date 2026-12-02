# MISSION_STATUS – Master Evolution Mission (Stand 02.12.2026, Version 2.15.0)

Legende: ✅ umgesetzt und getestet · 🟡 teilweise · ⛔ offen · 🔒 braucht externe Voraussetzung. Testebenen: L = Unit/Integration (echter Worker-Prozess, Test-Doppelgänger als Modell), E = Firebase-Emulator + Browser-E2E (Chromium, iPhone-Viewport), O = CI mit Internet, P = Produktion auf echten Geräten/Konten (**noch nicht durchgeführt**, wenn nicht genannt).

| § | Bereich | Stand | Was umgesetzt ist · Nachweis | Offen |
|---|---|---|---|---|
| 1 | Fähigkeiten-Registry, Chat vs. Agent | ✅ | `src/core/capabilities.ts`: eine Registry (Stufen chat / assisted / agent) für @-Menü, „+“-Blatt, Planung und Worker (lädt Werkzeuge der gewählten Fähigkeiten vorab). Chat-Fähigkeiten laufen mit dem **gewählten Modell ohne Tool Calling**: Agentix sammelt Daten deterministisch (Websuche, Deep Research, Repository lesen, Modelle vergleichen, exakt rechnen, Dateien, Visualisieren, Planen, Übersetzen, Zusammenfassen). Agent-Fähigkeiten aktivieren den Agentenmodus mit Hinweis und deaktivieren ihn beim Entfernen; „assisted“ eskaliert nur bei Schreib-/Ausführungswunsch. Gewähltes Modell bleibt, wenn es Werkzeuge kann – sonst ehrlicher Hinweis. · L: capabilities.test.ts (19), E: @-Menü, Quellen, Agent an/aus | „Kinkada“ existiert in Agentix nicht (nicht erfunden). MCP-Integrationen laufen weiterhin im Worker (Agent). |
| 2 | @-Erwähnungen | ✅ | Dropdown beim Tippen von „@“, Suche mit Umlauten/Aliassen, Tastatur (↑↓ Enter Tab Esc), Touch ohne Fokusverlust, Stufe und fehlende Voraussetzungen je Eintrag, Chips mit Entfernen, Ersetzungsregeln (Deep Research ⊃ Websuche), getippte Erwähnungen ohne Menü werden erkannt, installierte Integrationen erscheinen automatisch. · L, E | Test auf echtem iPhone (P). |
| 3 | Ressourcenanzeige | ✅ | `availability.ts`: eine Wahrheit aus Kontingent-Messwerten **und** Sperren nach echten Anbieterantworten (behebt „30 % frei, aber gesperrt“). Limitarten getrennt (Anfragen/Minute, Anfragen/Tag, Tokens/Fenster, Anfragegröße, Sperre), jede Zeile mit Quelle; jede Reset-Zeit mit Herkunft (Anbieter-Header, Anbieter-Doku, Agentix-Wartezeit, Schätzung). „Reset“ heißt nur noch Tagesreset (vorher: frühestes beliebiges Fenster). · L: availability.test.ts (8) | Provider-Quota-APIs gibt es bei den Gratis-Anbietern nicht – Werte bleiben gemessen/geschätzt/unbekannt. |
| 4 | Modellbibliothek | 🟡 | Bestehend: Katalog-Sync (neue/entfernte Modelle, eingestellte → aus der Auswahl), Fähigkeitstests je Modell im Worker (Text, Tool Calling, JSON …), Gesundheitsbuch, Verbinden mit Test im Browser. Neu: `src/core/providers/library.ts` – Zugangsart, Kreditkarte, kommerzielle Nutzung, Verlässlichkeit und Prüfdatum je Anbieter, in der Einrichtung sichtbar; neue Anbieter Pollinations und SiliconFlow (als unbestätigt markiert, nur mit Kosten-Bestätigung); `PROVIDER_CATALOGUE.md` mit Quellen und Widersprüchen. · L: provider-library.test.ts | Direkte Abrufe einiger Übersichtsseiten aus dieser Umgebung blockiert → Werte aus Suchergebnissen; Mistral/HF/SambaNova/Cerebras widersprüchlich. Automatische Benachrichtigung bei geänderten Gratis-Bedingungen fehlt noch. |
| 5 | Schwache Modelle / Tool-Calling-Engpass | ✅ | `runner/preparation.ts`: Kein Modell mit Werkzeugen frei → Aufgaben deterministisch eingeordnet (nur lesen vs. ausführen), Agentix liest Dateien selbst, Modell ohne Werkzeuge arbeitet nach festem Ausgabevertrag, Prüfung ohne LLM + eine Reparaturrunde, Ergebnis als **„vorbereitet · ungeprüft“** (nie als erledigt), klarer Bericht „Derzeit sind keine weiteren Aufgaben ausführbar …“ mit Grund und Zeitpunkt, automatische Fortsetzung am Reset; das Modell mit Werkzeugen bekommt die Vorbereitung zur Prüfung. Einmal je Sitzung → keine Endlosschleifen. · L: preparation.test.ts (5, echter Worker) | Aufgabenzerlegung mit Modellzuweisung je Teilaufgabe vor Ausführung; Lernstatistik je Modell. |
| 6 | Token-Effizienz | ✅ | Bestehende Architektur unverändert; neu: Chat-Fähigkeiten ersetzen Agentenläufe (kein Worker-Start, keine Tool-Schemata), Kontextbudget je Kontextfenster, Fokus auf relevante Absätze, Vorbereitung spart dem starken Modell Lesezugriffe. | Benchmark Chat-Fähigkeit vs. Agentenlauf mit echten Anbietern (P). |
| 7 | Automationen + Home Assistant | ✅ | `src/core/workflow.ts` (deterministische Engine: Bedingungen ohne eval, Verzweigung, Parallel, Schleife, Variablen, Verzögerung/Uhrzeit, Freigabe, KI-Entscheidung mit erlaubten Antworten, Unter-Workflows ≤ 3, Wiederholungen, Zeitlimits, Fehlerverhalten, Probelauf), gespeicherter Zustand mit Fortsetzung; `runner/automations.ts` (Auslöser Zeitplan/manuell/HA-Zustand/GitHub per Abfrage, HA-REST, Benachrichtigung, Verlauf); Editor mit Vorlagen, Expertenmodus, Verlauf, Freigaben. · L: workflow.test.ts (9), automations.test.ts (echter Worker + HA-Doppelgänger) · E: Vorlage → Probelauf → Speichern → Löschen | Echte Webhooks brauchen einen Server (nicht kostenlos ohne Kreditkarte) – Ereignisse werden per Zeitplan-Wächter abgefragt (nicht sekundengenau). Test gegen eine echte HA-Instanz (P). |
| 8 | Interaktive Rückfragen | 🟡 | Bestehend: Freigaben, Modellwahl, Repository-Auswahl. | Allgemeine Formular-Rückfragen des Agenten mit Pause am Checkpoint. |
| 9 | Spracheingabe iOS-PWA | ✅ (L/E) | Ursache: nur Web Speech API, die in iOS-Home-Bildschirm-Apps gesperrt ist/nichts liefert, kein Ersatz. Neu: echte Aufnahme (MediaRecorder, iOS-Format audio/mp4), Pegel aus dem Mikrofonsignal, Transkription über Groq Whisper oder Gemini (kostenlos, im Browser erlaubt – CORS in CI gemessen), Text bearbeitbar im Feld, Aufnahme bleibt bei Netzfehler erhalten, Meldungen für Berechtigung, leere/stumme Aufnahme, Format, Netz, Limit, Zeitüberschreitung; ohne Dienst kein „funktionierendes“ Mikrofon, sondern Hinweis. · E: simuliertes Mikrofon, Fehler + Wiederholung, Berechtigung verweigert | **Auf echtem iPhone (Safari + Home-Bildschirm) noch nicht geprüft (P).** Braucht Groq- oder Gemini-Schlüssel. |
| 10 | Repository anlegen | ✅ | Im Auswahldialog: Name (GitHub-Regeln), Beschreibung, privat (Standard)/öffentlich mit Warnung, README, .gitignore, Lizenz, Startbranch, Besitzer; Liste neu laden, auswählen; verständliche Fehler bei fehlenden Token-Rechten. · E | Organisation-Repos nur mit Token-Rechten (P). |
| 11 | Chats löschen, Long-Press, Profil | ✅ | Löschen mit Bestätigung (Nachrichten + Chat, Aufträge bleiben), langes Drücken/Rechtsklick öffnet das Menü ohne Scrollen zu stören, Profil bleibt unten fixiert, nur die Chatliste scrollt. · E (Layout-Test) | Long-Press für Projekte/Dateien. |
| 12 | Dark Mode, Meldungen | ✅ | Matte, tiefe Flächen, gedämpftes Grün-Türkis, Leuchteffekte reduziert. Meldungen: Titel + kurze Erklärung, Technisches aufklappbar und kopierbar, Fehler mit Schließen, Verlauf der letzten 30. · L: toast.test.ts | Verlauf in der Oberfläche anzeigen. |
| 13 | Push-Überarbeitung | ✅ | `src/core/notifications.ts`: 13 Kategorien mit Priorität, Texte aus echtem Ergebnis (Prüfungen fehlgeschlagen ≠ fertig; Limits statt „Error 429“; fehlender Schlüssel/Berechtigung erkannt), Ruhezeit (Zeitzone, Dringendes optional), Projekte stummschalten, Verlauf (Worker schreibt, App zeigt); alte Einstellungen übernommen. · L: notifications.test.ts, extensions.test.ts (echter Worker) · E | Gruppierte Zustellung; Automation-Kategorien werden mit Phase 4 genutzt. Zustellung auf echtem iPhone (P). |
| 14 | Godot, Unity, .NET, PDF, Datenbank | ✅ | `runner/tools/devtools.ts`: pdf_tool, db_inspect/db_query/db_execute (Freigabe), dotnet_run, godot_project, unity_project; „Geplant“-Liste ist leer. · L: devtools.test.ts (PDF + SQLite echt, Parser) · O: .NET-Build mit Fehlerauswertung, Godot laden/prüfen/laufen, PDF-Vorschau (Online-CI) | Unity Build/Test braucht Editor + Lizenz (🔒, nicht kostenlos automatisierbar). Godot-Export braucht Exportvorlagen (~1 GB, nicht automatisch). MongoDB/Firestore-Adapter offen. |
| 15 | FFmpeg/Abhängigkeiten | ✅ | `runner/deps.ts`: Erkennung mit Version, Codecs, Lizenz; Installation nur über apt (signiert), Downloads mit Prüfsumme derselben Veröffentlichung (ffmpeg SHA-256, Godot SHA-512), pip nur mit Hash; ffmpeg-Werkzeuge installieren bei Bedarf selbst. Windows/macOS: Anleitung statt Installation. · L, O | Windows-/macOS-Worker nicht getestet (keine solchen Worker im Einsatz). |


**Online-Nachweise (CI auf echtem GitHub-Runner, 02.12.2026, Commit 7fd82f6):** ffmpeg automatisch aus geprüftem Build installiert (SHA-256, Encoder libx264/libx265/vp9/aac/mp3/opus) · pypdf 4.3.1 per Hash installiert · poppler per apt · .NET SDK 11.0.100 erkannt, Compilerfehler `Program.cs:1:23 CS1002` korrekt ausgewertet · Godot geladen (SHA-512), Syntaxfehler in `kaputt.gd` gefunden, Lauf ohne Bildschirm ok · CORS gemessen: Groq-Transkription **JA** (Diktat im Browser möglich), Tavily **JA**, Wikipedia **JA**, Jina Reader **JA**, Brave **NEIN** (wird im Browser nicht genutzt), GitHub-API **JA**.

**OpenAI + Budget (2.15.0):** Schlüssel im Tresor, Modellliste ohne Kosten, Modelle standardmäßig aus, Budget mit Höchstkosten-Prüfung vor jedem Aufruf (Browser und Worker), Verbrauch gesamt und je Auftrag (`meta/budget`, `runs.costEur`), kostenpflichtig nie automatisch oder als Ersatz. · L: openai-budget.test.ts (abgefangenes `fetch`: URL, Bearer, `max_completion_tokens`, Reasoning-Parameter, 401/429) · E: Regression 19/19. **⚠ Echte OpenAI-Verbindung nicht praktisch verifiziert** (bewusst kein API-Aufruf); Preise aus Agentix-Liste (Stand 06/2026) – vor Nutzung auf openai.com/api/pricing prüfen; Kosten sind Schätzungen, nicht die OpenAI-Rechnung. Browser-Aufruf (CORS) von api.openai.com ungemessen – sonst übernimmt der Cloud-Worker.

---

# MISSION_STATUS – Master Development + Master Expansion (Stand 02.12.2026, Version 2.8.0)

Übergabestand für die nächste Sitzung. Legende: ✅ vorhanden und getestet · 🟡 teilweise · ⛔ fehlt · 🔒 braucht externe Voraussetzung (Konto, Hardware, Berechtigung, Kosten).
Testebenen: L = lokal/Unit/Integration (Skript-Modell), E = Firebase-Emulator + Browser-E2E, O = CI online (echtes Internet, Blender, Ollama), P = Produktion (dein Firebase/GitHub/Anbieter).

## In dieser Sitzung umgesetzt
| Bereich | Stand | Nachweis |
|---|---|---|
| Progressive Tool Disclosure (Registry → Discovery → validierte Ausführung), Tool-Cache mit Invalidierung | ✅ | L: token-benchmark, mcp; insgesamt 129 Unit/Integration + 7 Emulator + 15 Browser-E2E |
| Token-Messung je Aufruf (gemeldet/gemessen/geschätzt), Token-Analyse im Arbeitsbereich | ✅ | L, E |
| Verlaufsverdichtung (veraltete Wiederholungen, alte große Ausgaben, cache-freundlich) | ✅ | L |
| Gemessene Ersparnis 49–56 % je Aufruf (TOKEN_EFFICIENCY.md) | ✅ | L (echte Request-Bytes am Test-Anbieter) |
| Evidenzbasierter Abschluss: deterministische Prüfung ohne LLM + max. 2 Reparaturrunden, Urteil verifiziert/teilweise/fehlgeschlagen/nicht verifizierbar, Badge | ✅ | L: validation.test.ts |
| Ressourcenbewusste Subagents (Gate bei knappem Kontingent / geteiltem kleinem TPM) | ✅ | L: subagent-gate.test.ts |
| Interaktive Chat-Darstellungen (Diagramm Balken/Linie/Kreis/Donut, Tabelle sortier-/filterbar mit Summen und Mobil-Kartenansicht, Kennzahlen, Rechner mit Reglern + Verlauf + Aufteilung, Zeitachse, Vergleich) – sicheres JSON-Schema, eigener Formel-Auswerter ohne eval, eigenes SVG | ✅ | L: viz.test.ts (inkl. Angriffsfälle), E: Regler, Sortierung, Reset |
| Gemini-Fehlsperre, Groq-413, iOS-Tastatur, Repository-Auswahl, Modellstatus, Worker-Karte (2.5.x–2.6.1) | ✅ | L, E, CI |

## Master Development Mission – Abgleich
| Abschnitt | Stand | Was vorhanden ist / was fehlt |
|---|---|---|
| 2 Token-Effizienz & Messung | ✅ | Siehe oben. Offen: Request-ID-Liste je Aufruf als eigene Sammlung (heute in Ereignissen). |
| 3 Deterministische Execution Engine | 🟡 | Werkzeuge laufen ohne LLM; neue Prüf-Engine (Dateitypen, Projektskripte). Offen: regelbasierte Auto-Reparaturen (z. B. fehlende npm-Abhängigkeit installieren, bekannte TS-Fehler), Weiterarbeit an deterministischen Aufgaben ohne verfügbares Modell. |
| 4 Execution Packages / Batching | 🟡 | plan_tasks mit Abhängigkeiten/Validierung, parallele Subagents mit exklusiven Dateien. Offen: Paketfelder „Budget, geschätzte Aufrufe“. |
| 5 Budgetmanager je Phase | 🟡 | Resource Manager mit Kontingenten, Schutzschwellen, Zweck je Aufruf (agent-step, subagent, summary, test …). Offen: getrennte Budgets je Phase (Planung/Coding/Debugging/Validierung/Handoff). |
| 6 Fallback-Regeln | ✅ | 402 → Anbieter gesperrt (nie kostenpflichtig), 401/403 nur Anbieter, 429 Minute/Tag/Token getrennt mit Reset, 5xx zwei Wiederholungen, Netzwerk begrenzt, 404 → Modell aus Pool, 413 → verkleinern. Wechselbremse (12) + gesicherte Pause. |
| 7 Capability-/Quota-Router | ✅ | Fähigkeiten mit Nachweis (getestet/geschätzt), Sperrbuch, Kontingente, unbekannt bleibt unbekannt. |
| 8 Handoff | ✅ | Versioniertes Übergabepaket, Validierung, Lese-Phase, QA nach Wechsel (12 Abnahmetests). |
| 9 Idempotenz/Journal/Recovery/Leases | ✅ | Journal mit Idempotency Keys, atomare Leases (Preconditions), Checkpoints, Recovery-Tests. Offen: Status „unklarer Ausgang“ explizit im UI. |
| 10 Deterministischer Supervisor | ✅ | Supervisor ohne eigene LLM-Schleife; LLM nur für QA-Prüfung nach Wechsel. Offen: persistente Lern-Statistik je Modell/Aufgabentyp. |
| 11 Validierung | 🟡 | Neue Prüf-Engine + Reparaturschleife. Offen: Profile für Assets (Lizenzen, Download-Plausibilität), UI-Laufzeittests im Prüfschritt. |
| 13 Economy/Balanced/Quality | 🟡 | Modi + Kostenpolitik vorhanden; Economy ist faktisch Standard (Zero-Cost). Offen: expliziter Schalter mit diesen Namen. |
| 14 Null-Euro-Schutz | ✅ | Zentral (Kostenpolitik + Router + Resource Manager), paid blockiert, 402 nie wiederholt. |
| 15 Langzeit/Worker-Kette | ✅ | Kettenstart vor 6-h-Grenze, Leases, sichere Pause, automatische Wiederaufnahme. |
| 16 Monitoring-UI | ✅ | Ressourcen-Übersicht, Token-Analyse, Aktivitätsgruppen, Modellwechsel-Meldungen. |
| 17 Secrets | ✅ | Explizite Secret-Liste im Workflow, Redaction in Ereignissen/Chat/Logs, Kindprozesse ohne Secrets. |
| 21 Premium-UI | 🟡 | Navigation, Einstellungs-Hub, Worker-Banner, Ressourcen, Darstellungen. Offen: durchgängiges Motion-Token-System, Liquid-Glass-Feinschliff, Aufgaben-Chronologie als eigene Mobilansicht (Bottom Sheet). |
| 22 Interaktive Chat-Antworten | ✅ | Siehe oben. Offen: Kalender, Formulare mit Rückgabe an das Modell, Ablaufdiagramme. |
| 24 60-Minuten-Autonomietest | ⛔ nicht durchgeführt | Braucht einen echten Lauf mit kostenlosen Modellen im Produktionsworker; Laufzeit wurde **nicht** nachgewiesen. Nächster Schritt: Testauftrag über die App starten, Laufzeit/Aufrufe aus Token-Analyse und Ereignissen übernehmen. |
| 26 Produktionsprüfung | 🟡 | Deine echten Läufe (u. a. 46669177541, 46718547767) belegen Worker-Start, Lease, Firestore-Writes, Fehlerweitergabe. Kein eigener Produktionslauf in dieser Sitzung (keine Zugangsdaten hier). |

## Master Expansion Mission – Abgleich
| Phase | Stand | Kurzbefund und nächster Schritt |
|---|---|---|
| A Agentenintelligenz (Evaluation, Reparaturschleifen, Rollen, Kommunikation) | 🟡 | Prüf-Engine + Reparatur ✅; 8 Rollen mit Werkzeuggrenzen ✅. Offen: Rollen dynamisch erweiterbar (Daten statt Code), Agent-zu-Agent-Rückfragen, Zielhierarchie (Ziel → Meilenstein → Paket). |
| B Gedächtnis/Wissensgraph | 🟡 | Chatübergreifendes Gedächtnis mit Relevanzsuche, Nutzerkontrolle, Löschen ✅. Offen: Projektentscheidungen automatisch, Graph Datei↔Entscheidung↔Aufgabe. |
| C Entwicklungsumgebung/Computer Use | 🟡 | Dateien, Diffs, Checkpoints, Browser-Automation mit Screenshots ✅. Offen: Rücknahme einzelner Änderungen in der UI, visueller Versionsvergleich, Desktop-Computer-Use (🔒 Desktop-Worker + visionfähiges Modell). |
| D Werkzeuge (PDF/DOCX/XLSX/PPTX/OCR, Bild, Audio/Video, DB) | 🟡 | ffmpeg, Bildverarbeitung, Archive, Python; DB über MCP. Offen: eigene Dokumentwerkzeuge (Bibliotheken im Worker-Cache), Transkription (🔒 kostenloses Audiomodell). |
| E Visualisierung/3D | 🟡 | Chat-Darstellungen ✅. Offen: Karten, Projektgraph, 3D-Viewer (Three.js, Lizenz MIT – geprüft vor Einbau). |
| F Multi-User/Teams | ⛔ | Heute strikt `users/{uid}`. Braucht neues Datenmodell `orgs/{orgId}` + Regeln + Migration; sicherheitskritisch, eigene Phase mit Regeltests. |
| G Onboarding/GitHub App | 🟡 | Geführter Assistent ✅. GitHub App braucht 🔒 App-Registrierung und einen Server für Tokens (kostenloser Betrieb offen). |
| H Benachrichtigungen | 🟡 | In-App + lokale Benachrichtigungen ✅. Web-Push 🔒 braucht Sender (Server/VAPID) – im serverlosen Aufbau nur über Worker im Dauerbetrieb. |
| I Worker-Ökosystem | 🟡 | GitHub Actions, Docker, lokaler/eigener Worker ✅, Fähigkeiten-Meldung ✅. Offen: fähigkeitsbasiertes Scheduling über mehrere Worker, Cloud-Adapter (🔒 Konten). |
| J Plugin-System | 🟡 | Integration Store mit MCP/API, Berechtigungsstufen, Journal ✅. Offen: öffentliches Plugin-Manifest, Community-Quellen. |

## Nächste Schritte (empfohlene Reihenfolge)
1. 60-Minuten-Lauf in Produktion durchführen und messen (§24) – nur mit deinem Konto möglich.
2. Phasenbudgets (§5) und Economy/Balanced/Quality-Schalter (§13).
3. Regelbasierte Auto-Reparaturen in der Prüf-Engine (§3.1).
4. Mobile Aufgaben-Chronologie als Bottom Sheet + Motion-Tokens (§21).
5. Multi-User-Datenmodell mit Regeltests (Expansion F) – vor jeder Veröffentlichung.
