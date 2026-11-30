# Anbieter, Speicher und Laufzeit

Diese Tabelle beschreibt den tatsächlich eingebauten Stand. „Implementiert“ bedeutet nicht, dass ein externes Konto bereits mit echten Zugangsdaten getestet wurde.

| Dienst/Baustein | Was er hier tut | Voraussetzung | Prüfstatus |
|---|---|---|---|
| GitHub Pages | Liefert die statische PWA unter `https://rxplxcxd.github.io/agentix/` aus. | Öffentliches Repository im GitHub-Free-Tarif; Pages-Quelle GitHub Actions. | Deployment erfolgreich. Pages ist kein Backend und führt keinen Agenten aus. |
| GitHub Actions | Baut und veröffentlicht die PWA bei Push auf `main`. | Workflow-Berechtigung für Pages. | Automatischer Frontend-Deploy erfolgreich. Der Workflow ist derzeit kein Agenten-Runner. |
| Firebase Authentication | Google-Anmeldung für persönliche Workspaces. | Google Provider und Domain in Firebase aktivieren. | Clientcode vorhanden; echter Login in diesem Projekt noch nicht bestätigt. |
| Cloud Firestore | Synchronisiert persönliche Projekte, Chats und Aufgaben per UID. | Firestore und `firestore.rules` in Firebase aktivieren/veröffentlichen. | Regeln im Emulator geladen; echter Firebase-Lese-/Schreibtest steht aus. |
| Local Runtime (heute `Local Worker` genannt) | Hält Provider-Keys verschlüsselt auf diesem Windows-PC und spricht mit Ollama/API-Anbietern. | Node.js 22; Prozess muss lokal laufen und einmal gekoppelt werden. | Worker-API, Pairing, Verschlüsselung und Origin-Blockierung mit Testdaten geprüft. |
| Gemini Developer API | Text- und Agentenaufrufe über Gemini. | Eigener Google AI Studio API-Key und exakte Modell-ID. | Adapter implementiert; kein echter persönlicher Key für Ende-zu-Ende-Test vorhanden. |
| OpenRouter, Groq, DeepSeek, Together AI, Cerebras, Hugging Face Inference Providers | OpenAI-kompatible Chat- und Modelllisten-Adapter im Local Runtime. | Je Anbieter eigener Key, exakte Modell-ID und aktueller Tarif. | Adapter implementiert; keine echten Provider-Aufrufe mit Konten geprüft. |
| Hugging Face Hub API | Live-Suche des Model Hubs. | Internet und Local Runtime. | Suchabfrage lieferte Ergebnisse. Katalogergebnis ist keine Installationsfreigabe. |
| Ollama | Lokale Modellliste, Download aus Ollama Library, Test, Start/Stop und Löschen. | Ollama muss auf dem betreffenden PC installiert und gestartet sein. | Worker hat Ollama auf diesem PC nicht gefunden; Installation und Inferenz wurden daher nicht geprüft. |

## Was „Runtime“ bedeutet

Die Runtime ist ein Programm auf dem PC, das tatsächlich Modellaufrufe ausführt, Zugangsdaten verwahrt oder lokale Software bedient. GitHub Pages kann dieses Programm nicht starten. In der heutigen Version kann die PWA nur mit einer Runtime sprechen, die auf dem PC läuft, auf dem der Browser geöffnet ist.

## Was GitHub Actions leisten kann

Actions übernimmt derzeit Build und Deployment. Ein zusätzlicher Actions-Job könnte einzelne Codeaufgaben ausführen; er ist jedoch ein begrenzter CI-Lauf und kein ständig verfügbares Backend. Bei dem öffentlichen `agentix`-Repository wären Repository-Inhalte und Workflow-Artefakte grundsätzlich öffentlich. Private Aufgaben oder Schlüssel dürfen deshalb nicht einfach als Workflow-Eingaben/Logs in dieses Repository gelangen.

## Cloud-Ausführung als nächster Schritt

Damit Provider-Keys direkt in der PWA eingegeben und serverseitig geschützt gespeichert werden, braucht es ein Auth-geschütztes Backend. Damit Aufgaben auch ohne geöffneten Browser weiterlaufen, braucht es zusätzlich eine persistente Queue und einen Hintergrund-Runner. Das ist nicht in GitHub Pages enthalten. Eine Firebase-Cloud-Functions-Variante verlangt derzeit ein verknüpftes Google-Cloud-Billingkonto (Blaze); kostenlose Kontingente sind verfügbar, aber Mehrverbrauch kann Kosten verursachen. Siehe [REQUIREMENTS.md](REQUIREMENTS.md), bevor du ein Billingkonto aktivierst.

## Offizielle Tarif- und Laufzeitinfos

- [GitHub Pages: statisches Hosting und Limits](https://docs.github.com/en/pages/getting-started-with-github-pages/what-is-github-pages)
- [GitHub Pages Limits und zulässige Nutzung](https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits)
- [GitHub Actions: Billing und öffentliche Standard-Runner](https://docs.github.com/en/actions/concepts/billing-and-usage)
- [GitHub Actions: maximale Jobdauer](https://docs.github.com/en/actions/reference/limits)
- [Firebase-Tarife und Blaze-Anforderungen](https://firebase.google.com/docs/projects/billing/firebase-pricing-plans)
- [Firebase Cloud Functions: Abrechnung](https://firebase.google.com/docs/functions/faq-and-troubleshooting)
