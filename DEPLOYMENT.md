# Deployment auf GitHub Pages

## Was du dafür brauchst

- GitHub-Konto und ein **öffentliches** GitHub-Repository, wenn du GitHub Free nutzt.
- Git lokal installiert.
- Optional: Firebase-Projekt, falls du Google-Login und Cloud-Sync möchtest.
- Provider-Key nur, wenn du KI-Antworten möchtest. Der Key wird nach Veröffentlichung im Browser direkt an deinen lokalen Worker gegeben, nicht in GitHub Pages gespeichert.

GitHub Pages Free stellt Websites aus öffentlichen Repositories bereit. Das Repository und der Quellcode sind dann öffentlich. Pages ist statisches Hosting, hat Limits und ist laut GitHub nicht als Hosting für SaaS-Angebote vorgesehen. Ein privates Repository für Pages benötigt einen bezahlten GitHub-Plan. Prüfe GitHub-Richtlinien vor Veröffentlichung.

## Hochladen

1. Auf GitHub ein leeres öffentliches Repository erstellen, z. B. `freiraum-agent`.
2. Im Projektordner:

```powershell
git add .
git commit -m "Build local-first agent workspace"
git branch -M main
git remote add origin https://github.com/DEINNAME/REPOSITORY.git
git push -u origin main
```

3. Auf GitHub **Settings → Pages → Build and deployment → Source** auf **GitHub Actions** setzen.
4. Der Workflow `.github/workflows/pages.yml` baut und veröffentlicht die App. Danach erscheint die URL unter **Settings → Pages**; für ein Projekt-Repository lautet sie normalerweise `https://DEINNAME.github.io/REPOSITORY/`.

## Google Login / Cloud-Sync

Die bereitgestellte Firebase-Webkonfiguration ist bereits als Build-Konfiguration im Pages-Workflow eingetragen. Diese Werte werden sichtbar in das öffentliche Frontend eingebaut und sind keine Admin-Geheimnisse. Falls du die Firebase-App später wechselst, ändere die fünf `VITE_FIREBASE_*`-Werte im Workflow. Niemals Service-Account- oder Provider-Schlüssel dort eintragen.

In Firebase zusätzlich Google Login aktivieren, die Pages-Domain freischalten und die Regeln aus `firestore.rules` veröffentlichen. Anleitung: [SETUP.md](SETUP.md).

## Prüfen nach Veröffentlichung

- Pages-URL lädt auch unter dem Repository-Pfad.
- **Einstellungen** zeigt Firebase als konfiguriert (falls Werte vorhanden).
- Google Login funktioniert; danach neue Test-Unterhaltung erstellen und Seite neu laden.
- PWA kann installiert werden und Shell offline öffnen.
- In den Browser-Entwicklertools erscheint kein Firebase-Permission-Fehler. Die App behauptet keine Synchronisierung, wenn Firestore nicht erreichbar ist.

GitHub Pages stellt das Frontend bereit. Für Modellaufrufe muss der Local Worker auf deinem Windows-PC laufen; Worker-Origin, Providerzugang und Pairing stehen in [START_HERE.md](START_HERE.md). Die Provider-Schlüssel liegen nicht im Repository.
