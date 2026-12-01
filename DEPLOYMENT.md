# Deployment

## Web-App (GitHub Pages)
- Workflow `.github/workflows/pages.yml` baut bei jedem Push auf `main` (Runner-Bundle, Typprüfung, PWA) und veröffentlicht `dist/` auf <https://rxplxcxd.github.io/agentix/>.
- Die Firebase-Webkonfiguration im Workflow ist öffentliche Client-Konfiguration, kein Geheimnis.
- Das Runner-Bundle wird unter `runner/agentix-runner.mjs` mit `runner/manifest.json` (SHA-256) ausgeliefert; der Setup-Assistent prüft die Prüfsumme vor der Installation.

## Backend-Abhängigkeiten (einmalig, siehe SETUP.md)
| Komponente | Wo | Aktion |
|---|---|---|
| Firestore-Regeln | Firebase-Konsole | Inhalt von `firestore.rules` veröffentlichen (Assistent → „Regeln kopieren“) |
| Anmeldearten | Firebase-Konsole → Authentication | E-Mail/Passwort und Google aktivieren |
| Autorisierte Domain | Firebase-Konsole | `rxplxcxd.github.io` (bereits eingetragen) |
| Cloud-Worker | Projekt-Repository | per Setup-Assistent (Runner, Workflow, Secrets) |
| Actions aktivieren | Projekt-Repository → Actions | ggf. einmal bestätigen |

## CI
`.github/workflows/ci.yml` läuft auf `main` und `claude/**`: Typprüfung, Unit/Integration, Firestore-Emulator, Browser-E2E (iPhone-Viewport) und Online-Prüfungen (CORS, Kataloge, Blender, Ollama, echter Agentenlauf). Screenshots und der Online-Bericht werden als Artefakte gespeichert.

## Runner-Updates
Nach einer neuen App-Version in **Einrichtung → Cloud-Worker → Neu installieren / aktualisieren** antippen; der Workflow im Projekt-Repository bekommt dann das aktuelle Bundle.
