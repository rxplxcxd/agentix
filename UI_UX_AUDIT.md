# UI_UX_AUDIT – Oberfläche, Scrollen, Performance (Stand 01.12.2026)

## Geprüft
Navigation, Seitenleiste, Einstellungs-Hub, Chat (Eingabe, Verlauf, Auftragskarten, Fortschritt), Arbeitsbereich/Live-Deck,
Model Hub (Meine Modelle, Sammlungen, Kataloge), Integration Store, Einrichtung, Einführung, Sheets/Dialoge/Menüs –
auf iPhone-15-Pro-Profil und Desktop (1280–1700 px), hell und dunkel. Automatisch: Layout-Audit aller Routen
(keine horizontalen Überläufe, jeder Inhalt erreichbar) in `tests/e2e/app.e2e.ts`.

## Behobene Probleme in dieser Phase
| Problem | Lösung |
|---|---|
| Jede Auftragskarte, Zeitanzeige und jeder Denk-Indikator hatte einen eigenen Sekundentimer – auch im Hintergrund | gemeinsamer Takt je Intervall; pausiert bei `document.hidden`. Gemessen: nach Wechsel durch 5 Seiten **1** aktiver Intervall-Timer |
| Eingeklappte, beendete Auftragskarten hielten je 4 Firestore-Live-Abfragen offen (Ereignisse, Aufgaben, Agenten, Ergebnisse) | Live-Daten nur bei aufgeklappten oder laufenden Aufträgen; Verlauf kopieren lädt bei Bedarf einmalig nach |
| Agentenmeldungen erschienen erst am Ende | Fortschrittsmeldungen als ruhige, kompakte Chat-Elemente (eigener Stil, kein Kartenstapel) |
| Model Hub: Vorlagenliste auf dem iPhone sehr lang | horizontale, einrastende Wischleiste |
| Modelle ohne erkennbare Herkunft der Fähigkeiten | Abzeichen mit ✓ (getestet), ≈ (Schätzung), ✗ (widerlegt) |

Frühere Pakete (2.2–2.4): neue Navigation mit Kontomenü und Icon-Leiste, Einstellungs-Hub, große Titel mit
Kopfzeilen-Übergang, Composer à la Claude, Startanimation, Denk-Indikator, Mikroanimationen, Fokus-/Scroll-Fehler.

## Scrollen
- Jeder Seitenbereich hat genau einen Scrollcontainer (`.content`, `.chat-scroll`, `.sheet-body`, Drawer), `overscroll-behavior: contain` gegen Durchscrollen, Touch-Scrolling nativ.
- Horizontale Leisten (Reiter, Chips, Vorlagen) mit nativem Scrollen und Snap; keine eigenen JS-Scroller.
- Lange Listen: Model-Hub-Kataloge und „Meine Modelle“ virtualisiert (`VirtualList`); Aktivitätsprotokoll gruppiert und begrenzt („frühere anzeigen“); Chat lädt die neuesten 200 Nachrichten, ältere auf Wunsch.
- Safe Areas über `env(safe-area-inset-*)`; Tastatur über `visualViewport` (`--vvh`, `--kb`) – Eingabe bleibt sichtbar.

## 120 Hz
- Animationen ausschließlich über CSS-Transitions/-Keyframes auf `transform`/`opacity` (Compositor) – sie laufen mit der vom Gerät gelieferten Bildrate; der Schreibmaschinen-Effekt nutzt `requestAnimationFrame` mit Zeitbasis statt fester Intervalle.
- Keine Animationen im Hintergrund (Takt pausiert), `prefers-reduced-motion` schaltet Bewegung ab.
- **Ehrlicher Hinweis:** Eine Web-App kann keine 120 Hz erzwingen. Safari auf iPhones mit ProMotion liefert 120 Hz nur, wenn das System es zulässt (u. a. ohne Stromsparmodus; ältere iOS-Versionen begrenzen Web-Inhalte auf 60 Hz). Bildraten echter Geräte konnten hier nicht gemessen werden.

## Gemessen (Headless Chromium, iPhone-Profil, lokaler Modus)
| Messgröße | Wert |
|---|---|
| Eingabefeld bereit nach Seitenaufruf | 173 ms |
| `DOMContentLoaded` | 115 ms |
| Lange Tasks (> 50 ms) beim Start + 5 Seitenwechseln | 1 (64 ms) |
| Aktive Intervall-Timer danach | 1 |
| JS Haupt-Bundle | 375 KB (126 KB gzip); Firebase 216 KB gzip erst nach Anmeldung |

## Offen
- Messung auf echten iPhones/120-Hz-Geräten (nur beim Nutzer möglich).
- Virtualisierung des Chatverlaufs bei sehr langen Chats (derzeit Paging mit 200 Nachrichten).
