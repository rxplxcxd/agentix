# Changelog

## 2.15.0 – 02.12.2026 (Runner 1.14.0)
- **OpenAI als optionaler kostenpflichtiger Anbieter:** Schlüssel im Tresor speichern (Einrichtung → KI-Provider → OpenAI). „Modelle abrufen (ohne Kosten)“ lädt nur die Modellliste, ohne Chat-Aufruf. Angeboten werden nur Text-Chatmodelle, alle starten **deaktiviert**. Anfragen nutzen `max_completion_tokens`; Reasoning-Modelle (o-Serie, GPT‑5) bekommen keinen `temperature`-Wert, dafür `reasoning_effort`.
- **Budget (Einstellungen → Limits):** Höchstbetrag 1 / 5 / 10 / 25 € oder eigener Betrag. Angezeigt werden Restbudget, Verbrauch und Kosten je Auftrag; „Neuen Zeitraum beginnen“ setzt den Verbrauch zurück.
  - Vor jedem kostenpflichtigen Aufruf prüft Agentix die Höchstkosten; reicht das Budget nicht, wird nicht gesendet.
  - Ohne Budget, ohne bekannten Preis oder im Zero-Cost-Modus (Standard) bleibt alles gesperrt.
  - Kostenpflichtige Modelle werden nie automatisch gewählt, auch nicht als Ersatz. Keine Aufladung.
- Kosten sind eine Schätzung: gemeldete Tokens × Listenpreis (Agentix-Preisliste, Stand 06/2026) × Kurs 0,92 €/$.
- **Nicht praktisch verifiziert:** Es wurde kein echter OpenAI-Aufruf ausgeführt. Anfrageformat, Authentifizierung und Fehlerbehandlung sind nur gegen abgefangene Antworten getestet.

## 2.14.0 – 02.12.2026 (Runner 1.13.0)
- **Anbieterbibliothek:** Für jeden Anbieter siehst du vor dem Verbinden die Zugangsart (ohne Konto, kostenloses Konto, nur Testguthaben, kostenpflichtig), ob eine Kreditkarte nötig ist, ob kommerzielle Nutzung erlaubt ist, wie verlässlich die Angaben sind und wann sie geprüft wurden. Widersprüchliche Quellen werden als solche angezeigt.
- **Neu beobachtet:** Pollinations und SiliconFlow. Beide sind als unbestätigt markiert und erst nach deiner Kosten-Bestätigung und einem erfolgreichen Verbindungstest nutzbar.
- `PROVIDER_CATALOGUE.md`: Übersicht aller Anbieter mit Quellen.

## 2.13.0 – 02.12.2026 (Runner 1.12.0)
- **Automationen mit Workflow-Engine:**
  - **Auslöser:** Zeitplan, manuell, Home-Assistant-Zustand ändert sich, neuer Pull Request oder neues Issue.
  - **Schritte:** Wenn/Sonst mit Regeln (Uhrzeiten, Zahlen, Text), Gleichzeitig, Für jedes, Warten (Minuten oder bis Uhrzeit), Freigabe, Variablen, Webanfrage (HTTPS), Benachrichtigen, Agent beauftragen, KI-Entscheidung (nur erlaubte Antworten), Unter-Workflow, Beenden.
  - **Je Schritt:** Wiederholungen, Zeitlimit und Fehlerverhalten einstellbar.
  - Der Zustand wird gespeichert: Warten und Freigaben setzen nach einem Worker-Neustart am selben Schritt fort.
- **Home Assistant:** Zustände lesen und Geräte steuern über die REST-API deiner Instanz (Token nur im Worker, nie im Log).
- **Editor wie Kurzbefehle:** Vorlagen (Abends Licht an, Morgenbriefing, Pull Requests prüfen, Website überwachen, Wochenrecherche, Aufräumen mit Rückfrage), verschachtelte Schritte, Expertenmodus (JSON mit Prüfung), **Probelauf im Browser ohne Nebenwirkungen**, Verlauf je Lauf, Freigeben/Ablehnen, Jetzt ausführen, Pausieren, Löschen mit Bestätigung.
- Fehlerbehebungen aus der Online-CI: PDF-Erzeugung prüft sich auch ohne pypdf; Godot meldet eine fehlende Hauptszene verständlich.

## 2.12.0 – 02.12.2026 (Runner 1.11.0)
- **Neue Werkzeuge statt „Geplant“:**
  - **PDF Manager:** Infos, Text, Seite als Bild (mit Texterkennung), zusammenführen, teilen, Seiten entnehmen/entfernen/drehen/umsortieren, Formulare lesen und ausfüllen, PDF aus Text. Jede Ergebnisdatei wird geprüft.
  - **Datenbanken:** SQLite, PostgreSQL und MySQL. Schema ansehen, lesend abfragen und exportieren. Änderungen nur mit deiner Freigabe; zerstörende Anweisungen zusätzlich mit Bestätigung, SQLite wird vorher automatisch gesichert. Zugangsdaten nur über Secret-Namen, nie im Text.
  - **C#/.NET:** bauen, testen und veröffentlichen, mit Fehlern nach Datei, Zeile und Code sowie Testergebnissen.
  - **Godot:** Projekt-Infos mit Versionsprüfung, Import, Syntaxprüfung aller Skripte, Lauf ohne Bildschirm, Tests (GUT/gdUnit4), Export. Die Engine wird bei Bedarf mit SHA-512-Prüfung geladen.
  - **Unity:** Analyse und Prüfung ohne Editor (fehlende .meta-Dateien u. a.). Build und Tests nur mit Editor und Lizenz im Worker, sonst ehrlicher Hinweis.
- **Abhängigkeitsmanager:** erkennt ffmpeg (inkl. Codecs), Godot, .NET, pypdf, poppler, Tesseract und Datenbank-Clients mit Version und Lizenz. Installiert wird nur über signierte Pakete oder mit Prüfsumme; ffmpeg wird bei Bedarf automatisch nachinstalliert.
- **@-Fähigkeiten:** @PDF, @Datenbank, @DotNet, @Godot, @Unity.
- **Neues Repository direkt im Auswahldialog:** Name mit Prüfung, privat/öffentlich, README, .gitignore, Lizenz, Startbranch. Danach wird es sofort ausgewählt.
- **Benachrichtigungen neu:** 13 Kategorien, Texte aus dem echten Ergebnis (kein „fertig“ bei fehlgeschlagenen Prüfungen), Ruhezeit mit Ausnahme für Dringendes, Projekte stummschalten, Verlauf in der App.
- CI: Desktop-Prüftest installiert keine Pakete mehr (behebt Zeitüberschreitung auf Runnern).

## 2.11.0 – 02.12.2026 (Runner 1.10.0)
- **Fähigkeiten statt Zwang zum Agentenmodus:** zentrale Registry; Websuche, Deep Research, Repository lesen, Modelle vergleichen, exakt rechnen, Dateien analysieren, Visualisieren, Planen, Übersetzen und Zusammenfassen laufen direkt im Chat mit dem gewählten Modell – auch ohne Tool Calling. Agentix sammelt die Daten vorher selbst; Quellen erscheinen unter der Antwort.
- **@-Erwähnungen:** „@“ im Eingabefeld öffnet die Fähigkeiten (Suche, Tastatur, Touch). Coding, Debugging, Blender & Co. schalten den Agentenmodus automatisch ein („Agentenmodus wurde aktiviert, da diese Funktion autonome Werkzeugausführung benötigt.“) und beim Entfernen wieder aus. Das gewählte Modell bleibt, wenn es Werkzeuge kann.
- **Weiterarbeiten ohne Modell mit Werkzeugen:** Ist keines frei, bereitet ein Modell ohne Werkzeuge Analysen und Umsetzungsentwürfe vor (Agentix liest die Dateien selbst). Die Ergebnisse bleiben als „vorbereitet · ungeprüft“ markiert, bis ein Modell mit Werkzeugen sie prüft. Danach pausiert der Auftrag mit klarer Begründung bis zum nächsten Reset.
- **Ehrliche Limits:** Sperren nach Anbieterantworten und Kontingent-Messwerte ergeben eine gemeinsame Anzeige. Limitarten werden getrennt angezeigt, jede Reset-Zeit nennt ihre Herkunft (Anbieter, Dokumentation, Agentix-Wartezeit oder Schätzung).
- **Diktat in der iPhone-App:** Wo die Live-Erkennung gesperrt ist (Home-Bildschirm-App), nimmt Agentix echt auf und lässt kostenlos über Groq Whisper oder Gemini transkribieren. Die Pegelanzeige folgt dem echten Mikrofon, Fehler werden verständlich gemeldet, die Aufnahme bleibt bei Netzfehlern erhalten.
- **Chats löschen** (mit Bestätigung), **langes Drücken** öffnet das Chat-Menü, **Profil bleibt unten** in der Seitenleiste fixiert.
- **Dark Mode** matt und ruhig statt Neon. **Meldungen** mit kurzem Titel, Erklärung und aufklappbaren Details.

## 2.10.0 – 02.12.2026
- **Ruhigeres Erscheinungsbild:** augenschonende Salbei-Palette (hell: warmes Grau-Grün, dunkel: tiefes Waldgrün) statt reinem Schwarz/Weiß; Serifenschrift der Startseite bleibt.
- **Startseite lebendig, aber dezent:** Zeile mit Schreibmaschinen-Effekt zeigt wechselnde Beispielaufträge (antippen übernimmt den Auftrag), langsam rotierender Logo-Ring, sanft wandernder Farbschleier; bei „Bewegung reduzieren“ statisch.
- **Neues Logo** (Sechseck) in App, Startanimation (zeichnet sich ein und dreht), Favicon, App-Icons und Desktop-Fenster.
- **Natives Gefühl:** Buttons mit iOS-Federkurve und Drückeffekt, Karten und Listen mit Haarlinien statt Schatten, Mitteilungen als kompakte Kapsel oben (höchstens zwei), Glas-Effekt für Kopfzeile, Blätter mit Federanimation; Eingabefelder ohne iOS-Zoom.
- **Weniger Technik-Jargon:** „unbekannt“ statt UNKNOWN, „nur kostenlos“ statt FREE_ONLY, Verbindungsfehler als „Keine Verbindung“; keine Avatare und kein Funkel-Symbol mehr im Chat.
- Windows/macOS/Linux-Desktop: Fensterhintergrund passend zur App (kein weißes Aufblitzen), Version 2.10.0.

## 2.9.0 – 02.12.2026
- **Agentenverlauf im Stil von Claude Code:** im Chat erklärender Text, dazwischen aufklappbare Arbeitsschritte („2 Dateien erstellt, 1 Befehl ausgeführt +126 −4 ›“), Aufgaben-Checkliste, ruhige Zeile „Wird ausgeführt: … · 9 min“; doppelte Fortschrittsnachrichten entfallen. Desktop-Live-Spalte mit Kontextnutzung, Ausgaben (+/−) und Hintergrundaufgaben.
- **Erweiterungen (Einstellungen → Erweiterungen)** mit Checklisten:
  - Web-Push über Firebase Cloud Messaging, Versand durch den Cloud-Worker (kostenlos, kein Server); Service Worker zeigt Benachrichtigungen auch bei geschlossener App; Ende-zu-Ende-Test.
  - GitHub App per Manifest-Ablauf (1 Klick), Schlüssel nur als Actions-Secret, kurzlebige Installations-Tokens je Repository im Worker.
  - Desktop-Steuerung: Backend-Schnittstelle, virtueller Bildschirm (Xvfb), Fähigkeitserkennung, Worker-Praxistest, Umgebungsvergleich.
- Secrets: erneuerte Tokens werden zusätzlich aus Logs entfernt (`addSecrets`).

## 2.8.0 – 02.12.2026
- **Interaktive Darstellungen im Chat:** Diagramme (Balken, Linie, Kreis, Donut), sortier-/filterbare Tabellen mit Summen (mobil als Karten), Kennzahlen, Rechner mit Reglern, Verlauf und Aufteilung, Zeitachsen, Vergleichskarten. Sicher: nur geprüftes JSON, eigener Formel-Auswerter ohne eval, eigenes SVG; Datenherkunft gekennzeichnet; Zurücksetzen; reduzierte Bewegung unterstützt.
- **Evidenzbasierter Abschluss:** Prüfung ohne KI vor „fertig“ (JSON, JS/Python-Syntax, HTML inkl. Inline-Skripte, ZIP, Bilder, Projektskripte) mit bis zu zwei Reparaturrunden; Prüfbadge in der Auftragskarte.
- **Subagents nur, wenn sparsam:** kein Start bei knappem gemeldetem Kontingent oder geteiltem kleinem Token-Limit.
- MISSION_STATUS.md: Abgleich beider Missionen (vorhanden/teilweise/fehlend) und nächste Schritte.

## 2.7.0 – 02.12.2026
### Token-Effizienz (Details: TOKEN_EFFICIENCY.md)
- Progressive Tool Disclosure: Kernwerkzeuge + Katalog statt aller Schemata; `discover_tools` sucht nativ, MCP und API per Freitext oder Namen und lädt Treffer; aktive Werkzeugliste mit Invalidierung und Entladen ungenutzter Werkzeuge.
- Zentrale Parameterprüfung gegen das Registry-Schema vor jeder Ausführung; Subagents strikt auf ihre Rollenwerkzeuge begrenzt.
- Verlauf: veraltete Wiederholungs-Lesezugriffe und große ältere Ausgaben verdichtet (cache-freundlich in Blöcken).
- Token-Analyse je Auftrag (gemeldet/gemessen/geschätzt) im Arbeitsbereich → Ressourcen.
- Gemessen: 49–56 % weniger übertragene Daten je Aufruf bei identischem Ergebnis.

## 2.6.1 – 02.12.2026
### Behoben (aus deinem echten Auftrag „2D-Plattformer“)
- **Gemini fälschlich 24 h gesperrt:** Google schreibt bei jedem Gratis-Limit „check your plan and billing details“. Agentix las „billing“ als „Zahlung nötig“ und sperrte *alle* Gemini-Modelle bis zum nächsten Abend. Jetzt werden Googles strukturierte Angaben ausgewertet (Minute/Tag, Wartezeit „retry in 33s“, „limit: 0“ = Modell nicht im Gratis-Kontingent). Bestehende falsche Sperren werden automatisch ignoriert.
- **Groq HTTP 413 „Request too large“:** Agentenanfragen schickten alle 54 Werkzeuge (≈ 5 300 Tokens) und erlaubten 8 192 Antwort-Tokens – mehr als die 6–8 K Tokens/Minute des Gratisplans. Jetzt: Token-Limit pro Modell wird aus Headern bzw. der 413-Meldung gelernt und gespeichert; Antwortlänge, Werkzeugauswahl (Kurzfassungen der wichtigsten Werkzeuge) und Verlauf passen sich an; nach einem 413 wird verkleinert am selben Modell weitergearbeitet statt es 2 h zu sperren.
- Gedächtnis-Auszüge verbrauchen keine OpenRouter-Anfragen mehr für Routinenachrichten (50/Tag gelten für alle :free-Modelle zusammen).
### Agentenkarte
- Während der Worker automatisch startet: nur ein ruhiges Statusbanner mit Lichtlauf („Cloud-Worker startet · 31 s“), kein „Worker starten“-Knopf, keine leere Timeline.
- Eine Hauptaktion nur bei Bedarf (Fortsetzen / Neuen Worker starten); Pausieren, Verlauf kopieren, Abbrechen im „⋯“-Menü; runde Formen.
- Automatische Wiederaufnahme sichtbar als „Geht in 52 min automatisch weiter“.

## 2.6.0 – 01.12.2026
### GitHub: Repository frei wählen
- **Repository-Auswahl als eigene Oberfläche:** zeigt alle Repositories, auf die dein GitHub-Token Zugriff hat (privat/öffentlich, Standardbranch, zuletzt aktiv, „nur lesen“, Worker-Repository markiert), mit Suche.
- **Erkennung im Chat:** Schreibst du über GitHub, ein Repository, Branches, Commits, Issues oder Pull Requests und es ist keins gewählt, fragt Agentix zuerst „Mit welchem Repository soll ich arbeiten?“. Danach startet der Agent mit diesem Repository.
- Repository je Chat (Schaltfläche im Eingabefeld), gespeichert am Chat; Vorrang vor Projekt- und Worker-Repository.
- **Worker arbeitet im gewählten Repository:** klont es und arbeitet auf `agentix/…`-Branches dort – nicht mehr nur im Worker-Repository. Zugriff über deinen GitHub-Token nur nach ausdrücklicher Freigabe („Erlauben und auswählen“), verschlüsselt als Repository-Secret.
- GitHub-Integration: Abschnitt „Repositories“ – freigegebene Repositories ansehen und direkt einen Chat damit starten.
### Modellauswahl
- Modelle mit erreichtem Kontingent (Resource Manager) sind ebenfalls nicht auswählbar – mit Grund und „wieder ab …“.
### Ressourcen
- Neu aufgebaut: Statusübersicht (frei/knapp/pausiert, nächste Freigabe), Modelltafel sortiert nach Dringlichkeit mit Balken und „bis 01:00“, Zeitleiste der nächsten 24 Stunden, Anbieterkacheln mit Ringanzeige, Plattformkontingente kompakt; Worker und Prognosen eingeklappt.

## 2.5.2 – 01.12.2026
### Chat
- **Modellauswahl kennt den Status vorher:** Gruppen „Sofort verfügbar“, „Über Cloud-Worker“, „Gerade pausiert“ (mit Grund und „wieder ab …“) und „Nicht nutzbar“ (mit Grund). Eingestellte Modelle erscheinen nicht mehr.
- **Automatisches Ausweichen statt Fehlermeldung:** Fällt ein Modell aus (eingestellt/404, Tageslimit, Störung, Schlüssel), antwortet in derselben Nachricht das nächste kostenlose Modell; unter der Antwort steht ein kurzer Hinweis.
- Eingestellte Modelle (404) werden sofort aus der Auswahl genommen; der Katalog wird im Hintergrund aufgefrischt und findet Nachfolger.
- Verbindungsabbruch: ein erneuter Versuch am selben Modell; danach anderes Modell. Ohne Internet eine klare Meldung.
- Die irreführende Meldung „aus dem Browser nicht erreichbar (CORS)“ bei Gemini entfällt – Google erlaubt Browser-Aufrufe (per Preflight geprüft); es war ein Verbindungsabbruch.
- **Jedes Modell im normalen Chat:** Anbieter ohne Browser-Zugriff antworten über den Cloud-Worker (ein Modellaufruf, keine Werkzeuge, kein Agent). Bei Anbietern mit unbekanntem Verhalten erkennt die App eine CORS-Sperre selbst und merkt sie sich.
### iPhone
- Tastatur: Die App folgt exakt dem sichtbaren Bereich (Höhe und Versatz), Verrutschen des Dokuments wird zurückgesetzt – das Eingabefeld bleibt über der Tastatur sichtbar, auch nach dem Schließen.
### CI
- CORS-Prüfung aller Anbieter-Endpunkte (nur Preflight, ohne Schlüssel und Kosten).

## 2.5.1 – 01.12.2026
### Behoben (aus dem Protokoll eines echten Auftrags)
- Ein einzelner vorübergehender Fehler (5xx, Zeitüberschreitung, Netzwerk, kurzes Minutenlimit) löst keine Übergabe mehr aus: zwei Wiederholungen am selben Modell mit Wartezeit, sichtbar im Verlauf.
- Ältere Modelleinträge ohne Fähigkeitsnachweis erhalten beim Laden die Tool-Calling-Schätzung nach Modellfamilie – Agenten finden Ersatzmodelle sofort, ohne vorherige Katalog-Synchronisierung.

## 2.5.0 – 01.12.2026 – Master Development Phase

### Neu
- **Intelligentes Failover**: Fehleranalyse je Modellaufruf (429, 402, 401/403, 404, 400 nach Inhalt, 5xx, Zeitüberschreitung, Netzwerk) mit Modell- oder Anbietersperre, Reset-Zeitpunkt bzw. exponentiellem Backoff; gemeinsames Sperrbuch für Browser und alle Worker.
- **6 neue Anbieter**: NVIDIA NIM, OVHcloud AI Endpoints (anonym), Z.ai GLM-Flash, Cloudflare Workers AI, SambaNova, Cohere-Trial – mit Nachweisstatus (PROVIDER_MATRIX.md).
- **Model Hub**: „Meine Modelle“ mit kombinierbaren Filtern, Fähigkeiten mit Nachweis (laut Anbieter / getestet / Schätzung), getrennte Bild-, Audio- und Videofähigkeiten, standardisierte Modelltests (Browser und Worker), Katalog-Synchronisierung, Ansicht gesperrter Anbieter.
- **Modellsammlungen** (statisch/dynamisch, Vorlagen per Klick, Import/Export) und **Modellgruppen je Agentenrolle** mit Fallback-Kette.
- **Fortschritt im Chat**: Start, Plan, Schritte, eigene Statusmeldungen, Modellwechsel mit Grund, Fehler, Pausen – aus echten Ereignissen, gedrosselt.
- Werkzeuge `http_request` (lesend) und `diff_files`.

### Verbessert / behoben
- HTTP 400 führt zu Modellwechsel statt Abbruch; Wechselbremse; Tool-Calling-Erkennung für Groq/Mistral/NVIDIA; Gemini-Bildmodelle ohne Tools.
- Worker-Workflow übergibt nur benötigte Secrets (keine pauschale Weitergabe) und wird automatisch aktualisiert; Secret-Maskierung in Ereignissen, Chat und Logs.
- Gemeinsamer, pausierender Zeittakt; keine Live-Abfragen für eingeklappte beendete Aufträge.
- Neue Berichte: PLATFORM_AUDIT, PROVIDER_MATRIX, MODEL_CATALOG, MODEL_COLLECTIONS, TOOL_INVENTORY, UI_UX_AUDIT, FEATURE_GAP_ANALYSIS, IMPLEMENTATION_REPORT.

## 2.4.0 – 01.12.2026

### Neu – Oberfläche nach Vorbild großer KI-Plattformen
- **Neue Navigation**: Seitenleiste mit „Neuer Chat“, „Suchen“, Agenten, Projekte, Dateien, Integrationen; Chats nach Datum gruppiert (Heute, Gestern, Letzte 7/30 Tage, Monate) mit Menü zum Umbenennen und Archivieren; Kontomenü unten (Einstellungen, Personalisierung, Modelle, Ressourcen, Einrichtung, Farbschema, Tresor, Einführung, Abmelden). Auf dem Desktop einklappbar zur Icon-Leiste (⌘\\).
- **Einstellungs-Hub**: Bereiche Allgemein, Personalisierung, Sicherheit & Tresor, Modelle, Werkzeuge, Automatisierungen, Kosten & Limits, Ressourcen, Worker, Einrichtung – Desktop mit Seitennavigation, iPhone als gruppierte Liste mit Unterseiten.
- **Eingabefeld**: „+“ für Projekt, Arbeitsmodi, Modellwechsel und Vorlagen; Agent-Schalter; Modellwahl mit Limitanzeige in einem Knopf; neuer Chat auf dem Desktop mit mittigem Eingabefeld und Vorschlägen darunter.
- **Große Seitentitel** wie in iOS, die beim Scrollen in die Kopfzeile wandern; Agenten-Seite mit Reitern Aufträge/Instanzen; einheitliche Seitenköpfe, neue Icons.

### Behoben
- **Agenten mit Gemini scheiterten mit HTTP 400**: Die Schema-Umwandlung entfernte Parameter, die wie Schema-Schlüsselwörter heißen (z. B. `pattern` bei „Dateien durchsuchen“). Jetzt werden nur Schlüsselwörter entfernt; „required“ nennt nur vorhandene Felder.
- **Nachvollziehbare Worker-Protokolle**: Modellwahl, Modellaufrufe mit Dauer, Werkzeuge und Status erscheinen kompakt im GitHub-Actions-Log.

## 2.3.1 – 01.12.2026

### Behoben
- **Agentenmodus startete nie**: Der Worker brach in der echten Datenbank mit `Firestore 403 PERMISSION_DENIED` ab, weil er Server-Transaktionen nutzte (nur der Emulator erlaubt sie für Nutzer-Tokens). Leases laufen jetzt wie in den Firebase-SDKs optimistisch mit Vorbedingungen (`updateTime`/`exists`); ein Test stellt sicher, dass keine Server-Transaktionen mehr verwendet werden.
- **Runner aktualisiert sich selbst**: Vor jedem Worker-Start wird geprüft, ob im Projekt-Repository die aktuelle Runner-Version liegt, und sie wird bei Bedarf (SHA-256 geprüft) ersetzt.
- **Schnellerer Worker-Start**: Sandbox-Einrichtung und Werkzeugerkennung laufen parallel, kürzere Zeitgrenze.
- **Schnellere Chat-Antworten**: Die Limitprüfung nutzt die live beobachteten Verbrauchsdaten statt pro Anfrage mehrerer Datenbankabrufe; Nachricht speichern, Chat anlegen und Verbrauch buchen warten nicht mehr auf die Server-Bestätigung.

## 2.3.0 – 01.12.2026

### Neu
- **Gedächtnis über Chats hinweg**: Erinnerungen (Vorlieben, Projekte, Ziele, Personen) werden nach Gesprächen von einem kostenlosen Modell vorgeschlagen, mit vorhandenen abgeglichen (keine Dubletten, Veraltetes wird ersetzt, keine Geheimnisse) und nach Relevanz abgerufen; dazu Kurz-Zusammenfassungen je Chat, damit Wissen aus anderen Chats einfließt. Gilt im Chat und in Agentenaufträgen. Verwaltung in den Einstellungen (anheften, bearbeiten, vergessen, selbst hinzufügen); Antworten zeigen, wie viele Erinnerungen genutzt wurden.
- **Passphrasen-Safe**: Die Tresor-Passphrase lässt sich mit einem zweiten Passwort verschlüsselt sichern und bei Bedarf anzeigen, kopieren und direkt zum Entsperren nutzen; ohne Safe gibt es einen sauberen „Tresor zurücksetzen“-Weg.
- **Integrations-Logos**: einfarbige Markenzeichen (Simple Icons, CC0) in der Akzentfarbe, auch für Registry- und eigene Server; sonst passende App-Symbole.
- **Live-Deck**: Terminal aus echten Befehlen, Aufgaben-Checkliste, letzte Vorschau und Kennzahlen – auf breiten Bildschirmen als eigene Spalte, sonst als Reiter „Live“.
- **Einführung und Einrichtung**: animiertes Intro (3 Folien), Einrichtung mit Fortschrittsring, Pipeline-Grafik, Zeitangaben je Schritt und animiertem GitHub-Token-Tutorial.
- **Worker-Umgebungen**: Dauerbetrieb des Runners (`AGENTIX_DAEMON=1`) für eigenen PC, Docker/Server oder Hugging Face Space, Dockerfile, `start-worker.sh`, Auswahl „Wer übernimmt neue Aufträge?“.
- **Native Apps**: Workflow baut Android-APK (Capacitor), Desktop-Installer (Tauri) und ein Web-ZIP für itch.io – siehe DISTRIBUTION.md.

### Behoben
- Alte Chats luden teils nicht: Aufträge werden je Chat nachgeladen (nicht nur die letzten 60), lange Chats zeigen die neuesten Nachrichten mit „Ältere laden“, fehlende Felder werden repariert, die Chatliste lädt auf Wunsch weiter.

## 2.2.0 – 01.12.2026

### Neu
- **Live-Diktat**: Mikrofon im Eingabefeld schreibt Gesprochenes sofort ins Textfeld (Web Speech API), setzt nach Pausen automatisch fort, verdoppelt keine Safari-Teilergebnisse; Tippen beendet das Diktat.
- **Eigene Anweisungen** (Einstellungen): Name der KI, Anrede und beliebig langer Freitext (bis 12 000 Zeichen) – im Chat und in allen Agenten (Haupt- und Subagents) berücksichtigt; Plattformregeln haben Vorrang.
- **Visuelle Zwischenergebnisse**: Bild- und Video-Ergebnisse (Screenshots, Renderings) erscheinen als eigene Meldung mit Vorschau in der Chronik; `publish_artifact` ist für Zwischenstände gedacht.
- **Denk-Indikator** mit sechs Formen und echten Statusmeldungen; laufende Aufträge zeigen, welche Werkzeuge gerade arbeiten.
- **Startanimation** mit dem Logo, **neue Seitenleiste** mit „Werkstatt“, Suche in der Seitenleiste, Dutzende Mikroanimationen.
- Produkttexte geschärft (kostenlose Agentic-/Vibe-Coding-Plattform) und Erklärtexte gekürzt. Neue Icons aus Lucide (ISC).

### Behoben
- Startbildschirm scrollte beim Laden ungewollt nach unten.

## 2.1.0 – 01.12.2026

### Neu
- **Master Supervisor & Modellübergabe**: Fähigkeitsprofile mit Datenherkunft, aufgabenbezogene Kompatibilitätsbewertung (vollständig/weitgehend/eingeschränkt/nicht geeignet), Übergabepaket `agentix.handoff/v1` (18 Bestandteile, versioniert, Integritätsprüfung, an das Kontextfenster angepasst), Auslöser (Rate Limit, Tages-/Monatskontingent, Ausfall, Kontextfenster, Modellfehler, Budget, Nutzerwunsch, Wiederaufnahme), Modi Automatic Smart Switch / Ask Before Switching / Manual Model Lock, Validierung durch das neue Modell (`confirm_handoff`, Analysemodus), unabhängige QA-Prüfung nach dem Wechsel, absturzsichere Übergabe-Protokolle.
- **Integration Hub**: MCP über das offizielle SDK v2 (Protokoll 2026-07-28 und 2025-Rückfall, Streamable HTTP, HTTP+SSE, stdio im Worker), API-Adapter (REST/GraphQL), gemeinsame Tool Registry, Berechtigungsstufen (Lesen/Schreiben/Ausführen/Löschen/Admin) mit Freigaben, Ausführungsjournal gegen doppelte Aktionen, Timeline-Ereignisse, Ressourcenzählung, Zero-Cost-Prüfung je Integration, dynamische Werkzeugauswahl durch den Supervisor und `discover_tools`.
- **Integration Store**: Katalog mit über 40 geprüften Einträgen und Quellen, Detailseiten, Installation, verschlüsselte Schlüssel, Verbindungstest im Browser oder Worker, OAuth (PKCE), Live-Suche im offiziellen MCP-Registry, eigener Server per Formular oder JSON-Import.
- **Smart-Switch-Oberfläche**: Modellauswahl-Karte, Reiter „Modelle“ (aktive Modelle, Wechselmodus, „Modell wechseln“, Wechselverlauf).
- **Schreibmaschinen-Effekt** für neue Antworten, **Befehlspalette** (⌘K), **Anweisungen an laufende Agenten**, **Weiterarbeiten** auf demselben Branch, **Vorlagen**, **Benachrichtigungen**, **Bericht-Export** (Markdown).
- Worker-Status in der App (GitHub-Lauf wartet/startet/fehlgeschlagen mit Schritt und Log-Link), automatischer Abgleich fehlender Schlüssel, Workflow übergibt alle Secrets gebündelt.

### Korrigiert
- **Worker scheiterten in Produktion** an `documents:beginTransaction` (PERMISSION_DENIED für Nutzer-Tokens; der Emulator erlaubt es) – Transaktionen beginnen jetzt mit dem ersten Lesen.
- Letzte erlaubte Anfrage eines Kontingents wurde als „erschöpft“ gewertet.
- Seitenleiste: Gespräche auf kurzen Bildschirmen nicht antippbar; Arbeitsbereich im Sheet nicht bis unten scrollbar; Befehlspalette ließ sich ohne Fokus nicht mit Escape schließen; leere Modellantworten erschienen als leere Sprechblase.

## 2.0.0 – 01.12.2026 (Branch `claude/brave-bell-x2lf6p`)

### Neu
- **Cloud-only-Architektur**: Firestore als dauerhafte Task-Engine (Aufträge, Aufgabenbaum, gebündelte Ereignisse, versionierte Checkpoints, Ausführungsjournal, Verbrauchsbuch), kurzlebige Worker in GitHub Actions mit Lease, Heartbeat, Sitzungsgrenze und Self-Chaining.
- **Agenten-Engine**: Orchestrator mit Planung (Abhängigkeiten, Prioritäten, Validierung), eigenständige Subagents mit Datei-Locks, Freigaben, Modi mit echter Wirkung (Think Harder, Deep Research, Coding, Debugging, Planning, Document Analysis, Web Research, Architecture Review, Autonomous), Kontextverdichtung, Recovery ohne Original-Konversation, idempotente externe Aktionen.
- **Werkzeuge**: File/Archive/Download Manager, Python/Node/Befehle, Git/GitHub, Websuche/Webseiten, Playwright-Browser und Web-Vorschau, Blender (headless Cycles), Unreal (Analyse, C++, INI, Build mit Engine), FFmpeg, Ergebnisgalerie.
- **Resource Manager** als Pflicht-Gate mit Zero-Cost-Politik, Schwellen, Reservierungen, Prognosen, Live-Headern und Datenqualitäten; Ressourcen-Dashboard und Limit-Panel im Chat.
- **Model Hub** (OpenRouter, Hugging Face GGUF, Provider-Listen) und **Ollama-Laufzeit im Cloud-Runner**.
- **Komplett neue PWA** (Preact, iOS first): Chat mit Streaming, Live Activity Timeline mit aufklappbaren Gruppen, Arbeitsbereich (Aktivität, Aufgaben, Agenten, Dateien mit Diff, Ergebnisse, Checkpoints, Ressourcen), Setup-Assistent ohne Terminal, Automatisierungen mit Zeitplan-Wächter, Dark/Light/System, Reduced Motion, Safe Areas, PNG-Homescreen-Icons.
- **Optionaler lokaler Worker** (derselbe Runner, Start per Doppelklick).
- Einmalige Übernahme von Chats der Vorgängerversion.
- Tests: Unit, Integration (inkl. SIGKILL-Recovery), Firestore-Emulator, Browser-E2E (iPhone), Online-CI.

### Korrigiert (durch Tests gefunden)
- Transaktionale Firestore-Lesezugriffe blockierten → `batchGet`.
- Schwebender Arbeitsbereich-Knopf verdeckte Auftragssteuerung; Recovery-Knopf aktualisierte sich nicht bei abgelaufener Lease.
- Optionaler Setup-Schritt zeigte ein zweites Tresorformular; leerer Chat scrollte die Überschrift weg; verschachtelte Sheets wurden abgeschnitten; lange Titel überlagerten Icons.
- Bestätigte kostenlose Eigen-Endpunkte wurden als Ersatzmodell abgelehnt.
- **GitHub Models** (am 30.07.2026 von GitHub eingestellt) als eingestellt markiert und blockiert.

### Entfernt
- Alte Vanilla-UI (`src/main.ts` u. a.), lokaler Windows-Dienst `worker/server.mjs` und Startskripte (ersetzt durch den Runner im lokalen Modus), veraltete Dokumente (START_HERE, IMPLEMENTATION_STATUS, REQUIREMENTS, API_KEYS, TROUBLESHOOTING → SETUP.md).

## 0.1.0 – vor dem Umbau
Freiraum: lokale PWA mit IndexedDB, Firebase-Sync, Windows-PC-Dienst für Provider und Ollama.
