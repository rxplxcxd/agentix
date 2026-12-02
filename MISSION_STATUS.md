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
