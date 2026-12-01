# FEATURES – Was Agentix einzigartig macht und was noch fehlte

Stand 01.12.2026. Analyse aus Nutzersicht: Welche Workflows braucht jemand, der vom iPhone aus Cloud-Agenten
arbeiten lässt – ohne PC, ohne Kosten? Status: `[x]` umgesetzt und getestet · `[~]` teilweise · `[ ]` offen.

## 1. Alleinstellungsmerkmale (bereits vorhanden)
- Agenten laufen **ohne eigenen PC** in kostenlosen GitHub-Actions-Workern, überleben Abbrüche (Checkpoints, Recovery).
- **Zero-Cost-Garantie** auf allen Ebenen: Modelle, Fallbacks, Integrationen; kostenpflichtige Dienste werden nie automatisch genutzt.
- **Ehrliche Ressourcenanzeige** mit Datenqualität (vom Anbieter bestätigt, gemessen, geschätzt, UNKNOWN).
- **Modellunabhängigkeit**: Master Supervisor übergibt laufende Aufgaben an ein anderes kostenloses Modell (Übergabepaket, Validierung, QA).
- **Integration Hub**: MCP-Server (Protokolle 2026-07-28 und 2025), API-Adapter und native Werkzeuge in einer Registry.

## 2. Lücken in der Oberfläche (dieses Paket)
- [x] **Integration Store**: Katalog mit Kategorien, Suche, Filtern (offiziell/geprüft/Community, MCP/API/nativ), Detailseiten
      mit Quellen, Kosten, Berechtigungen, Werkzeugen; Installation, Schlüssel (verschlüsselt), Verbindungstest im Browser
      bzw. im Worker, Berechtigungen je Stufe, Deinstallation; Live-Suche im offiziellen MCP-Registry; eigener Server per
      Formular oder JSON-Import.
- [x] **Smart-Switch-Anzeige**: aktives Modell je Agent, Wechselverlauf mit Grund/Checkpoint/Bewertung, Vorschläge im
      Modus „Ask Before Switching“ mit Auswahl, „Modell wechseln“ für laufende Aufträge, Wechselmodus je Auftrag.
- [x] **Schreibmaschinen-Animation** für neue Antworten (adaptive Geschwindigkeit, Cursor, Reduced Motion, alte Nachrichten sofort).
- [x] **Scroll-/Layout-Prüfung** aller Seiten auf iPhone und Desktop als automatischer Test.

## 3. Neue Funktionen für starke Workflows
| Funktion | Warum | Status |
|---|---|---|
| **Befehlspalette** (⌘K / Suchsymbol) | In Sekunden zu jedem Chat, Auftrag, jeder Seite und Aktion – auch auf dem iPhone | [x] |
| **Laufende Agenten steuern** („Anweisung senden“) | Kurskorrektur ohne Abbruch: Die Anweisung erreicht den Agenten am nächsten kontrollierten Punkt | [x] |
| **Weiterarbeiten** an einem abgeschlossenen Auftrag | Folgeauftrag auf demselben Arbeitsbranch mit Ergebnis-Kontext statt Neubeginn | [x] |
| **Vorlagen (Workflows)** | Wiederkehrende Aufträge mit Modi/Projekt/Modellwechsel-Modus speichern und mit einem Tipp starten | [x] |
| **Benachrichtigungen** | Hinweis, wenn ein Auftrag fertig ist, eine Freigabe braucht oder scheitert (Systembenachrichtigung, wenn erlaubt) | [x] |
| **Bericht exportieren** | Auftrag als Markdown-Bericht (Aufgaben, Ergebnisse, Dateien, Checkpoints, Modellwechsel) teilen | [x] |
| Push-Benachrichtigungen bei geschlossener App | braucht einen Push-Dienst (Web Push + Server) – im kostenlosen, serverlosen Aufbau nicht ohne Weiteres möglich | [ ] |
| **Live-Diktat** | Mikrofon im Eingabefeld: Gesprochenes erscheint sofort im Textfeld (Web Speech API, kostenlos, ohne Server), automatischer Neustart nach Pausen | [x] |
| Gemeinsame Projekte/Teams | erfordert Rollen und geteilte Firestore-Bereiche | [ ] |
| Kostenloser Vorschau-Link für Web-Ergebnisse (Pages-Branch) | sinnvoll für Webprojekte; braucht Pages-Konfiguration im Projekt-Repository | [ ] |

## 4. Paket 2.2 – Produktgefühl
| Funktion | Warum | Status |
|---|---|---|
| **Eigene Anweisungen** | Ein freier Text (plus optional Name der KI und Anrede) gilt in jedem Chat und für alle Agenten | [x] |
| **Visuelle Zwischenergebnisse** | Screenshots, Renderings und Videos erscheinen sofort als eigene Meldung mit Vorschau in der Auftragskarte | [x] |
| **Denk-Indikator** | Sechs fließend wechselnde Punkt-Formen (60 fps, nur transform/opacity) mit echten Zuständen: Modellwahl, Anfrage, Wartezeit, laufende Werkzeuge | [x] |
| **Startanimation** | Logo-Strahlen schießen aus der Mitte, Schriftzug steigt auf – nur solange die App ohnehin lädt | [x] |
| **Aufgeräumte Seitenleiste** | Aufträge, Projekte, Dateien oben; Modelle, Integrationen, Tools, Automatisierungen, Agenten, Ressourcen in der „Werkstatt“ | [x] |
| **Bewegung** | Seiten-/Chatwechsel, Schalter mit Federung, Tabs, Chips, Karten, Toasts, Freigaben – „Reduzierte Bewegung“ wird respektiert | [x] |

## 5. Paket 2.3 – Für alle bereit
| Funktion | Warum | Status |
|---|---|---|
| **Gedächtnis über Chats** | Erinnerungen und Chat-Zusammenfassungen, relevant ausgewählt, transparent und löschbar | [x] |
| **Passphrasen-Safe** | Tresor-Passphrase nie mehr verlieren – mit zweitem Passwort gesichert | [x] |
| **Integrations-Logos** | Einfarbig, transparent, im App-Design | [x] |
| **Live-Deck (Desktop)** | Terminal, Aufgaben, Vorschau und Kennzahlen gleichzeitig | [x] |
| **Onboarding** | Intro und geführte Einrichtung für neue Nutzer | [x] |
| **Worker-Umgebungen** | Dauerbetrieb auf PC, Server, Docker, Hugging Face | [x] |
| **Native Apps** | Android-APK, Desktop-Installer, itch.io-Paket per Workflow | [x] (Store-Veröffentlichung: Kontoentscheidung des Nutzers) |
