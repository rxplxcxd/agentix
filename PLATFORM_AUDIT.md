# PLATFORM_AUDIT – Bestandsaufnahme Agentix (Stand 01.12.2026, Version 2.5)

Grundlage: Durchsicht des Quellcodes (`src/`, `runner/`, `tests/`, Workflows), Ausführung aller Testsuiten und Auswertung
echter Worker-Läufe im Repository `rxplxcxd/agentix` (GitHub-Actions-Logs). Eine Funktion gilt nur als vollständig,
wenn sie Ende-zu-Ende funktioniert und getestet ist – nicht schon, weil es eine UI-Komponente oder ein Datenfeld gibt.

Legende: ✅ vollständig · 🟡 vorhanden, aber unvollständig/fehlerhaft (jetzt verbessert, Rest offen) · ❌ fehlt

## 1. Architektur und Datenfluss
| Befund | Status |
|---|---|
| PWA (Preact) ↔ Firestore (`users/{uid}/…`) ↔ Worker (GitHub Actions, Firestore-REST mit Refresh-Token) | ✅ |
| Gemeinsame Kernlogik (`src/core`) für Browser und Worker (Router, Kostenpolitik, Resource Manager, Supervisor) | ✅ |
| Gemeinsamer Fehler-/Sperrzustand zwischen Browser und Workern | ❌ → jetzt `meta/providerHealth` (Sperrbuch) |

## 2. Hauptagent, Supervisor, Subagenten
| Befund | Status |
|---|---|
| Agentenschleife mit Werkzeugen, Planung, Subagents (parallel), Steuerung durch Nutzeranweisungen | ✅ |
| Supervisor: Kompatibilitätsbewertung, Übergabepaket, Validierung, QA nach Wechsel | ✅ |
| HTTP 400 ohne Kontextbezug brach den ganzen Auftrag ab (z. B. Gemini-Schemafehler) | 🟡 → behoben: Modellwechsel |
| Begrenzung von Wechselserien | ❌ → behoben: nach 12 fehlgeschlagenen Modellen gesicherte Pause |
| Modellgruppen je Agentenrolle | ❌ → neu (Sammlungen je Rolle + Fallback-Gruppe) |

## 3. Worker, GitHub Actions, Selbstaktualisierung
| Befund | Status |
|---|---|
| Worker brach in Produktion mit Firestore 403 ab (Server-Transaktionen) | 🟡 → behoben 2.3.1, in echtem Lauf bestätigt |
| Runner-Selbstaktualisierung vor dem Dispatch (SHA-256 geprüft) | ✅ (seit 2.3.1) |
| Workflow übergab **alle** Repository-Secrets (`toJSON(secrets)`) | 🟡 → behoben: nur benötigte Secrets, Workflow wird automatisch neu geschrieben |
| Dauerbetrieb auf eigenem PC/Server/Docker/HF Space | ✅ |
| Worker-Protokolle ohne Modell-/Werkzeugschritte (22-Minuten-Lücke nicht erklärbar) | 🟡 → jetzt kompakte Schrittprotokolle im Actions-Log |

## 4. Checkpoints und Handoff
| Befund | Status |
|---|---|
| Versionierte Checkpoints (Firestore + Git), Recovery nach Abbruch, Journal gegen Doppelausführung | ✅ (Emulator-Test „hart beendet und fortgesetzt“) |
| Übergabepaket `agentix.handoff/v1` mit Integritätsprüfung | ✅ |

## 5. Provider- und Modellverwaltung
| Befund | Status |
|---|---|
| Einheitliche Provider-Abstraktion (OpenAI-kompatibel + Gemini-Adapter) | ✅ |
| Nur 6 nutzbare kostenlose Anbieter | 🟡 → +6 Anbieter (NVIDIA, OVHcloud, Z.ai, Cloudflare, SambaNova, Cohere), siehe PROVIDER_MATRIX.md |
| Tool Calling bei Groq/Mistral/NVIDIA nie erkannt → Agenten fanden keine Ersatzmodelle | 🟡 → behoben (Familien-Schätzung + echter Tool-Test) |
| Gemini: alle Modelle pauschal „Tool Calling“ (auch Bild/TTS) | 🟡 → behoben |
| Fähigkeiten ohne Herkunftsnachweis; Bildverständnis/-generierung/-bearbeitung nicht getrennt | 🟡 → behoben (`capEvidence`, 15 Fähigkeiten) |
| Automatische Katalog-Synchronisierung | ❌ → neu (Browser + Worker-Aufgabe) |
| Standardisierte Modelltests | ❌ → neu (Text, Streaming, Tool Calling, JSON, Bildverständnis) |
| Modellsammlungen | ❌ → neu (statisch/dynamisch, Vorlagen, Import/Export) |

## 6. Modellkompatibilitätsprüfung
✅ Kompatibilitäts-Engine im Supervisor. 🟡 Profile nutzen jetzt zusätzlich Sperrbuch und getestete Fähigkeiten.

## 7. Ressourcen und Limits
| Befund | Status |
|---|---|
| Resource Manager mit Datenqualität (bestätigt/gemessen/geschätzt/UNKNOWN), Live-Header, Verbrauchsbuch | ✅ |
| Tageslimit eines Modells pausierte den Auftrag, obwohl andere Anbieter frei waren | 🟡 → behoben (Sperre nur des Modells bzw. des Anbieters, dynamischer Ausweichweg) |
| Konto-weite Tageslimits (OpenRouter `:free`) wurden pro Modell behandelt | 🟡 → behoben (`accountWideDailyLimit`) |
| Reset-Zeiten (Gemini: Mitternacht Pacific) | 🟡 → behoben |

## 8. Integration Store und MCP
✅ MCP (2026-07-28 + 2025), API-Adapter, Berechtigungsstufen, Journal, Logos. 🟡 Integrations-Secrets werden jetzt explizit im Workflow genannt.

## 9. Werkzeuge
Siehe TOOL_INVENTORY.md – 54 Werkzeuge (2 neu), 8 ohne automatischen Test.

## 10. Chat, Aktivitätsprotokoll, Arbeitsbereich
| Befund | Status |
|---|---|
| Live-Timeline, Gruppen, Terminal, Vorschau, Desktop-Deck | ✅ |
| Agent schrieb während der Arbeit nichts in den Chat; Agentennachrichten wurden bis zum Abschluss ausgeblendet | 🟡 → behoben (Chat-Fortschritt aus denselben Ereignissen) |

## 11. Datenbank und Firestore-Regeln
✅ Regeln je Nutzer, Validierung, Emulator-Tests. Neue Dokumente nutzen erlaubte Sammlungen (`meta/providerHealth`, `meta/collections`) – **keine Regeländerung nötig**.

## 12. UI, Navigation, Responsive
✅ Neue Navigation (2.4), Einstellungs-Hub, Layout-Audit iPhone/Desktop. 🟡 Siehe UI_UX_AUDIT.md (Timer, Live-Abfragen).

## 13. Native Apps und PWA
✅ PWA; Native-Workflow baut Android-APK, Windows/macOS/Linux-Installer, Web-ZIP (Lauf erfolgreich). ❌ Store-Veröffentlichung (Konten/Kosten – Entscheidung des Nutzers).

## 14. Sicherheit, Berechtigungen, Secrets
| Befund | Status |
|---|---|
| Tresor (AES-GCM, PBKDF2 600k), Passphrasen-Safe, Sealed-Box-Upload zu GitHub | ✅ |
| Pauschale Secret-Weitergabe an Worker | 🟡 → behoben |
| Secrets in Ereignissen/Logs nur teilweise gefiltert | 🟡 → behoben (bekannte Werte + typische Schlüsselformate) |

## Priorisierte Reihenfolge (umgesetzt in dieser Phase)
1. Zuverlässigkeit Agenten: 400-Behandlung, Sperrbuch, Failover, Wechselbremse, Tool-Erkennung.
2. Sicherheit: explizite Workflow-Secrets, Maskierung.
3. Anbieter erweitern (nur mit belegtem kostenlosem Zugang).
4. Model Hub: Fähigkeiten mit Nachweis, Tests, Sync, Sammlungen, Agentengruppen.
5. Chat-Fortschritt.
6. Performance: gemeinsamer Takt, keine unnötigen Live-Abfragen.
7. Werkzeuge: Inventar, 2 neue Werkzeuge, Tests.
8. Dokumentation.

Offene Punkte: FEATURE_GAP_ANALYSIS.md.
