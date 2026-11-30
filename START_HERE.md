# Freiraum starten und einrichten (Windows)

## Wichtig: `index.html` nicht direkt öffnen

Der Screenshot mit einer leeren weißen Seite entsteht, wenn `index.html` über `file://` geöffnet wird. Die App benötigt einen Webserver, der TypeScript-Module bereitstellt.

1. Installiere Node.js 22 oder neuer: <https://nodejs.org/>.
2. Öffne im Explorer den Projektordner `ai agent`.
3. Doppelklicke auf `start-freiraum.bat`. Beim ersten Start installiert das Skript mit `npm ci` die Abhängigkeiten.
4. Verwende die Browseradresse `http://127.0.0.1:5173`.
5. Für Modellzugriff starte in einem zweiten Fenster `start-worker.bat`.
6. Öffne in der App **Provider**, gib beim Worker-Start die Adresse der Website ein (lokal mit Enter bestätigen) und kopiere danach den angezeigten Pairing-Code in **Worker koppeln**.
7. Füge den eigenen Provider-Schlüssel im Formular auf derselben Seite ein. Wähle Modell-ID und bestätige „kostenlos“ nur dann, wenn du das aktuelle Tarifmodell direkt beim Anbieter geprüft hast.

API-Schlüssel, Worker-Passwort und Pairing-Code niemals an ChatGPT senden und niemals in GitHub einchecken. API-Schlüssel werden über die lokale Worker-Verbindung übertragen, im Worker mit AES-256-GCM verschlüsselt und nur im Arbeitsspeicher des Worker-Prozesses entschlüsselt.

## GitHub Pages mit dem lokalen Worker

GitHub Pages stellt nur das Frontend bereit. Der lokale Worker muss auf deinem PC laufen, wenn du über die veröffentlichte Seite ein Modell verwenden möchtest.

1. Veröffentliche die PWA unter `https://BENUTZER.github.io/REPOSITORY/`.
2. Beim Start von `start-worker.bat` gib als PWA-Origin **nur** `https://BENUTZER.github.io` ein. Der Repository-Pfad gehört nicht zur Origin.
3. Kopple die App über **Provider → Worker koppeln**. Der Pairing-Code bleibt für die aktuelle Browser-Sitzung im Sitzungsspeicher.
4. Die Website kann den Worker nur erreichen, solange dein PC eingeschaltet ist, der Worker läuft und der Browser die Verbindung zu localhost freigibt.

Das erlaubt einem Browser-Tab auf der angegebenen Website den Zugriff auf den lokalen Worker dieses PCs. Gib die Origin nur für deine eigene veröffentlichte PWA frei. Eine andere GitHub-Pages-Website erhält keinen Zugriff.

## Wo welche Daten hingehören

- **Provider-API-Schlüssel:** im Provider-Formular der PWA; verschlüsselt lokal im Worker gespeichert.
- **Worker-Speicherpasswort:** nur im Worker-Terminal. Es wird nicht an die PWA übermittelt.
- **Pairing-Code:** Worker-Terminal → PWA unter Provider; nicht weitergeben.
- **GitHub-Anmeldung für Repository-Veröffentlichung:** lokal über `gh auth login` oder GitHub-Webseite. Kein Token in die PWA oder in diesen Chat einfügen.
- **Firebase-Webkonfiguration:** Die bereitgestellten Werte sind bereits im GitHub-Actions-Workflow und lokal in `.env.local` gesetzt. Sie werden öffentlich in der Client-App verwendet, enthalten aber keine Admin-Berechtigung. Service-Account-Schlüssel gehören niemals in diese Website.

## Modelllimits auf diesem PC

Der Local Worker meldet CPU und RAM. GPU/VRAM werden aktuell nicht erkannt. Vor einem Modell-Download musst du die Ollama-Modellgröße und den freien Speicher prüfen. Ein lokal installiertes Modell benötigt genügend RAM/VRAM und freien Plattenspeicher. Ein kostenloses Cloud-Kontingent ist vom Anbieter, Modell, Konto und Zeitpunkt abhängig und wird nicht garantiert.
