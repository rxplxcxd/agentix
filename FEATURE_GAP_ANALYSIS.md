# FEATURE_GAP_ANALYSIS – Was noch fehlt (Stand 01.12.2026)

## Aus früheren Plänen noch offen
| Funktion | Grund / nächster Schritt |
|---|---|
| Push-Benachrichtigungen bei geschlossener App | braucht Web-Push mit Server-Schlüssel und Sender – im serverlosen, kostenlosen Aufbau nur über einen Worker im Dauerbetrieb denkbar |
| Gemeinsame Projekte/Teams | Rollen und geteilte Firestore-Bereiche + Regeländerung |
| Kostenloser Vorschau-Link für Web-Ergebnisse (Pages-Branch) | Pages-Konfiguration im Projekt-Repository |
| Store-Veröffentlichung (App Store, Google Play) | Konten mit Gebühren – Entscheidung des Nutzers (DISTRIBUTION.md) |
| Sandbox-Benutzer auf GitHub-Runnern | `useradd` läuft dort in eine Zeitüberschreitung; Werkzeuge laufen dann als Runner-Benutzer (sichtbar im Log). Nächster Schritt: Benutzer im Workflow-Schritt anlegen |

## Aus dieser Phase offen
| Funktion | Stand |
|---|---|
| Echte Anbieter-Tests (Nachweis „T“) | Werkzeug fertig; Ergebnisse entstehen beim Nutzer (Schlüssel lagen hier nicht vor) |
| Kontextfenster-Test | bewusst nicht automatisiert (Kontingent); Wert aus Anbieter-API |
| Bildgenerierung/-bearbeitung als Agenten-Werkzeug | erst sinnvoll mit bestätigt kostenlosem Modell |
| Audio-Transkription, OCR, PDF als eigene Werkzeuge | über `run_python` möglich; eigene Werkzeuge offen |
| Tests für GitHub-API-Werkzeuge (search/clone/actions/PR/issue), git_pull, fail_task, save_note | ohne automatischen Test |
| Automatische Katalog-Synchronisierung im Hintergrund (zeitgesteuert) | derzeit manuell bzw. per Worker-Aufgabe |
| Chatverlauf-Virtualisierung für sehr lange Chats | Paging vorhanden |
| Gemessene 120-Hz-Bildraten auf echten Geräten | nur beim Nutzer messbar |
| Anbieterdoku direkt prüfen | aus der Entwicklungsumgebung per Netzwerkregel gesperrt; Angaben aus offiziellen Suchtreffern bzw. als Drittquelle markiert |

## Bewusst nicht umgesetzt
- Kostenpflichtige Fallbacks, automatische Aufladung, Aktivierung von Anbietern mit unklarer Abrechnung.
- Simulierte Anbieter oder vorausgefüllte Testergebnisse.
