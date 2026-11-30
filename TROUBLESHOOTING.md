# Fehlerbehebung

## Weiße Seite / kein UI

Öffne die veröffentlichte PWA unter <https://rxplxcxd.github.io/agentix/>. `index.html` per Doppelklick zu öffnen lädt keine App.

## `start-freiraum.bat` scheint nichts zu tun

1. ZIP-Datei erst vollständig entpacken; die `.bat` nicht im ZIP-Fenster starten.
2. Node.js 22 oder neuer installieren und danach den entpackten Ordner erneut öffnen.
3. `start-freiraum.bat` doppelklicken. Bei einem Fehler bleibt jetzt das Fenster mit der Fehlermeldung sichtbar. Die Datei `worker-error.log` unter `%LOCALAPPDATA%\FreiraumAgent` enthält zusätzliche Startdetails.
4. Wenn das Fenster meldet, dass Port 4318 bereits belegt ist, starte den PC-Dienst in der PWA unter **KI einrichten → PC-Dienst stoppen** und doppelklicke danach erneut auf die Startdatei.

`start-worker.bat` führt denselben Startablauf aus; es ist kein zweiter Dienst und benötigt kein zweites Fenster.

## `npm ci` scheitert

Node.js 22 installieren und im Projektordner `npm ci` ausführen. Für GitHub Actions muss `package-lock.json` im Repository liegen.

## Provider antwortet nicht

Prüfe unter **Provider**, ob der Worker online und gekoppelt ist, Provider und Modell-ID stimmen und die FREE_ONLY-Freigabe gesetzt wurde. Fehler 429 bedeutet Rate-Limit/Quota; warte auf den Anbieter-Reset oder pausiere. Die App ruft keinen anderen oder kostenpflichtigen Provider-Fallback auf.

## Google Login meldet Domain nicht erlaubt

Firebase Console → Authentication → Settings → Authorized domains: `localhost` oder `BENUTZER.github.io` hinzufügen. Prüfe, ob Google als Provider eingeschaltet ist.

## Firestore `permission-denied`

Prüfe, ob `firestore.rules` veröffentlicht wurde, der Nutzer angemeldet ist und der Datenbankpfad ausschließlich zur eigenen UID gehört. Keine offenen Regeln als Workaround aktivieren.

## Cloud-Sync funktioniert nicht

Prüfe im Workflow, ob alle `VITE_FIREBASE_*` Variablen gesetzt wurden, danach Pages erneut bauen. Änderungen an Actions Variables erfordern einen neuen Build. Die App bleibt mit IndexedDB lokal nutzbar, wenn Firestore nicht erreichbar ist.

## GitHub Pages verbindet sich nicht mit dem PC-Dienst

1. Prüfe, ob der PC-Dienst gestartet wurde und der PC eingeschaltet ist.
2. Erlaube in den Website-Einstellungen des Browsers den Zugriff auf **lokale Geräte / lokales Netzwerk** für `rxplxcxd.github.io`. Falls beim ersten Aufruf eine Browserabfrage erschien, muss sie erlaubt werden.
3. Kehre zur PWA **KI einrichten** zurück und drücke **Verbindung erneut prüfen**. Wenn der Worker erreichbar ist, drücke danach **Diesen PC verbinden**.
4. In verwalteten Browsern können lokale Netzwerkzugriffe per Richtlinie blockiert sein. Dann teste die aktuelle Chrome-/Edge-Version oder einen nicht verwalteten Browser.

Der Worker lauscht ausschließlich auf `127.0.0.1:4318`; er wird nicht im Internet freigegeben. GitHub Pages darf auf den Worker dieses PCs nur von derselben Browser-Sitzung zugreifen.

## Nach Schließen des Tabs

Lokale Workspace-Daten bleiben in IndexedDB. Die aktuelle Version hat keinen dauerhaft weiterlaufenden Task-Queue-Prozess außerhalb des Browsers.
