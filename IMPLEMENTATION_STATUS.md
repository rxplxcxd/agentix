# Implementierungs- und Prüfstatus

Stand: 30. November 2026

## Tatsächlich implementiert

- Responsive PWA-Oberfläche mit Chats, Projekten, Aufgaben, Dateien, Model Hub, Provider-Einrichtung, Ressourcen und Einstellungen.
- Lokale Speicherung in IndexedDB, Workspace-Export/Import sowie Aufgabenjournal, Checkpoints und manuelle Wiederaufnahme nach einer Unterbrechung.
- Begrenzte Agenten-Werkzeugschleife für App-eigene Projekte, Notizen und Aufgaben. Schreibende Aktionen fragen nach Freigabe.
- Google-Login und UID-getrennte Firestore-Synchronisierung sind im Client integriert. Firebase-Webkonfiguration ist im Pages-Workflow vorhanden. Firestore-Regeln liegen in `firestore.rules`.
- Local Worker für Windows/Node.js mit Pairing, Origin-Allowlist, verschlüsselter Provider-Key-Ablage, Modell- und Providerwahl sowie Gemini, OpenRouter, Groq, DeepSeek, Together AI, Cerebras und Hugging Face Inference Providers.
- Model Hub mit Live-Suche im Hugging Face Hub sowie Ollama-Verwaltung für Installieren, Auflisten, Laden/Testen, Stoppen und Löschen.
- `FREE_ONLY` blockiert Cloud-Modellaufrufe, bis der Zugang ausdrücklich als kostenlos bestätigt wurde; OpenRouter ist auf `:free`-Modelle eingeschränkt.
- Playfair Display aus dem bereitgestellten ZIP ist lokal im Projekt eingebunden. Regular, Italic, Bold, Bold Italic, Black und Black Italic sind verfügbar. Die Font-Dateien und OFL-Lizenz sind im Service-Worker-Offline-Cache enthalten. Die Willkommensüberschrift und das Signet haben dezente Motion; `prefers-reduced-motion` wird berücksichtigt.
- GitHub-Actions-Workflow baut und deployed die PWA nach GitHub Pages.

## Erfolgreich geprüft

- `npm run build -- --base=/agentix/` ist erfolgreich. Der Build enthält alle sechs Font-Schnitte; CSS-URLs zeigen auf `/agentix/fonts/...` und funktionieren daher unter dem Pages-Projektpfad.
- TypeScript-Build sowie Node-Syntaxprüfung des Workers waren erfolgreich.
- PowerShell-Syntaxprüfung der Windows-Startskripte war erfolgreich.
- Worker-Isolationstest mit separatem Test-Datenordner: Statusabfrage, Pairing, Provider-Registry, verschlüsselte Speicherung eines Dummy-Keys, Entfernen des Providers, Herkunftsblockierung und `FREE_ONLY`-Blockierung wurden geprüft. Der Dummy-Key wurde nicht in API-Antworten offengelegt und nicht im Klartext im Worker-Zustand gespeichert.
- Live-Abfrage des Hugging Face Hub lieferte Suchergebnisse.
- Der Firestore-Emulator hat `firestore.rules` ohne Syntaxfehler geladen. Das ist kein Login- oder Lese-/Schreibtest gegen dein Firebase-Projekt.
- GitHub-Pages-Build und Deployment waren vor der neuesten Schriftänderung erfolgreich. Das Deployment für die neueste Schriftversion wird nach dem Push im Actions-Lauf geprüft.

## Nicht erfolgreich oder nicht geprüft

- Auf diesem Windows-PC war Ollama nicht installiert. Der Worker meldete Ollama als nicht verfügbar. Deshalb wurden Download, lokaler Modellstart und lokale Inferenz nicht durchlaufen.
- Es wurde kein echter Provider-Key hinterlegt. Daher ist kein Cloud-Modellaufruf mit einem persönlichen Anbieter-Konto bestätigt.
- Ein echter Google-Login und Firestore-Sync in deinem Firebase-Projekt sind nicht bestätigt; dafür müssen Google Auth, Domain, Firestore und Regeln in Firebase freigeschaltet sein.
- Screenshots und Browser-Laufzeitprüfung der neu gestalteten UI sind hier nicht erfolgt. Der Produktionsbuild bestätigt Kompilierung und Assets, aber nicht jeden visuellen Browserzustand.

## Noch fehlend gegenüber den Gesamtanforderungen

- Persistente autonome Ausführung bei geschlossenem Browser, Continuous Task Queue, Scheduling, Prozess-Recovery und Multiuser-Leases.
- Runner für Python, Blender, Unreal Engine und GitHub; echte Screenshots, externe Dateivorschauen und Runner-Live-Previews.
- Gruppen-/Teamkonten, Freigaben, Rollen und Konfliktbehandlung bei paralleler Bearbeitung.
- Universelle Modell-Runtime. Derzeit sind Ollama und die benannten API-Adapter vorhanden; llama.cpp, beliebige GGUF-/Safetensors-Installation und andere Anbieter brauchen weitere Implementierung.
- Automatische Modellrouting- und Vergleichslogik, vollständige Modellmetadaten, Hardware-/VRAM-Erkennung und belastbare Kompatibilitätsbewertung.
- Vollständige Implementierung aller Premium-UI-Anforderungen wie lange virtuelle Aktivitätslisten, echte Streaming-UI, Ergebnisgalerie, Vorher-Nachher-Vergleich und Push-Benachrichtigungen.

## Manuell einmalig einzurichten

1. **PWA:** [https://rxplxcxd.github.io/agentix/](https://rxplxcxd.github.io/agentix/). Nach einem neuen Deployment die Seite hart neu laden, falls eine ältere Service-Worker-Version sichtbar bleibt.
2. **Windows-PC für lokale KI:** Node.js 22 installieren und `start-worker.bat` ausführen. Beim ersten Start Worker-Passwort festlegen, die Origin `https://rxplxcxd.github.io` freigeben und den Pairing-Code in **Verbindungen einrichten** in der PWA eingeben.
3. **Provider:** Provider-Key und exakte Modell-ID direkt im Formular der PWA selbst eingeben. Kostenlose Kontingente vor Bestätigung beim Anbieter prüfen. Den Key niemals in diesen Chat oder in GitHub einfügen.
4. **Lokales Modell:** Ollama auf dem betreffenden PC installieren und starten. Im Model Hub erst danach eine konkrete Ollama-Modell-ID laden. Verfügbare Größe und Geräteressourcen vorher selbst prüfen.
5. **Google/Firebase:** In Firebase Google als Auth-Provider aktivieren, `rxplxcxd.github.io` als autorisierte Domain freigeben, Cloud Firestore anlegen und Regeln aus `firestore.rules` veröffentlichen. Realtime Database ist derzeit nicht nötig und wird nicht verwendet.
6. **Weitere Geräte:** Jedes Gerät braucht seinen eigenen erreichbaren Local Worker, wenn es lokal inferieren oder den Worker verwenden soll. Firebase kann persönliche Workspace-Daten zwischen Anmeldungen synchronisieren; es stellt keinen entfernten Zugriff auf den Windows-PC oder dessen Modellgewichte bereit.

Die Web-App-Konfiguration von Firebase ist öffentliche Client-Konfiguration. Firebase-Datenzugriff wird durch Authentication und Security Rules kontrolliert. Admin-/Service-Account-Keys und Provider-Keys gehören niemals in das Frontend oder GitHub.
