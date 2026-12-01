# Einrichtung – Schritt für Schritt (nur Browser, kein Terminal)

Diese Anleitung beschreibt **jede manuelle Handlung**, die du einmalig erledigen musst. Alles andere übernimmt der Einrichtungsassistent in Agentix (**Einstellungen → Einrichtungsassistent** bzw. `#/setup`). Dauer: ca. 15–20 Minuten.

> Grundregel für echten Null-Euro-Betrieb: **Hinterlege bei keinem Anbieter eine Zahlungsmethode.** Dann führt ein überschrittenes Limit zu einer Ablehnung (HTTP 429), nicht zu Kosten. Agentix blockiert zusätzlich jeden kostenpflichtigen Modellaufruf im Zero-Cost-Modus.

## 0. Was du brauchst

| Konto | Wofür | Kosten |
|---|---|---|
| GitHub (vorhanden) | Hosting der App (Pages), Cloud-Worker (Actions), Ergebnisdateien | kostenlos für öffentliche Repositories |
| Firebase-Projekt `my-own-ai-agent-e5c05` (vorhanden) | Anmeldung, Datenbank (Aufträge, Ereignisse, Checkpoints) | Spark-Tarif, kostenlos, ohne Karte |
| mindestens ein kostenloser KI-Anbieter | Sprachmodell | siehe Schritt 6 |

## 1. Firebase-Konsole (einmalig, ca. 5 Minuten)

Öffne <https://console.firebase.google.com/project/my-own-ai-agent-e5c05>.

1. **Authentication → Sign-in method**
   - **E-Mail/Passwort** aktivieren (empfohlen für das iPhone: in der Homescreen-App ist die Google-Anmeldung per Pop-up unter iOS nicht zuverlässig).
   - **Google** aktivieren (für Safari/Desktop).
2. **Authentication → Settings → Authorized domains**: `rxplxcxd.github.io` ist bereits eingetragen (geprüft am 30.11.2026). Nichts zu tun.
3. **Firestore Database**: Falls noch keine Datenbank existiert, „Datenbank erstellen“ → Standort wählen → Produktionsmodus.
4. **Firestore → Regeln**: Den Inhalt durch die Agentix-Regeln ersetzen und **Veröffentlichen**.
   - Am einfachsten: in Agentix **Einrichtung → Schritt 1** auf „Regeln kopieren“ tippen (der Assistent erkennt automatisch, ob die neuen Regeln aktiv sind, und zeigt den direkten Link zur Konsole).
   - Die Regeln erlauben jedem Konto ausschließlich den Zugriff auf `users/{eigene UID}/…` und lehnen Klartext-Schlüssel ab.

## 2. In Agentix anmelden

Agentix öffnen (<https://rxplxcxd.github.io/agentix/>) → **Anmelden** → E-Mail/Passwort (Konto erstellen) oder Google.
Auf dem iPhone: in Safari öffnen → Teilen → **Zum Home-Bildschirm**. Danach in der Homescreen-App mit E-Mail/Passwort anmelden.

Der Assistent prüft in Schritt 1 automatisch, ob Lesen und Schreiben funktioniert.

## 3. Schlüsseltresor anlegen

Schritt 2: eine **Passphrase (≥ 10 Zeichen)** festlegen. Damit werden GitHub-Token und API-Schlüssel **im Browser** verschlüsselt (AES-256-GCM, PBKDF2 mit 600 000 Iterationen). In Firestore liegt nur Chiffretext. Die Passphrase ist **nicht wiederherstellbar** – sicher aufbewahren (z. B. Passwortmanager). Auf jedem Gerät entsperrst du den Tresor einmal pro Sitzung über das Schloss-Symbol oben rechts.

## 4. GitHub-Token erstellen (Schritt 3)

1. Im Assistenten **„Token auf GitHub erstellen“** antippen (öffnet github.com mit vorausgefüllten Werten).
2. **Repository access → Only select repositories** → das Projekt-Repository wählen (z. B. `agentix-workspace`, siehe Schritt 5). Wenn es noch nicht existiert: zuerst auf github.com ein **öffentliches** Repository mit README anlegen.
3. Berechtigungen (Repository permissions), falls nicht schon gesetzt:
   - Contents: **Read and write**
   - Workflows: **Read and write**
   - Actions: **Read and write**
   - Secrets: **Read and write**
   - Pull requests: Read and write (optional)
   - Models: Read (optional, für Browser-Tests von GitHub Models)
4. „Generate token“ → Token kopieren → in Agentix einfügen → **Prüfen & speichern**. Agentix zeigt „Verbunden als …“.

## 5. Projekt-Repository wählen (Schritt 4)

Das Repository auswählen, in dem der Worker arbeiten soll → **Verwenden**.

- **Öffentlich empfohlen**: Standard-Runner von GitHub Actions sind für öffentliche Repositories kostenlos und unbegrenzt.
- **Privat** möglich: 2 000 Minuten/Monat im Free-Plan; ohne Zahlungsmethode stoppen Läufe danach.
- GitHub erlaubt Actions nur für Tätigkeiten am Softwareprojekt des jeweiligen Repositorys. Deshalb läuft der Worker **im Repository, an dem er arbeitet**. Für fachfremde Aufgaben (z. B. reine Bildbearbeitung ohne Softwarebezug) den optionalen lokalen Worker nutzen.

## 6. Cloud-Worker installieren und testen (Schritt 5)

1. **Worker installieren**: Agentix schreibt `.agentix/runner.mjs` (SHA-256 geprüft) und `.github/workflows/agentix-worker.yml` ins Repository und setzt verschlüsselte Actions-Secrets (Firebase-Zugang + vorhandene Provider-Schlüssel).
2. **Testlauf starten**: Nach 30–90 Sekunden meldet sich der Worker („Worker hat sich gemeldet“). Der Link führt zum Lauf in GitHub Actions.
3. Falls GitHub fragt („Workflows aren't being run on this repository“): im Repository auf **Actions** → „I understand my workflows, go ahead and enable them“.
4. Nach jedem neu hinzugefügten Provider-Schlüssel einmal **„Neu installieren / aktualisieren“** antippen, damit der Workflow den Schlüssel an den Worker übergibt.

## 7. Kostenlose KI-Anbieter (Schritt 6)

Für jeden Anbieter: Schlüssel beim Anbieter erzeugen (Link im Formular) → einfügen → Bestätigung „keine Zahlungsmethode“ anhaken (wo verlangt) → **Speichern** → **Testen & Modelle registrieren**.

| Anbieter | Kostenlos? | Hinweise |
|---|---|---|
| **GitHub Models** | ja (Free-Kontingent, z. B. 150 Anfragen/Tag für kleine Modelle) | **Kein zusätzlicher Schlüssel nötig** – der Worker nutzt automatisch den GITHUB_TOKEN des Workflows. Nur Bestätigung anhaken und speichern. Achtung: 8 000 Input-Tokens pro Anfrage. |
| **OpenRouter** | nur Modelle mit `:free` (50 Anfragen/Tag ohne Guthabenkauf) | Kein Haken nötig; kostenpflichtige Modelle werden immer blockiert. |
| **Google AI Studio (Gemini)** | Free-Tier, solange im Google-Cloud-Projekt **keine Abrechnung** aktiv ist | Limits nur in AI Studio sichtbar → Agentix zeigt UNKNOWN, bis Daten vorliegen. Free-Tier-Inhalte dürfen von Google zur Verbesserung genutzt werden. |
| **Groq** | Free-Plan ohne Karte | Limits pro Modell; Live-Werte kommen aus den Rate-Limit-Headern. |
| Mistral, Hugging Face, Ollama Cloud | Free-Tarife mit unveröffentlichten Limits | als UNKNOWN gekennzeichnet |
| OpenAI, DeepSeek, Kimi, Together, **Cerebras** | kostenpflichtig (Cerebras-Free-Tier laut mehreren Quellen 2026 beendet) | im Zero-Cost-Modus vollständig blockiert |

Hinweis zu Browser-Tests: Einige Anbieter erlauben keine direkten Aufrufe aus dem Browser (CORS). Dann zeigt Agentix „Direkter Browser-Test nicht möglich“ – der Cloud-Worker kann den Anbieter trotzdem nutzen.

**Open-Weights-Modelle** (kein Schlüssel): Model Hub → „Open Weights (HF)“ → Modell suchen → Quantisierung wählen (grün = passt in die 16 GB RAM des Runners) → „Für den Cloud-Runner registrieren“. Der Worker lädt die Gewichte beim ersten Einsatz direkt von Hugging Face in den Actions-Cache. CPU-Inferenz ist langsam; für Werkzeug-Aufrufe sind gehostete Modelle zuverlässiger.

## 8. Optional

- **Websuche für Deep Research** (Schritt 7): ohne Schlüssel nur Wikipedia. Optional Tavily- oder Brave-Schlüssel bzw. eigene SearXNG-URL eintragen, dann Worker neu installieren.
- **Automatisierungen → Zeitplan-Wächter**: startet regelmäßig einen kurzen Worker, der wartende Aufträge nach einem Limit-Reset und abgestürzte Läufe fortsetzt und geplante Aufträge anlegt. Ohne Wächter werden diese beim nächsten Öffnen der App fortgesetzt.
- **Einstellungen → Optionaler lokaler Worker**: für lokale Ollama-Modelle, eigene GPU oder Unreal-Builds auf deinem PC.

## 8a. Nach dem Update auf 2.1 (einmalig)
1. **Firestore-Regeln neu veröffentlichen**: Einrichtung → Datenbank → „Regeln kopieren“, dann in der Firebase-Konsole (Firestore → Regeln) einfügen und „Veröffentlichen“. Neu sind die Sammlungen `integrations` und `runs/*/handoffs`. Ohne diesen Schritt lassen sich keine Integrationen installieren und Modellwechsel werden ohne Protokoll ausgeführt.
2. Der Cloud-Worker im Projekt-Repository wurde bereits aktualisiert (Runner 1.1.0, Node 24, Secrets gebündelt). Wer ein anderes Repository nutzt: Einrichtung → Cloud-Worker → „Worker installieren“ erneut ausführen.

## 8b. Integrationen (optional)
Jede installierte Integration zeigt oben eine **Checkliste mit Fortschrittsring** (z. B. „4/6“). Grün = erledigt, gelb = fehlt, rot = Fehler. Neben dem nächsten offenen Schritt steht der passende Knopf („Bestätigen“, „Übernehmen“, „Anmelden“, „Testen“). Bei Fehlern steht die Ursache im Klartext darunter (z. B. „Schlüssel fehlt oder wurde abgelehnt“, „Server erlaubt keine Browser-Verbindung – im Worker testen“).

**Beispiel GitHub:** Installieren → der Token aus „Einrichtung → GitHub“ wird automatisch übernommen (bei älteren Installationen: „Übernehmen“ tippen) → „Testen“. Wird der Token abgelehnt: auf github.com unter Settings → Developer settings → Fine-grained tokens einen neuen Token mit Zugriff auf dein Repository und den Rechten Contents, Issues, Pull requests (Read and write) erstellen, im Feld „Zugang“ speichern, erneut testen.

Allgemein:
1. Seite **Integrationen** öffnen, Integration wählen, „Installieren“.
2. Zugang einrichten: Schlüssel eingeben (verschlüsselt im Tresor und als GitHub-Secret) oder bei OAuth-Anbietern „Anmelden“.
3. Bei unbekannten Kosten bzw. kostenlosem Kontingent „Kostenlose Nutzung bestätigt“ setzen (keine Zahlungsmethode beim Anbieter).
4. „Im Browser testen“ (Remote-Server mit CORS) oder „Im Worker testen“ (stdio-Server, Server ohne CORS).
5. Berechtigungen prüfen: Lesen ist automatisch erlaubt, Schreiben/Ausführen/Löschen brauchen standardmäßig deine Freigabe, Admin ist gesperrt.

## 9. Erster Auftrag

Chat → Symbol „Arbeitsmodus“ → **Agentenmodus** einschalten → Auftrag beschreiben → Senden. Die Auftragskarte zeigt live jede Aktion (aufklappbare Gruppen), **Arbeitsbereich** zeigt Aufgabenbaum, Subagents, Dateien mit Diff, Ergebnisse, Checkpoints und Ressourcen. Du kannst pausieren, fortsetzen, abbrechen, die Priorität ändern und Freigaben erteilen.

## Fehlerbehebung

| Meldung | Ursache und Lösung |
|---|---|
| „Datenbankfehler: Missing or insufficient permissions“ | Firestore-Regeln aus Schritt 1.4 noch nicht veröffentlicht. |
| „Diese Anmeldeart ist im Firebase-Projekt nicht aktiviert“ | Schritt 1.1. |
| „Kein Cloud-Worker eingerichtet“ / „Tresor gesperrt“ | Schritte 4–6; Tresor über das Schloss-Symbol entsperren. |
| „GitHub 403 … Resource not accessible by personal access token“ | Token-Berechtigung fehlt (Schritt 4.3) oder Repository nicht ausgewählt. |
| Auftrag „Wartet“ mit „keine geeignete kostenlose Ressource“ | Alle kostenlosen Kontingente erschöpft. Der Auftrag ist gesichert und setzt nach dem Reset fort (Zeitplan-Wächter oder App öffnen). |
| „Der Worker meldet sich nicht mehr“ | Worker beendet (Sitzungsende, Absturz). „Neuen Worker starten“ setzt am letzten Checkpoint fort. |
| Worker-Lauf in GitHub schlägt sofort fehl | Actions im Repository aktivieren (Schritt 6.3); Secrets mit „Neu installieren“ erneuern. |

## 9. Worker-Umgebungen (optional, für längere Läufe)
Standard sind GitHub-Actions-Worker. Zusätzlich kann ein eigener Worker im **Dauerbetrieb** laufen und Aufträge selbst abholen:
1. In Agentix: Einstellungen → Worker-Umgebungen → „Konfiguration herunterladen“ (enthält Anmelde-Token, GitHub-Token und Provider-Schlüssel – wie ein Passwort behandeln).
2. Eine Umgebung wählen:
   - **PC/Mac**: Repository als ZIP laden, Datei daneben legen; Windows `start-local-worker.bat`, macOS/Linux `./start-worker.sh`.
   - **Docker/Server**: `docker build -t agentix-worker -f worker/Dockerfile .` und `docker run -d --restart unless-stopped --env-file agentix-local.env agentix-worker`.
   - **Hugging Face Space** (Docker, privat): Dockerfile und Runner hochladen, Zeilen der Datei als Secrets eintragen, zusätzlich `PORT=7860`.
3. Unter „Wer übernimmt neue Aufträge?“ „Nur eigener Worker“ oder „beide“ wählen.
Der Dauerbetrieb prüft alle 90 s (`AGENTIX_POLL_MS`) mit drei schlanken Abfragen auf Arbeit.

## 10. Native Apps und Veröffentlichung
Siehe [DISTRIBUTION.md](DISTRIBUTION.md).
