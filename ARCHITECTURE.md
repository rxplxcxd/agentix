# Architektur

## Laufzeit

```text
GitHub Pages (statische Vite/PWA-Oberfläche)
  ├─ Browser IndexedDB: lokaler Workspace, Aufgabenjournal, Checkpoints
  ├─ Gemini Developer API: direkter Modellaufruf mit persönlichem Sitzungsschlüssel
  └─ Firebase Authentication + Firestore (optional)
       └─ /users/{Firebase UID}/{projects|chats|tasks|settings}/{document ID}
```

Kein Server-API-Key, Firebase Admin SDK, Cloud Function oder kostenpflichtiger Worker wird verwendet. Die Firebase-Webkonfiguration ist öffentliche Client-Konfiguration; Firestore-Regeln schränken alle Datenpfade auf die angemeldete UID ein. Der Gemini-Key wird nicht in GitHub Actions, Firestore, IndexedDB oder im Export gespeichert.

## Komponenten

- `src/main.ts`: Einstiegspunkt, Navigation, Rendering und Ereignisse.
- `src/store.ts`: IndexedDB-Datenmodell, Migrationen, Export/Import.
- `src/firebase.ts`: optionale Google-Authentifizierung und Firestore-Synchronisierung.
- `src/agent.ts`: Gemini-Aufruf, begrenzter Tool-Zyklus, Freigaben, Checkpoint-/Recovery-Verhalten.
- `src/types.ts`: typisierte Chat-, Projekt- und Task-Daten.
- `src/style.css`: responsive Oberfläche.
- `firestore.rules`: UID-isolierte Datenregeln.
- `.github/workflows/pages.yml`: reproduzierbarer Pages-Build.

## Datenmodell

Lokaler Workspace: `projects[]`, `chats[]`, `tasks[]`, `settings` und `updatedAt`. Chats enthalten Nachrichten. Tasks halten Prompt, Status, Journal, Checkpoint-Zähler und den für Fortsetzung nötigen Funktionsaufruf-Verlauf. Jeder angemeldete Firebase-Nutzer erhält einen eigenen Browser-Datenbank-Namensraum (`freiraum-{uid}`) und eigene Firestore-Unterpfade. Das verhindert, dass Benutzer beim selben Browser lokal dieselben Workspace-Daten sehen.

## Task Engine und Wiederaufnahme

Der Agent führt maximal sechs Modell-/Werkzeugrunden je Lauf aus. Vor schreibenden Werkzeugen fragt die Oberfläche nach Freigabe. Nach jedem Werkzeugschritt werden Funktionsverlauf, Resultat, Journal und Checkpoint in IndexedDB gespeichert; mit Anmeldung wird derselbe Zustand nach Firestore synchronisiert. Ein Lauf, der beim Schließen des Tabs den Zustand `running` hatte, wird beim nächsten Start `paused` markiert und kann manuell fortgesetzt werden. Wiederholte `create_project`- und `create_task`-Aufrufe nutzen deterministische IDs pro Lauf/Tool-Schritt, damit eine Wiederaufnahme nach einem Browserabbruch keine Duplikate erzeugt.

Das ist eine Sitzungstask-Engine, kein Always-on Worker. Lang laufende Ausführung über geschlossene Browser hinweg braucht einen separat betriebenen Worker-Dienst; kostenlose öffentliche Angebote garantieren keinen permanenten Prozess.

## Multiuser-Ausbau

Firebase UID ist die mandantenbildende Grenze. Daten liegen unter `/users/{uid}` und Firestore Rules verweigern Zugriff auf Pfade anderer Nutzer. Die Firestore-Client-SDK-Rules sind die Zugriffskontrolle; UI-Filter sind keine Sicherheitsgrenze. Spätere gemeinsame Projekte benötigen zusätzlich explizite Membership-Dokumente und passende Regeln. Der aktuelle Stand bietet nur persönliche Workspaces, keine Freigabe zwischen Konten.

## Provider-Routing

Aktuell gibt es genau einen implementierten Provider, Gemini Developer API. Das Modell lässt sich einstellen. Es existiert kein automatischer Provider-Fallback, Routing oder Streaming. Die Provider-Schnittstelle und UI sind so geschnitten, dass ein späterer Adapter ergänzt werden kann; das ist noch keine implementierte Integration.
