# PROJECT_STATUS – Agentix

> Einstiegspunkt für jede neue Arbeitssitzung. Zuerst diese Datei, dann `TASKS.md`, `ARCHITECTURE.md`, `DECISIONS.md` lesen.

Stand: 30.11.2026 · Branch `claude/brave-bell-x2lf6p`

## 1. Ausgangslage (Audit des Bestands vor dem Umbau)

Analysiert wurden alle Dateien: `src/*.ts` (UI, Store, Firebase, Agent, Worker-Client), `worker/server.mjs` (lokaler Windows-PC-Dienst), `firestore.rules`, `public/sw.js`, Manifest, Pages-Workflow, Startskripte und 12 Markdown-Dokumente.

### 1.1 Was vollständig funktionierte
| Bereich | Befund |
|---|---|
| Build | `tsc -b && vite build` lief; GitHub-Pages-Workflow deployt bei Push auf `main`. |
| Lokale Persistenz | IndexedDB-Workspace (Projekte, Chats, Aufgaben) inkl. Export/Import. |
| Lokaler Worker | `127.0.0.1:4318`, Pairing-Token, Origin-Allowlist, AES-256-GCM-Tresor mit scrypt, SSRF-Schutz für eigene Endpunkte, Provider-Adapter (Gemini + OpenAI-kompatibel), Ollama-Verwaltung, HF-Suche, 429-Erkennung, Nutzungszähler. |
| FREE_ONLY-Grundlogik | Cloud-Provider gesperrt bis zur Bestätigung; OpenRouter nur `:free`. |
| Firebase | Google-Login per Popup (Desktop) und UID-getrennte Firestore-Ablage. |

### 1.2 Nur teilweise implementiert
- **Agent**: läuft nur im geöffneten Browser, max. 6 Runden, Werkzeuge nur für App-Notizen/Aufgaben.
- **Checkpoints**: nur ein Zähler + Journaltext, kein rekonstruierbarer Zustand.
- **Recovery**: setzt laufende Aufgaben auf „pausiert“; Fortsetzen manuell; Kontext hängt an der Original-Konversation.
- **Ressourcen**: nur lokale Zähler des PC-Dienstes, keine Prognose, keine Reservierung, keine Worker-Daten.
- **Model Hub**: Installation nur über lokales Ollama am PC.

### 1.3 Visuelle Attrappen / Frontend ohne Backend
- **Auf dem iPhone funktionierte keine einzige Modellanfrage**: alle Inferenz lief über `127.0.0.1:4318`, das auf iOS nicht existiert. Für „iOS first“ war die App damit faktisch ein leerer Rahmen.
- „Agenten“-Seite = Liste der Aufgaben; es gab keine eigenständigen Agenteninstanzen.
- „Dateien“ = Textnotizen in Projekten; keine echten Dateien.
- „Automatisierungen“ = Hinweisseite (ehrlich beschriftet, ohne Funktion).
- `⌘ K`-Hinweis ohne Tastaturkürzel; „···“-Chatmenü per `window.prompt`.
- Wort-für-Wort-„Reveal“-Animation täuschte Streaming vor (bis 3,6 s Verzögerung bei bereits fertiger Antwort).

### 1.4 Problematische Architekturentscheidungen
1. Gesamte UI wurde bei jeder Änderung per `innerHTML` neu gerendert → Scroll-Sprünge, Fokusverlust, schlechte Performance auf Mobilgeräten.
2. Ganzer Workspace als ein Objekt; Chats mit allen Nachrichten in **einem** Firestore-Dokument (1-MiB-Limit) und Sync nach jedem Speichern (Schreib-Amplifikation gegen 20 000 Writes/Tag).
3. `signInWithRedirect` auf iOS bei abweichender `authDomain` (`firebaseapp.com` ≠ `github.io`) – scheitert in Safari wegen Storage-Partitionierung.
4. Kein PNG-`apple-touch-icon`, keine Safe-Area-Behandlung, kein `100dvh` → iOS-Homescreen-App unpassend.
5. UI-Flows über `window.prompt/confirm/alert`.
6. Ollama-Katalog per HTML-Scraping von ollama.com (undokumentiert, fragil).
7. Worker nur auf demselben Gerät erreichbar → widerspricht „kein dauerhaft laufender PC“.

### 1.5 Doppelungen
- `renderChatList` und `renderChatRows` fast identisch; Providerlisten doppelt in Worker und UI.
- 12 überlappende Markdown-Dokumente (START_HERE, SETUP, REQUIREMENTS, IMPLEMENTATION_STATUS, LIMITATIONS …).

### 1.6 Erhalten und weiterverwendet
Tresor-Kryptodesign, Provider-Adapterlogik, SSRF-Schutz, FREE_ONLY-Regel für OpenRouter, 429-Erkennung, UID-Isolation in Firestore, IndexedDB-Offline-Modus, Export/Import, Playfair Display, Reduced-Motion-Unterstützung, Pages-Workflow, optionaler lokaler Worker.

## 2. Zielbild und aktueller Umsetzungsstand

Siehe `ARCHITECTURE.md` (Zielarchitektur), `COST_MATRIX.md` (Kosten/Limits), `DECISIONS.md` (Entscheidungen), `TASKS.md` (Arbeitspakete mit Status).

Der Umsetzungsstand wird am Ende jeder Arbeitsphase hier aktualisiert (Abschnitt 3).

## 3. Fortschritt

| Phase | Status |
|---|---|
| 1 Audit | abgeschlossen (dieses Dokument) |
| 2 Cloud-Architektur | entworfen, siehe ARCHITECTURE.md |
| 3–9 | siehe TASKS.md |
