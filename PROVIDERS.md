# Provider Registry

| Dienst | Zweck | Tarif / Zugang | Daten und Einschränkungen |
|---|---|---|---|
| GitHub Pages | Statische PWA | GitHub Free mit öffentlichem Repository | Kein Backend/Worker. Veröffentlichte Site max. 1 GB, weiches Bandbreitenlimit 100 GB/Monat; keine dauerhafte Verfügbarkeit oder ewige Tarifzusage. Öffentliches Repository bedeutet öffentlicher Quellcode. |
| GitHub Actions | Build und Veröffentlichung | Standard-gehostete Runner für öffentliche Repositories laut GitHub kostenlos | Workflow benötigt Pages-Berechtigung und Pages-Deployment-Einstellung. Plan- und Richtlinienänderungen vorbehalten. |
| Firebase Authentication | Google-Login | Spark ohne Zahlungsdaten für die meisten Auth-Anbieter | Authorized domains und Google Provider müssen eingerichtet sein. Kein Social-login für Endnutzer innerhalb dieser App nötig außer Google. |
| Cloud Firestore | Optionale Cloud-Synchronisierung | Spark: dokumentierter Gratis-Kontingentrahmen; bei Quota-Überschreitung wird Dienst im Spark-Projekt für den Rest des Zyklus gestoppt | Derzeit 1 GiB gespeichert, 50.000 Reads/Tag, 20.000 Writes/Tag und 20.000 Deletes/Tag; genau eine kostenlose Datenbank pro Projekt. Werte vor Einrichtung erneut auf offizieller Seite prüfen. |
| Gemini Developer API | Textmodell und Agenten-Tool-Aufrufe | Eigener Google AI Studio Key; bestimmte Modelle/Tiers haben kostenlose Kontingente | Modellauswahl und Raten ändern sich. Free-Tier-Daten können laut Google zur Produktverbesserung genutzt werden. Keine Kontingentsanzeige in der App. Nur Modellaufrufe; App schaltet niemals selbst auf einen bezahlten Plan um. |

## Noch nicht integriert

OpenRouter, Groq, Cerebras, Hugging Face, Ollama, lokale Modelle, externe Suchanbieter, Computersteuerung, GitHub API/Push/PR, Python, Blender, Unreal, Download- und Archive-Manager. Es werden dafür keine Schlüssel oder Konten verlangt, bis eine echte Integration gebaut wird.

Offizielle Tarif-/Limitseiten: [GitHub Pages Limits](https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits), [GitHub Actions Billing](https://docs.github.com/en/billing/concepts/product-billing/github-actions), [Firebase Pricing](https://firebase.google.com/pricing), [Firestore Quotas](https://firebase.google.com/docs/firestore/quotas), [Firebase Pricing Plans](https://firebase.google.com/docs/projects/billing/firebase-pricing-plans), [Gemini API Pricing](https://ai.google.dev/gemini-api/docs/pricing).
