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

GitHub Pages hostet nur die statische Benutzeroberfläche. Es gibt keinen gehosteten Worker. Für Modellaufrufe muss der eigene Windows-PC eingeschaltet sein und `start-worker.bat` ausführen.

Beim Start des Workers als erlaubte Website-Origin `https://rxplxcxd.github.io` eingeben. Der Repository-Pfad `/agentix/` gehört nicht zur Origin. Danach in der PWA **Verbindungen einrichten → Worker koppeln** öffnen und den Pairing-Code aus dem Worker-Terminal eingeben. Die PWA greift dann auf den Worker des Geräts zu, auf dem sie im Browser geöffnet ist.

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
