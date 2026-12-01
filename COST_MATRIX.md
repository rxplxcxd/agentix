# Kosten- und Limitmatrix (Zero-Cost-Betrieb)

Recherchestand: 30.11.2026, ergänzt um Messungen aus der CI am 01.12.2026 (echte Aufrufe aus GitHub Actions). Kostenlose Angebote ändern sich häufig. Werte ohne offizielle Bestätigung sind als solche markiert; die App zeigt dafür `UNKNOWN` oder kennzeichnet sie als Schätzung. **Grundregel für echten Null-Euro-Betrieb: Bei keinem Anbieter eine Zahlungsmethode hinterlegen.** Dann führt ein überschrittenes Limit zu einer Ablehnung (HTTP 429) statt zu Kosten.

## Verwendete Komponenten

| Komponente | Dienst | Kostenlos? | Offizielle Limits (Quelle) | Einschränkungen / Bedingungen |
|---|---|---|---|---|
| Hosting UI | GitHub Pages | ja (öffentliches Repo) | 1 GB Site, 100 GB/Monat Soft-Bandbreite | Kein SaaS-Hosting laut GitHub; statisch |
| Auth | Firebase Authentication (Spark) | ja, ohne Karte | – | Google-Login braucht autorisierte Domain (`rxplxcxd.github.io` ist eingetragen) |
| Datenbank / Queue / Events | Cloud Firestore (Spark) | ja, ohne Karte | 1 GiB, 50 000 Reads/Tag, 20 000 Writes/Tag, 20 000 Deletes/Tag, 10 GiB/Monat Egress; Reset Mitternacht Pacific ([Firestore quotas](https://firebase.google.com/docs/firestore/quotas)) | Dokument max. 1 MiB → Events gebündelt, große Daten ausgelagert |
| Cloud-Worker | GitHub Actions (GitHub-hosted, Standard-Runner) | ja für **öffentliche** Repos; privat: 2 000 Min./Monat (Free-Plan) | Job max. **6 h**, Workflow-Lauf max. 35 Tage ([Actions limits](https://docs.github.com/en/actions/reference/limits), [Billing](https://docs.github.com/en/actions/reference/usage-limits-billing-and-administration)) | Nur für Tätigkeiten zum Softwareprojekt des Repositorys ([Additional Product Terms](https://docs.github.com/en/site-policy/github-terms/github-terms-for-additional-products-and-features)) → Worker läuft im **Projekt-Repository** |
| Ergebnisdateien | Git-Branch `agentix-artifacts` im Projekt-Repo | ja | Repo-Empfehlung < 1 GB, Datei < 100 MB | Bilder/Renderings werden verlustfrei komprimiert abgelegt |
| Modellgewichte (Runner) | GitHub Actions Cache | ja | 10 GB pro Repo, Eviction nach 7 Tagen ohne Zugriff | nur für CPU-taugliche GGUF-Modelle sinnvoll |

## Modellanbieter (Inferenz)

| Anbieter | Kostenlos? | Limits | Datenqualität in der App |
|---|---|---|---|
| OpenRouter `:free` | ja | 20 RPM, 50 Anfragen/Tag; 1 000/Tag nach ≥ 10 $ Guthabenkauf ([Help Center](https://openrouter.zendesk.com/hc/en-us/articles/39501163636379)). CI-Messung 01.12.2026: 472 Modelle, davon 13 kostenlos, 11 mit Tool Calling | `/api/v1/key` liefert Konto-Status (bestätigt) |
| Google AI Studio (Gemini) | ja, Free-Tier ohne Billing | Kein fixes öffentliches Tableau mehr; Limits pro Projekt in AI Studio; Dez. 2025 stark reduziert | `UNKNOWN` bis 429/Antwortdaten; Free-Tier-Daten dürfen zur Produktverbesserung genutzt werden |
| Groq | ja (Free-Plan ohne Karte) | per Modell und Organisation, z. B. 30 RPM / 1 000 RPD (Drittquellen, uneinheitlich) | Rate-Limit-Header → bestätigt |
| Hugging Face Inference Providers | kleines monatliches Gratisguthaben | Höhe kontoabhängig | `UNKNOWN` |
| Ollama Cloud | Free-Plan („light usage“) | nicht veröffentlicht | `UNKNOWN`; Usage-Endpunkt mit Key |
| Ollama im Runner (CPU) | ja, ohne Schlüssel | 4 vCPU / 16 GB RAM (öffentliche Repos). CI-Messung: Installation + Qwen2.5-0.5B-GGUF-Download + Antwort in < 40 s; Antwortlatenz ≈ 1 s | direkt gemessen |
| Cerebras | **nicht mehr sicher kostenlos** (Free-Tier laut mehreren Quellen 2026 beendet, Karte nötig) | – | in FREE_ONLY gesperrt |
| OpenAI, DeepSeek, Kimi, Together | kostenpflichtig | – | in FREE_ONLY gesperrt |

## Geprüft und bewusst **nicht** verwendet

| Dienst | Grund |
|---|---|
| GitHub Models | **Von GitHub am 30.07.2026 eingestellt** ([Changelog](https://github.blog/changelog/2026-07-30-github-models-is-now-retired/)); CI am 01.12.2026: Katalog und Inferenz-Endpunkt liefern nur noch „OK“. In Agentix als eingestellt markiert und blockiert. |
| Google Colab (Free) | FAQ untersagt im Gratis-Tarif u. a. „running distributed computing workers“, Remote-Steuerung und UI-Umgehung ([Colab FAQ](https://research.google.com/colaboratory/faq.html)) |
| Kaggle Notebooks | ca. 30 GPU-h/Woche, aber keine browserseitige API (kein CORS), Sitzungsstart nur manuell; als optionaler manueller GPU-Weg dokumentiert |
| Hugging Face Spaces (CPU Basic) | 2 vCPU/16 GB, Schlaf nach 48 h; 2026 Berichte über neue Kontingentsperren → nicht verlässlich |
| Oracle Cloud Always Free | Kreditkarte bei Registrierung erforderlich |
| Cloudflare Workers/D1/R2 | Deployment ohne Terminal nur über Dashboard; R2-Bedingungen (Zahlungsmethode) unklar; durch Firestore + Actions nicht nötig |
| Firebase Cloud Functions / Storage | erfordern seit 2024 den Blaze-Tarif (Zahlungsmethode) |

## Was „mehrstündige Arbeit ohne PC“ realistisch bedeutet

- Ein Runner-Job läuft bis zu 6 h. Der Runner beendet sich kontrolliert vorher (Standard: nach 5 h 30 min) und startet per `workflow_dispatch` einen Nachfolger. So sind viele Stunden in Folge möglich.
- Begrenzende Faktoren sind die **Modellkontingente** (z. B. 50 Anfragen/Tag bei OpenRouter `:free`), nicht die Rechenzeit. Ohne jedes Kontingent arbeiten Open-Weights-Modelle per Ollama auf der Runner-CPU – langsamer und weniger leistungsfähig, aber unbegrenzt. Der Resource Manager verteilt die Arbeit über mehrere freie Anbieter und pausiert kontrolliert bis zum Reset.
- Keine GPU im kostenlosen Runner. Blender rendert mit Cycles auf der CPU (langsam, aber echt). Unreal Engine ist auf GitHub-hosted Runnern nicht installierbar (Engine > 100 GB, Speicher 14 GB); möglich sind Dateibearbeitung, Konfiguration, C++-Gerüste und – mit eigenem self-hosted Runner – Builds und Tests.

## Browser-Direktaufrufe (CORS) – gemessen am 01.12.2026

Für den direkten Chat im Browser muss ein Anbieter CORS erlauben. Agententaufträge laufen immer im Cloud-Worker und sind davon unabhängig.

| Endpunkt | Browser-Aufruf möglich |
|---|---|
| OpenRouter (Modelle, Chat) | ja (`*`) |
| Google Gemini | ja |
| Groq | ja |
| Mistral | ja |
| Hugging Face Hub-API und Inference Router | ja |
| GitHub REST-API (Setup) | ja |
| Ollama Cloud | nein (Preflight 405) → nur über den Worker |
| GitHub Models | eingestellt |
