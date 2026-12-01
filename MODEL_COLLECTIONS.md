# MODEL_COLLECTIONS – Modellsammlungen und Agenten-Modellgruppen

Gespeichert in `users/{uid}/meta/collections` (keine Regeländerung nötig).

## Arten
- **Dynamisch:** speichert Filter. Bei jeder Verwendung neu ausgewertet – neu entdeckte passende Modelle kommen automatisch
  hinzu, nicht mehr passende oder deaktivierte fallen heraus. Manuell hinzugefügte (`include`) und entfernte (`exclude`)
  Modelle bleiben berücksichtigt.
- **Statisch:** genau die Modelle zum Zeitpunkt der Erstellung, danach manuell änderbar. Umschalten auf statisch friert die
  aktuellen Mitglieder ein.

## Filter (kombinierbar)
Freitext · Anbieter · kostenlos (inkl. vom Nutzer als kostenlos bestätigter eigener Endpunkte, nie „paid“) · ohne
Kreditkarte nutzbarer Anbieter · Fähigkeiten (alle 15, siehe MODEL_CATALOG.md) · nur durch Test bestätigte Fähigkeiten ·
Test bestanden · Mindestkontext (32K/64K/128K/1M) · schnell · aktuell erreichbar (nicht im Sperrbuch).

Beispiel: kostenlos + Coding + Tool Calling + ≥ 64K Kontext.

## Vorlagen mit einem Klick (dynamisch)
Kostenlos + Tool Calling · Kostenlos + Tool Calling (getestet) · Kostenlose Coding-Modelle · Kostenloses Reasoning ·
Bildverständnis · Bildgenerierung · Bildbearbeitung · Großer Kontext · Schnelle Modelle · Alle OpenRouter-Modelle (kostenlos).

## Funktionen
Benennen, Beschreibung, Favorit, duplizieren, bearbeiten (Mitglieder hinzufügen/entfernen, Art wechseln), löschen,
Export/Import (`agentix.collections/v1`), „Für Agenten aktivieren“ (Modellgruppe des Hauptagenten), Zuordnung je Rolle.

## Agenten-Modellgruppen
Rollen: Hauptagent, Coding, Research, Reasoning, Vision, Subagenten, Zusammenfassungen, Fehleranalyse, **Fallback**.
Auswahl im Worker (`orchestrator.selectModel`): Sammlung der Rolle → Fallback-Sammlung → alle kostenlosen Modelle. Jede
Stufe beachtet Kostenpolitik, Sperrbuch, Fähigkeiten und Limits. Wird auf die nächste Stufe ausgewichen, erscheint eine
verständliche Meldung im Verlauf. Manual Model Lock hat Vorrang vor Gruppen.

## Getestet
`tests/unit/collections.test.ts` (Filterkombinationen, dynamisch vs. statisch, Ausschlüsse, Rollenzuordnung, Import/Export),
E2E: Vorlage anlegen und als Modellgruppe des Hauptagenten aktivieren.
