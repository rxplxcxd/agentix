# MODEL_CATALOG – Modellverzeichnis, Fähigkeiten und Tests

## Datenmodell (`models/{id}` je Nutzer)
Je Modell: Name, Anbieter, Modell-ID, Kostenklasse (`free`, `free-tier`, `local`, `paid`, `unknown`), Preis laut Anbieter,
Kontextfenster, Qualitäts-/Tempo-Stufe (heuristisch), Laufzeit (gehostet/Runner/lokal), aktiviert, `stale` (nicht mehr
gelistet bzw. 404), letzter Test, **Fähigkeiten mit Nachweis** (`capEvidence`) und **Testergebnisse** (`tests`).

### Fähigkeiten (getrennt geführt)
Chat · Tool Calling · Streaming · JSON/strukturiert · Reasoning · Coding · Websuche · **Bildverständnis** ·
**Bildgenerierung** · **Bildbearbeitung** · **Audioeingabe** · **Audioausgabe** · **Videoverständnis** · Embeddings · großer Kontext.

Jede Fähigkeit trägt ihre Herkunft:
- **laut Anbieter** – aus der Modell-API (z. B. OpenRouter `supported_parameters`, `input/output_modalities`)
- **≈ Schätzung** – nach Modellfamilie (z. B. Groq/NVIDIA liefern kein Tool-Flag); wird in der Oberfläche markiert
- **✓ getestet** – durch einen echten Testaufruf bestätigt; **✗** – durch Test widerlegt (gilt dann als nicht vorhanden)

Getestete Ergebnisse haben immer Vorrang vor Herstellerangaben und überstehen die Katalog-Synchronisierung.

## Synchronisierung
- **Im Browser:** Model Hub → „Katalog synchronisieren“ liest die echten Modelllisten aller eingerichteten Anbieter mit
  Browser-Zugriff, registriert neue kostenlose Modelle, aktualisiert Metadaten, markiert nicht mehr gelistete als veraltet.
- **Im Worker:** „Im Worker testen …“ (Worker-Aufgabe `model-tests:<provider>`) – für Anbieter ohne Browser-Zugriff
  (Cloudflare) oder zur Prüfung aus der Worker-Umgebung. Synchronisiert und testet bis zu 6 Modelle.
- **404 im Betrieb:** Modell wird deaktiviert, `lastTest` vermerkt „Modell-ID nicht mehr vorhanden“, Sperre 7 Tage.

## Standardisierte Tests (je eine sehr kurze Anfrage)
| Test | Prüft | Fähigkeit |
|---|---|---|
| Erreichbar / Textantwort | API antwortet, „OK“ zurück | – |
| Streaming | Teilantworten kommen an | `streaming` |
| Tool Calling | Modell ruft `get_time(zone="UTC")` korrekt auf | `tools` |
| JSON-Ausgabe | gibt gültiges JSON mit erwartetem Inhalt zurück (per Anweisung) | `json` |
| Bildverständnis | erkennt die Farbe eines 8×8-PNG | `vision` |
Kontextverhalten wird **nicht** automatisch getestet (würde viel Kontingent verbrauchen) – das Kontextfenster stammt aus
der Anbieter-API. Bei Konto-/Limitfehlern (401/402/429/404/Netzwerk) werden weitere Tests übersprungen.

## Was getestet wurde
- Automatisiert in der Testsuite: alle Adapter gegen einen skriptgesteuerten Testserver; Fähigkeits-Parser, Testauswertung,
  Filter und Sammlungen (`tests/unit/collections.test.ts`, `health.test.ts`, `gemini-schema.test.ts`).
- Echte Anbieter: In dieser Umgebung lagen keine Schlüssel des Nutzers vor. Die Ergebnisse entstehen beim Nutzer im
  Model Hub und sind dort je Modell mit Zeitpunkt und Ort (Browser/Worker) sichtbar. **Es werden keine Testergebnisse
  vorausgefüllt oder erfunden.**
