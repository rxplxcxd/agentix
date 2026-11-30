# Kosten- und Limitmatrix (Zero-Cost-Betrieb)

Recherchestand: 30.11.2026. Kostenlose Angebote ändern sich häufig. Werte ohne offizielle Bestätigung sind als solche markiert; die App zeigt dafür `UNKNOWN` oder kennzeichnet sie als Schätzung. **Grundregel für echten Null-Euro-Betrieb: Bei keinem Anbieter eine Zahlungsmethode hinterlegen.** Dann führt ein überschrittenes Limit zu einer Ablehnung (HTTP 429) statt zu Kosten.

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
| GitHub Models | ja (Free-Nutzung, Paid nur bei aktivem Opt-in) | Copilot Free: Low-Tier 15 RPM / 150 RPD, High-Tier 10 RPM / 50 RPD, 8 000 In / 4 000 Out Tokens pro Anfrage ([Docs](https://docs.github.com/en/github-models/use-github-models/prototyping-with-ai-models)) | Dokumentiert → Schätzung; Live-Header → bestätigt |
| OpenRouter `:free` | ja | 20 RPM, 50 Anfragen/Tag; 1 000/Tag nach ≥ 10 $ Guthabenkauf ([Help Center](https://openrouter.zendesk.com/hc/en-us/articles/39501163636379)) | `/api/v1/key` liefert Konto-Status (bestätigt) |
| Google AI Studio (Gemini) | ja, Free-Tier ohne Billing | Kein fixes öffentliches Tableau mehr; Limits pro Projekt in AI Studio; Dez. 2025 stark reduziert | `UNKNOWN` bis 429/Antwortdaten; Free-Tier-Daten dürfen zur Produktverbesserung genutzt werden |
| Groq | ja (Free-Plan ohne Karte) | per Modell und Organisation, z. B. 30 RPM / 1 000 RPD (Drittquellen, uneinheitlich) | Rate-Limit-Header → bestätigt |
| Hugging Face Inference Providers | kleines monatliches Gratisguthaben | Höhe kontoabhängig | `UNKNOWN` |
| Ollama Cloud | Free-Plan („light usage“) | nicht veröffentlicht | `UNKNOWN`; Usage-Endpunkt mit Key |
| Ollama im Runner (CPU) | ja | 4 vCPU / 16 GB RAM (öffentliche Repos), langsam | direkt gemessen |
| Cerebras | **nicht mehr sicher kostenlos** (Free-Tier laut mehreren Quellen 2026 beendet, Karte nötig) | – | in FREE_ONLY gesperrt |
| OpenAI, DeepSeek, Kimi, Together | kostenpflichtig | – | in FREE_ONLY gesperrt |

## Geprüft und bewusst **nicht** verwendet

| Dienst | Grund |
|---|---|
| Google Colab (Free) | FAQ untersagt im Gratis-Tarif u. a. „running distributed computing workers“, Remote-Steuerung und UI-Umgehung ([Colab FAQ](https://research.google.com/colaboratory/faq.html)) |
| Kaggle Notebooks | ca. 30 GPU-h/Woche, aber keine browserseitige API (kein CORS), Sitzungsstart nur manuell; als optionaler manueller GPU-Weg dokumentiert |
| Hugging Face Spaces (CPU Basic) | 2 vCPU/16 GB, Schlaf nach 48 h; 2026 Berichte über neue Kontingentsperren → nicht verlässlich |
| Oracle Cloud Always Free | Kreditkarte bei Registrierung erforderlich |
| Cloudflare Workers/D1/R2 | Deployment ohne Terminal nur über Dashboard; R2-Bedingungen (Zahlungsmethode) unklar; durch Firestore + Actions nicht nötig |
| Firebase Cloud Functions / Storage | erfordern seit 2024 den Blaze-Tarif (Zahlungsmethode) |

## Was „mehrstündige Arbeit ohne PC“ realistisch bedeutet

- Ein Runner-Job läuft bis zu 6 h. Der Runner beendet sich kontrolliert vorher (Standard: nach 5 h 30 min) und startet per `workflow_dispatch` einen Nachfolger. So sind viele Stunden in Folge möglich.
- Begrenzende Faktoren sind die **Modellkontingente** (z. B. 50–150 Anfragen/Tag pro Modell bei GitHub Models/OpenRouter), nicht die Rechenzeit. Der Resource Manager verteilt die Arbeit über mehrere freie Anbieter und pausiert kontrolliert bis zum Reset.
- Keine GPU im kostenlosen Runner. Blender rendert mit Cycles auf der CPU (langsam, aber echt). Unreal Engine ist auf GitHub-hosted Runnern nicht installierbar (Engine > 100 GB, Speicher 14 GB); möglich sind Dateibearbeitung, Konfiguration, C++-Gerüste und – mit eigenem self-hosted Runner – Builds und Tests.
