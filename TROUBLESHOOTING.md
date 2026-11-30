# Fehlerbehebung

## Weiße Seite / kein UI

`index.html` wurde wahrscheinlich per Doppelklick über `file://` geöffnet. Das funktioniert nicht, weil die Browser-Module einen Webserver benötigen. Im Projektordner `start-freiraum.bat` ausführen und `http://127.0.0.1:5173` öffnen.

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

## GitHub Pages verbindet sich nicht mit dem Local Worker

Beim Start von `start-worker.bat` die Website-Origin eintragen, zum Beispiel `https://BENUTZER.github.io`. Keine Repository-Pfadendung wie `/freiraum-agent` eintragen. Der Worker muss während der Nutzung auf dem PC laufen. Prüfe außerdem, ob der Browser den lokalen Netzwerkzugriff auf `127.0.0.1` erlaubt.

## Nach Schließen des Tabs

Lokale Daten bleiben in IndexedDB. Ein aktiver Agentenlauf wird pausiert gespeichert; öffne Aufgaben und wähle Fortsetzen. Es gibt keinen Browser-unabhängigen Hintergrundprozess.
