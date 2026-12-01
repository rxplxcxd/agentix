# Agentix

**Die kostenlose Agentic- und Vibe-Coding-Plattform.** Beschreib deine Idee – Agenten planen, programmieren, testen und recherchieren in der Cloud. Mit bewährten kostenlosen Modellen, ohne Abo, ohne laufenden PC, für immer kostenlos (alle Dienste laufen in kostenlosen Kontingenten: GitHub Actions, Firebase Spark, Free-Tier-Modelle).

Als Web-App (PWA, iPhone-first): Chat mit Live-Diktat, Cloud-Agenten mit echten Werkzeugen, Checkpoints und Fortsetzung nach Unterbrechungen.

**App:** <https://rxplxcxd.github.io/agentix/> · **Einrichtung:** [SETUP.md](SETUP.md) · **Stand:** [PROJECT_STATUS.md](PROJECT_STATUS.md)

## Was Agentix kann

- **Chat** mit echtem Streaming über kostenlose Modelle (OpenRouter `:free`, Gemini Free-Tier, Groq, Mistral …) direkt aus dem Browser.
- **Agentenaufträge in der Cloud**: Ein Worker in GitHub Actions plant (Aufgabenbaum mit Abhängigkeiten und Validierung), nutzt Werkzeuge, startet eigenständige **Subagents**, sichert **versionierte Checkpoints** (Firestore + Git) und setzt nach Sitzungsende oder Absturz auf einem neuen Worker fort.
- **Live Activity Timeline**: jede Aktion aus echten Ereignissen, aufklappbare Gruppen („2 Dateien gelesen, 1 Befehl ausgeführt“), Datei-Aktivität mit **Diff**, Ergebnisgalerie (Screenshots, Renderings, Dokumente), Checkpoints, Ressourcen.
- **Werkzeuge**: Dateien, Archive (ZIP/TAR/GZ, Zip-Slip-Schutz), Downloads mit SHA-256, Python/Node/Befehle (ohne Shell, isolierter Benutzer), Git/GitHub (Commits, Push auf `agentix/*`, Pull Requests mit Freigabe), Websuche/Webseiten, Browser-Automation und Web-Vorschau (Playwright, Desktop + iPhone), Blender (headless, Cycles CPU), Unreal (Projektanalyse, C++-Klassen, Konfiguration; Build nur mit installierter Engine), FFmpeg.
- **Model Hub**: OpenRouter-Katalog mit Preisen, Open-Weights (Hugging Face GGUF) mit echten Dateigrößen und Hardwareprüfung, Provider-Modelllisten; Hinzufügen, Testen, Aktivieren, Vergleichen, Entfernen. Open-Weights laufen per **Ollama im Cloud-Runner** (ohne Schlüssel, langsam, unbegrenzt).
- **Intelligent Resource Manager**: Pflicht-Gate vor jedem Modellaufruf – Zero-Cost-Politik, Kontingente, Schwellen 80/90/95/98 %, Reservierungen paralleler Agenten, Prognosen mit Unsicherheitsbereich, Live-Rate-Limit-Header. Datenqualität stets gekennzeichnet (`vom Anbieter bestätigt`, `direkt gemessen`, `geschätzt`, `UNKNOWN`, `veraltet`).
- **Zero-Cost-Modus** (Standard): `ZERO_COST_MODE=TRUE`, `COST_POLICY=FREE_ONLY`, keine kostenpflichtigen Ersatzmodelle.
- **Einrichtung komplett im Browser**: Setup-Assistent installiert Runner und Workflow per GitHub-API und setzt verschlüsselte Secrets.

## Architektur in einem Satz

GitHub Pages (UI) → Firebase Auth + Firestore (Aufträge, Ereignisse, Checkpoints, Verbrauch) ← kurzlebige Worker in GitHub Actions (Runner-Bundle im Projekt-Repository), die per Lease übernehmen, arbeiten, sichern und sich verketten. Details: [ARCHITECTURE.md](ARCHITECTURE.md), Kosten/Limits: [COST_MATRIX.md](COST_MATRIX.md), Entscheidungen: [DECISIONS.md](DECISIONS.md).

## Entwicklung

```bash
npm ci
npm run dev            # Web-App
npm run build          # Runner-Bundle + Typprüfung + PWA
npm test               # Unit + Integration (inkl. Recovery mit SIGKILL)
npm run test:emulator  # Firestore-Regeln + Runner gegen den Firebase-Emulator (Java 21)
npm run test:e2e       # Browser-E2E (iPhone-Viewport) gegen laufende Emulatoren
```

Online-Prüfungen mit echten Anbietern (Blender, Ollama, Kataloge, CORS, echter Agentenlauf) laufen in der CI: [.github/workflows/ci.yml](.github/workflows/ci.yml).

Weitere Dokumente: [PROVIDERS.md](PROVIDERS.md) · [SECURITY.md](SECURITY.md) · [LIMITATIONS.md](LIMITATIONS.md) · [DEPLOYMENT.md](DEPLOYMENT.md) · [TASKS.md](TASKS.md) · [CHANGELOG.md](CHANGELOG.md)

Playfair Display: SIL Open Font License ([public/fonts/OFL.txt](public/fonts/OFL.txt)).
