# Token-Effizienz – Bericht (Version 2.7.0, 02.12.2026)

Alle Zahlen stammen aus `tests/integration/token-benchmark.test.ts`. Gemessen werden die **tatsächlich beim Test-Anbieter eingegangenen Request-Bodys** (Bytes), nicht interne Schätzungen. „Vorher“ = bisheriges Verfahren (alle verfügbaren Werkzeuge in jedem Aufruf, `AGENTIX_TOOL_DISCLOSURE=all`), „nachher“ = Progressive Tool Disclosure. Beide Läufe: identischer Auftrag, identisches Skript-Modell, identisches Ergebnis (geprüft).

## 1. Bisheriger Verbrauch
| Auftrag | Aufrufe | Bytes gesamt | Bytes/Aufruf | Werkzeuge je Aufruf |
|---|---|---|---|---|
| Coding (Datei + Test) | 3 | 61 234 | 20 411 | 48 |
| Mehrstufig (2 Dateien, ZIP, Prüfung) | 5 | 103 337 | 20 667 | 48 |
| Discovery (Vergleich zweier Dateien) | 3 | 61 601 | 20 534 | 48 |

Davon entfielen ≈ 5 300 Tokens je Aufruf allein auf Werkzeugschemata (54 Werkzeuge, gemessen in `tests/unit/provider-errors.test.ts`).

## 2. Verschwendungsquellen (gefunden)
1. **Alle Werkzeugschemata in jedem Aufruf** – größter Posten (≈ 70 % eines frühen Aufrufs).
2. **Antwortlänge 8 192 Tokens** wurde bei Groq auf das Minutenlimit angerechnet → 413 bei kleinen Gratis-Limits (2.6.1 behoben).
3. **Wiederholte Lesevorgänge** (gleiche Datei/`git_status` mehrfach) blieben vollständig im Verlauf.
4. **Große ältere Werkzeugausgaben** wurden bis zur Kontextgrenze mitgeschleppt.
5. **Persönliche Anweisungen und Gedächtnis** gingen auch an Subagenten (kommunizieren nur mit dem Hauptagenten).
6. Gedächtnis-Auszüge im Chat verbrauchten das konto-weite OpenRouter-Tageslimit (2.6.1 behoben).

## 3. Neue Architektur
- **Stufe A – Registry + Katalog:** Die bestehende Registry (`runner/integrations.ts`: native, MCP, API) ist die einzige Quelle. Das Modell bekommt nur Kernwerkzeuge (12 + `git_status`, `git_commit`, `spawn_subagent`) mit Schema, alles andere als **Katalog** (Kategorie: Namen, ≈ 150–250 Tokens) im System-Prompt.
- **Stufe B – Discovery:** `discover_tools(query | names)` sucht in natürlicher Sprache oder nach exakten Namen über native **und** MCP-/API-Werkzeuge und lädt Treffer (max. 8 je Suche). Passende Werkzeuge zum Auftrag werden vorab geladen (`preloadFor`: Recherche, Web, Archive, Blender, Unreal, Medien, GitHub …) und die bisherige Integrationsvorauswahl bleibt erhalten.
- **Stufe C – Ausführung:** `Orchestrator.executeTool` prüft jeden Aufruf gegen das **aktuelle Registry-Schema** (`validateArgs`: Pflichtfelder, Typen, Enums), danach unverändert Rollenbeschränkung, Supervisor-Sperre, Berechtigung, Freigabe, Journal. Ein registriertes, aber noch nicht geladenes Werkzeug läuft nur mit gültigen Parametern und wird dabei geladen; ungültige Aufrufe führen zu nichts und bekommen das Schema zurück. Subagents können keine Werkzeuge außerhalb ihrer Rolle nutzen (vorher nur nicht angeboten, jetzt erzwungen).
- **Tool-Cache (`runner/toolset.ts`):** speichert nur Namen; Schemata werden bei jedem Aufruf frisch aus der Registry aufgelöst → keine veralteten Schemata, entzogene Werkzeuge fallen sofort heraus (Invalidierung). Nachgeladene Werkzeuge werden nach 15 ungenutzten Runden wieder entfernt. Reihenfolge stabil (Kern zuerst) für **Präfix-Caching** der Anbieter.
- **Verlauf (`optimizeHistory`):** ältere Ergebnisse wiederholter Lesezugriffe → Verweis; große Ausgaben außer den letzten 8 → Anfang + Ende (in 4er-Blöcken, damit der Anfang der Anfrage selten wechselt). Agententexte, Aufträge und Entscheidungen bleiben unverändert. `read_file` liest bereits Zeilenbereiche.
- **Budgets je Modell:** Kontextfenster, dokumentierte Eingabegrenzen und gelerntes **Token-Limit pro Minute** bestimmen Antwortlänge, Werkzeugauswahl (bei engen Limits Kurzfassungen) und Verlaufsgröße vor dem Senden; bei 413 verkleinert wiederholen statt sperren.
- **Messung:** je Modellaufruf Ereignis mit gemeldeten Input/Output/Cache-Tokens, **gemessenen Request-Bytes**, geschätzter Aufschlüsselung (System, Schemata, Verlauf, Werkzeugergebnisse) und geschätzter Ersparnis; Summen je Auftrag (`run.tokenStats`), sichtbar im Arbeitsbereich → Ressourcen → Token-Analyse mit Kennzeichnung gemeldet/gemessen/geschätzt.

## 4. Tatsächliche Ersparnis (gemessen)
| Auftrag | vorher (Bytes) | nachher (Bytes) | Ersparnis | Aufrufe vorher → nachher |
|---|---|---|---|---|
| Coding | 61 234 | 26 941 | **56 %** | 3 → 3 |
| Mehrstufig | 103 337 | 52 257 | **49 %** | 5 → 5 |
| Discovery per Freitext | 61 601 | 40 319 | **35 %** | 3 → 4 (ein Suchschritt) |

Je Aufruf sinkt die Größe um 49–56 %. Bei sehr kurzen Aufträgen, die ein nicht vorab geladenes Werkzeug brauchen, kostet die Suche einen zusätzlichen Aufruf; bei längeren Aufträgen überwiegt die Ersparnis je Aufruf deutlich.

## 5. Auswirkungen auf die Werkzeugnutzung
- Alle Werkzeuge bleiben erreichbar (Katalog + Discovery); geprüft: Freitext-Suche findet `diff_files`, Namensladen findet `archive_*`, MCP-Werkzeuge werden weiter vorab bzw. per Suche geladen (`tests/integration/mcp.test.ts`).
- Alle bestehenden Agententests bestehen unverändert: Subagents (parallel), Modellwechsel mit Übergabe und QA, Wiederaufnahme nach Checkpoint und Worker-Absturz, MCP-Integration, sehr niedriges TPM-Limit (insgesamt 120 Tests).
- Neu: falsche Parameter werden vor der Ausführung abgefangen (im Benchmark sichtbar: ein Testskript mit falschem Parameternamen wurde korrekt abgewiesen).

## 6. Provider-Kompatibilität
Weiterhin native Tool-Calling-APIs (OpenAI-kompatibel, Gemini); keine generische „Rufe Werkzeug X auf“-Schnittstelle. Präfix-Caching: OpenAI-kompatible Anbieter mit automatischem Caching und Gemini (implizites Caching) profitieren von der stabilen Reihenfolge; gemeldete Cache-Tokens werden angezeigt. Ob ein Anbieter Cache-Tokens günstiger berechnet, ist im Null-Euro-Betrieb irrelevant und wird nicht angenommen.

## 7. Einschränkungen
- Die Aufschlüsselung je Bestandteil ist geschätzt (≈ 3,5 Zeichen/Token); gemeldet werden vom Anbieter nur Summen.
- Werte mit echten Anbietern wurden hier nicht gemessen (keine Schlüssel in der Entwicklungsumgebung); die Token-Analyse zeigt sie bei dir an.
- Aufgabenteilung bei zu großen Anfragen erfolgt über Verdichtung, Werkzeugreduktion und Subagents, nicht durch automatisches Zerlegen einer einzelnen Anfrage.
