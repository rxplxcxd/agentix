# Deployment auf GitHub Pages

## Aktuelle Veröffentlichung

Das Repository [rxplxcxd/agentix](https://github.com/rxplxcxd/agentix) ist bereits mit GitHub Pages verbunden. Die Pages-Quelle ist **GitHub Actions**. Der Workflow `.github/workflows/pages.yml` baut das Frontend mit dem Repository-Unterpfad und veröffentlicht es nach jedem Push auf `main`.

Die PWA ist unter [https://rxplxcxd.github.io/agentix/](https://rxplxcxd.github.io/agentix/) erreichbar. Der GitHub-Actions-Workflow zeigt unter **Actions → Deploy PWA to GitHub Pages**, ob ein neuer Build und Deploy abgeschlossen ist.

## Änderungen veröffentlichen

Aus dem Projektverzeichnis `C:\Users\Admin\Documents\ChatGPT\ai agent`:

```powershell
git add .
git commit -m "Describe the change"
git push origin main
```

Der Push startet GitHub Actions automatisch. Warte auf einen grünen Deploy-Lauf, bevor du das Ergebnis prüfst. Wenn die PWA noch die alte Version zeigt, lade sie hart neu oder entferne die alte Site-Daten/Service-Worker-Cache des Browsers.

## Lokale KI über GitHub Pages

GitHub Pages hostet nur die statische Benutzeroberfläche. Es gibt keinen gehosteten Worker. Für Modellaufrufe muss der eigene Windows-PC eingeschaltet sein. Lade das ZIP, entpacke den gesamten Ordner, installiere einmal Node.js 22+ und doppelklicke auf `start-freiraum.bat` (oder `start-worker.bat`). Diese starten denselben lokalen Dienst und öffnen die PWA. In **KI einrichten** klickst du auf **Diesen PC verbinden**. Die Website-Origin ist im Launcher bereits vorkonfiguriert; ein Pairing-Code oder Terminal ist nicht nötig.

Wenn der Browser den Dienst als offline anzeigt, erlaube in den Website-Einstellungen den Zugriff auf lokale Geräte / lokales Netzwerk für `rxplxcxd.github.io` und klicke **Verbindung erneut prüfen**. Der Worker lauscht nur auf `127.0.0.1:4318` und ist nicht öffentlich erreichbar.

Ein anderes Gerät kann nicht über Pages den Worker dieses PCs erreichen. Auf diesem Gerät muss ein eigener Worker laufen. Firebase synchronisiert Workspace-Daten, aber keine Modellgewichte, lokalen Dateien oder Worker-Prozesse.

## Firebase-Login und Synchronisierung

Die von dir bereitgestellte Firebase-Webkonfiguration ist im Actions-Workflow als Client-Konfiguration hinterlegt und wird beim Frontend-Build eingebettet. Sie ist keine Admin-Berechtigung. Niemals Service-Account-Keys oder KI-Provider-Schlüssel in den Workflow schreiben.

In Firebase sind zusätzlich manuell nötig:

1. Google als Auth-Provider aktivieren.
2. `rxplxcxd.github.io` als autorisierte Auth-Domain eintragen.
3. Cloud Firestore aktivieren.
4. Den Inhalt von `firestore.rules` über die Firebase-Konsole veröffentlichen.

Realtime Database wird von dieser Version nicht verwendet. Ausführliche Einrichtung: [SETUP.md](SETUP.md). Die Regeln sind ein Prototyp und sollten vor breiter Nutzung geprüft werden.

## Kosten- und Hostinggrenzen

Pages und Firebase Free haben Nutzungslimits und können ihre Bedingungen ändern. GitHub Pages Free erfordert bei GitHub Free ein öffentliches Repository. Die PWA kann keine unbegrenzte oder dauerhafte kostenlose Cloud-Inferenz garantieren. Siehe [LIMITATIONS.md](LIMITATIONS.md).
