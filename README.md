# Freiraum · Agent Workspace

Eine lokale-first Progressive Web App als Fundament für einen persönlichen KI-Arbeitsplatz. Die Oberfläche kann kostenlos über GitHub Pages veröffentlicht werden. Browser-Daten bleiben ohne Firebase lokal auf diesem Gerät. Optional sichern Firebase Authentication und Cloud Firestore die Daten benutzergetrennt über die jeweilige Google-Anmeldung.

## Was heute funktioniert

- Chats und Projekte im Browser anlegen und lokal dauerhaft speichern.
- Aufgaben mit Status, Aktivitätsjournal und Checkpoints verwalten.
- Provider-Schlüssel über den lokalen Worker verschlüsselt speichern; aktuell sind Gemini, OpenRouter, Groq, DeepSeek, Together AI, Cerebras und Hugging Face Inference Providers integriert.
- Hugging Face Hub durchsuchen und lokale Ollama-Modelle verwalten, sofern Ollama installiert ist.
- Agentenwerkzeuge für Projekt- und Aufgabenverwaltung nutzen. Schreibende Aktionen brauchen eine Freigabe.
- Workspace als JSON exportieren oder importieren.
- Optional mit Google anmelden und den Workspace in Firestore synchronisieren.
- Die PWA installieren und die Oberfläche offline öffnen.
- Playfair Display als lokal eingebundene Schrift mit Regular-, Italic-, Bold- und Black-Schnitten nutzen; die Schriftdateien werden mit der PWA ausgeliefert.

Die Schrift ist unter der SIL Open Font License lizenziert; die Lizenz liegt bei den Dateien in `public/fonts/OFL.txt`.

## Grenzen der ersten Ausbaustufe

GitHub Pages stellt nur die statische Oberfläche bereit. Es gibt keinen Always-on-Worker und keinen Zugriff auf lokale Terminal-, Python-, Blender- oder Unreal-Installationen. Agentenläufe laufen im geöffneten Browser. Ein unterbrochener Lauf wird als pausiert gespeichert und muss nach dem erneuten Öffnen manuell fortgesetzt werden. Der Local Worker muss auf dem PC separat laufen und für die Origin der Pages-Site freigegeben werden.

Die App kennt keine Echtzeitkontingente oder genaue Cloud-Kosten. Sie aktiviert keine andere oder bezahlte Ausweichroute. Das kostenlose Kontingent ist weder unbegrenzt noch dauerhaft garantiert. Siehe [LIMITATIONS.md](LIMITATIONS.md).

## Lokal starten

Unter Windows zuerst [START_HERE.md](START_HERE.md) lesen und `start-freiraum.bat` ausführen. `index.html` nicht direkt öffnen. Modellschlüssel werden über **Provider** direkt in den lokalen Worker eingegeben, niemals an ChatGPT oder in das Repository gesendet. Die ausführliche Anleitung steht in [START_HERE.md](START_HERE.md).

## Deployment

Die vollständige Anleitung steht in [DEPLOYMENT.md](DEPLOYMENT.md). Für die kostenfreie GitHub-Pages-Variante braucht es ein öffentliches GitHub-Repository, GitHub Actions und optional ein Firebase-Projekt im Spark-Tarif. GitHub Pages Free ist für öffentliche Repositories verfügbar; GitHub führt Nutzungsgrenzen auf und weist darauf hin, dass Pages kein Hosting für SaaS-Angebote ist.

## Architektur und Einrichtung

- [IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md) (Implementiert, tatsächlich geprüft, offen und manuell einzurichten)
- [REQUIREMENTS.md](REQUIREMENTS.md) (Zugänge, Kostenentscheidung und benötigte lokale/cloudseitige Komponenten)
- [PROVIDERS.md](PROVIDERS.md) (tatsächliche Provider- und Laufzeitunterstützung)
- [ARCHITECTURE.md](ARCHITECTURE.md)
- [SETUP.md](SETUP.md)
- [API_KEYS.md](API_KEYS.md)
- [SECURITY.md](SECURITY.md)
- [TROUBLESHOOTING.md](TROUBLESHOOTING.md)
- [LIMITATIONS.md](LIMITATIONS.md)
