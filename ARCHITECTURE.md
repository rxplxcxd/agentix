# Architektur

## Laufzeit

```text
GitHub Pages (statische Vite/PWA-Oberfläche)
  ├─ Browser IndexedDB: Chats, Projekte, Aufgaben, Journal und Checkpoints
  ├─ Local Worker auf dem jeweiligen PC (127.0.0.1:4318)
  │    ├─ Provider-Adapter: Gemini, OpenRouter, Groq, DeepSeek, Together AI,
  │    │  Cerebras und Hugging Face Inference Providers
  │    ├─ Ollama: lokaler Modellkatalog, Download, Test, Start/Stop und Löschen
  │    └─ Hugging Face Hub API: Live-Suche im Modellkatalog
  └─ Firebase Authentication + Cloud Firestore (optional)
       └─ /users/{Firebase UID}/{projects|chats|tasks|settings}/{document ID}
```

GitHub Pages liefert nur das Frontend. Der Worker ist ein separater Node.js-Prozess auf dem Gerät, das lokale Modelle oder Provider-Zugangsdaten verwendet. Er läuft nicht in GitHub und nicht dauerhaft in der Cloud.

## Komponenten

- `src/main.ts`: Navigation, Ansichten, Einrichtungsfluss und Interaktionen.
- `src/store.ts`: IndexedDB-Datenmodell, Migrationen, Export/Import und optionale Synchronisierung.
- `src/firebase.ts`: Google-Authentifizierung und Firestore-Synchronisierung.
- `src/agent.ts`: begrenzte Agentenwerkzeugschleife, Freigaben, Aufgabenjournal und Checkpoints.
- `src/workerClient.ts`: gekoppelte Browser-Client-Verbindung zum Local Worker.
- `src/style.css`: responsives Designsystem und Playfair-Display-Typografie.
- `worker/server.mjs`: lokaler Provider- und Ollama-Adapter, Katalogsuche, Hardware-Basiswerte und verschlüsselte Geheimnisse.
- `firestore.rules`: UID-isolierte Regeln für die unterstützten persönlichen Daten.
- `.github/workflows/pages.yml`: Build und Deployment nach GitHub Pages bei Push auf `main`.

## Lokale und Cloud-Daten

Der lokale Workspace enthält Projekte, Chats, Aufgaben, Journale und Checkpoints in IndexedDB. Bei Anmeldung kann dieser Workspace unter dem Firebase-UID-Pfad mit Firestore synchronisiert werden. Provider-Schlüssel, Ollama-Modellgewichte und lokale Projektdateien werden nicht in Firestore gespeichert. Echtzeitdatenbank wird derzeit nicht verwendet.

Der Worker hält Provider-Schlüssel in seiner lokalen Datei `providers.enc.json` AES-256-GCM-verschlüsselt. Der Verschlüsselungsschlüssel wird aus dem Worker-Speicherpasswort mit scrypt abgeleitet und nur im Worker-Prozess verwendet. Das Passwort ist nicht wiederherstellbar; sichere es selbst. Der Pairing-Code wird lokal außerhalb des Repositories abgelegt.

## Provider- und Modellarchitektur

Provider und Modell-ID sind getrennte Einstellungen. Für OpenAI-kompatible APIs gibt es Adapter für OpenRouter, Groq, DeepSeek, Together AI, Cerebras und Hugging Face Inference Providers; Gemini besitzt einen eigenen Adapter. Der Worker kann Provider-Modelle abfragen, soweit die jeweilige API das unterstützt. Verfügbarkeit, Kosten und Kontingente hängen weiterhin vom Anbieter und Konto ab.

Der Model Hub kombiniert die Live-Suche der Hugging Face Hub API mit lokal installierten Ollama-Modellen. Hugging-Face-Suchergebnisse sind keine automatische Installationsfreigabe. Ollama-Installation erfolgt über eine konkrete Ollama-Modell-ID. GGUF- oder Safetensors-Dateien werden nicht beliebig von Hugging Face heruntergeladen.

Die Kostenrichtlinie ist `FREE_ONLY`: Cloud-Aufrufe bleiben blockiert, bis der Nutzer für den jeweiligen Provider den kostenlosen Zugriff ausdrücklich bestätigt. OpenRouter wird zusätzlich auf Modell-IDs mit `:free` begrenzt. Diese Prüfung ist keine Preisgarantie und kann aktuelle Kontingente nicht abrufen. Ollama-Modelle laufen lokal ohne API-Gebühr.

## Agentenlauf und Wiederaufnahme

Ein Agentenlauf nutzt höchstens sechs Modell-/Werkzeugrunden. Schreibende Werkzeuge benötigen eine Freigabe. Nach Werkzeugaktionen speichert die App Verlauf, Journal und Checkpoint. Wird ein aktiver Lauf beim Schließen des Tabs unterbrochen, wird er nach dem nächsten Start als pausiert markiert und kann manuell fortgesetzt werden. Die App führt keine Aufgaben autonom bei geschlossenem Browser fort.

Die derzeitigen Agentenwerkzeuge bearbeiten ausschließlich App-Projekte, Notizen und Aufgaben. Sie steuern keine beliebigen lokalen Dateien, Shell-Befehle, Python-Prozesse, Browser, GitHub-Repositories, Blender- oder Unreal-Projekte.

## Nutzertrennung

Firebase Auth und Firestore ermöglichen persönliche Workspaces unter getrennten Firebase-UIDs. Die Firestore-Regeln verweigern Zugriffe auf andere UIDs und lehnen unbekannte Pfade ab. Das ist eine Grundlage für getrennte Konten, aber noch kein gemeinsamer Workspace: Rollen, Einladungen, Teamprojekte und Mehrbenutzerkonfliktauflösung fehlen.

## Local Worker Sicherheitsgrenzen

Der Worker bindet an `127.0.0.1`, erlaubt Browser-Anfragen nur von freigegebenen Origins und verlangt für geschützte Endpunkte einen geheimen Pairing-Code als Bearer-Token. Die PWA speichert diesen Code nur in der aktuellen Browser-Sitzung. Chromium Private Network Access wird beim passenden Preflight berücksichtigt. Diese Maßnahmen schützen gegen fremde Websites, ersetzen aber keine Kontrolle des eigenen Geräts oder ein echtes Multiuser-Backend.
