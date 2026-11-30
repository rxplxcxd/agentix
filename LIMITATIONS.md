# Reale Grenzen dieser Ausbaustufe

## Kostenlos bedeutet kontingentiert

GitHub, Firebase Spark und Gemini Free haben Limits und Konditionen, die geändert werden können. Sie sind kein vertragliches Versprechen auf „forever free“. Firestore kann bei Überschreiten bestimmter Gratislimits auf Spark bis zum nächsten Zyklus stoppen. Gemini Free ist für Entwicklung gedacht; Google weist darauf hin, dass Inhalte im Free-Tier zur Produktverbesserung verwendet werden können. Nutze dafür keine vertraulichen Daten.

## GitHub Pages

Pages serviert statische Dateien. Kein serverseitiger Prozess, Geheimnisschutz, Worker, Task Queue oder gehosteter lokaler Computerzugriff. Ein Repository im GitHub-Free-Tarif ist öffentlich. GitHub nennt Nutzungsgrenzen und schränkt SaaS-Hosting ein.

## Agent und Ausführung

Der Agent läuft im geöffneten Browser, verwendet einen Modellanbieter und darf nur Projekt-/Task-Daten in der App lesen/bearbeiten. Es gibt eine begrenzte Werkzeugschleife mit Nutzerfreigaben. Kein Continuous Worker über Stunden im Hintergrund, kein Zugriff auf beliebige Dateien/Apps, kein Python, Terminal, Playwright, Git, Blender, Unreal, Download- oder Archive-Manager.

## Daten und Konten

Ohne Firebase bleiben Daten nur in diesem Browserprofil und können mit Workspace-Export migriert werden. Mit Firebase gibt es persönliche Nutzer-Namespaces; keine Freigabe, Rollen oder Teamverwaltung. Konfliktauflösung bei gleichzeitiger Bearbeitung desselben Kontos ist nicht implementiert. Firestore-Backups sind kein kostenlos automatischer Backup-Dienst.

## KI und Modelle

Nur Gemini ist jetzt verbunden. Kein Anbieter-Routing, Streaming, Wechselmodell, automatisches Kontingentlesen oder Kostenmessung. Modell-/API-ID und Gratiszugang können sich ändern. Bezahlte Features wie Google Search Grounding werden nicht aktiviert. Wenn der Modellanbieter nicht antwortet, muss die Aufgabe pausieren.
