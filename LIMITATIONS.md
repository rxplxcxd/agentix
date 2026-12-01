# Grenzen (ehrlich)

## Rechenleistung und Verfügbarkeit
- **Keine garantierte Dauer-Rechenzeit.** Ein Worker-Job läuft höchstens 6 h (GitHub). Agentix beendet ihn vorher kontrolliert, sichert und startet einen Nachfolger – begrenzt durch dein Tagesbudget (Einstellungen) und die maximale Kettenlänge.
- **Keine GPU** auf GitHub-hosted Runnern. Blender rendert mit Cycles auf der CPU (CI: einfache Szene 480×270 in Sekunden; aufwendige Szenen dauern lange). Ollama läuft auf der CPU (kleine Modelle bis ca. 7 B sinnvoll).
- **Modellkontingente sind der Engpass**: z. B. OpenRouter `:free` 50 Anfragen/Tag. Danach pausiert der Auftrag bis zum Reset oder wechselt auf andere kostenlose Modelle. Kleine Open-Weights-Modelle sind unbegrenzt, aber deutlich weniger zuverlässig bei komplexen Werkzeugketten.
- **GitHub Models** wurde am 30.07.2026 eingestellt und steht nicht mehr zur Verfügung.
- **Unreal Engine**: Auf Cloud-Runnern nur Projektanalyse, C++-Gerüste und INI-Konfiguration. Builds, Cooking und Automation-Tests brauchen eine installierte Engine (`UE_ROOT`) – z. B. auf einem self-hosted Runner oder dem optionalen lokalen Worker. Editor-Automatisierung mit grafischer Oberfläche ist nicht vorgesehen.
- Zeitgesteuerte Workflows in öffentlichen Repositories deaktiviert GitHub nach 60 Tagen ohne Repository-Aktivität.

## Kosten- und Limitdaten
- Restkontingente sind nur verfügbar, wenn der Anbieter sie liefert (Rate-Limit-Header, OpenRouter `/api/v1/key`). Sonst zeigt Agentix eigene Messwerte (`direkt gemessen`) gegen dokumentierte Limits (`geschätzt`) oder `UNKNOWN`.
- Ob bei einem Anbieter eine Zahlungsmethode hinterlegt ist, kann Agentix nicht prüfen – daher die ausdrückliche Bestätigung pro Anbieter.
- Firestore-Verbrauch wird nur für Worker-Zugriffe gezählt, nicht für Browser-Zugriffe. Restminuten privater GitHub-Repositories sind mit dem verwendeten Token nicht abrufbar (`UNKNOWN`).

## Plattform
- **Nutzungsbedingungen GitHub Actions**: nur für Tätigkeiten am Softwareprojekt des Repositorys. Fachfremde Daueraufgaben gehören auf den optionalen lokalen Worker.
- **Google-Anmeldung in der iOS-Homescreen-App** ist per Pop-up nicht zuverlässig → E-Mail/Passwort verwenden.
- Ergebnisdateien > 180 KB liegen im Branch `agentix-artifacts`; zum Anzeigen muss der Tresor (GitHub-Token) entsperrt sein.
- Der Browser-Chat erreicht nur CORS-fähige Anbieter (siehe PROVIDERS.md); andere nur über Agentenaufträge.
- Mehrbenutzer-Teams (gemeinsame Projekte, Rollen) sind nicht implementiert; jedes Konto hat einen getrennten Bereich.
- Geplant, aber nicht implementiert (und daher nirgends als verfügbar angeboten): Godot-, Unity-, C#/.NET-Runner, PDF-Formular-Manager, Datenbank-Manager.
