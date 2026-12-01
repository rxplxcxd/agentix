# Architekturentscheidungen (ADR-Kurzform)

| # | Entscheidung | Begründung | Alternativen |
|---|---|---|---|
| D1 | **Firestore als dauerhafte Task-Engine-Datenbank** (Queue, Events, Checkpoints, Journal) | bereits integriert, Spark ohne Karte, Realtime-Listener für Live-Timeline, Transaktionen für Leases | Cloudflare D1/DO (Terminal/Dashboard nötig), Git als DB (kein Realtime) |
| D2 | **GitHub Actions als primärer Cloud-Worker, im Projekt-Repository** | kostenlos für öffentliche Repos, 6 h pro Job, Self-Chaining per `workflow_dispatch`, kompatibel mit den Nutzungsbedingungen, weil der Agent am Softwareprojekt des Repos arbeitet | Colab (ToS verbietet Worker), HF Spaces (unzuverlässig), Oracle (Karte) |
| D3 | **Runner-Authentifizierung über Firebase-Refresh-Token** (als GitHub Secret) + Firestore REST | keine Google-Cloud-Konsole, kein Service-Account, Firestore-Regeln gelten weiterhin (Worker kann nur Daten des Nutzers sehen) | Admin-SDK mit Service-Account-Key (Konsole, umgeht Regeln) |
| D4 | **Setup komplett im Browser** über die GitHub REST API (CORS-fähig) mit fein granularem PAT; Secrets per libsodium Sealed Box | kein Terminal; Runner-Bundle wird von der PWA ausgeliefert und per API ins Repo geschrieben | OAuth Device Flow (kein CORS), GitHub App (Server nötig) |
| D5 | **Preact + Signals** statt `innerHTML`-Komplett-Render | stabile Scrollpositionen, Fokus, kleine Bundles (iOS), keyed Updates für Live-Streams | React (größer), Vanilla (Audit-Problem) |
| D6 | **Resource Manager als Pflicht-Gate** zwischen Orchestrator und Providern, isomorph (Browser + Runner) | Anforderung „kein Agent darf selbst API-Aufrufe starten“; gleiche Regeln überall | Prüfung im Prompt (umgehbar) |
| D7 | **Datenqualitäten**: Live-Header/Endpunkt → `PROVIDER_CONFIRMED`; eigene Messung → `DIRECTLY_MEASURED`; Doku-Werte und Prognosen → `LOCALLY_ESTIMATED`; fehlend → `UNKNOWN`; > 24 h (Live) bzw. > 90 Tage (Doku) → `STALE` | keine erfundenen Restkontingente | – |
| D8 | **Zero-Cost-Garantie nur mit Nutzerbestätigung „keine Zahlungsmethode hinterlegt“** pro Anbieter mit Free-Tier | Die App kann Billing-Status fremder Konten nicht auslesen; ohne Zahlungsmethode endet Überschreitung in 429 statt Kosten | automatische Erkennung (unmöglich) |
| D9 | Ereignisse werden **gebündelt** geschrieben (ein Firestore-Write pro Flush) | 20 000 Writes/Tag | ein Dokument pro Event |
| D10 | Ergebnisdateien im Branch `agentix-artifacts` des Projekt-Repos, Abruf über Contents API | kostenlos, funktioniert auch für private Repos, kein Firebase Storage (Blaze) | Actions-Artefakte (ZIP, CORS-Probleme) |
| D11 | iOS-Login: **Google per Popup + E-Mail/Passwort**, kein `signInWithRedirect` | Redirect scheitert auf iOS bei fremder `authDomain` (Storage-Partitionierung) | Auth-Proxy (auf Pages nicht möglich) |
| D12 | Subagents = eigenständige Agenteninstanzen (eigener Kontext, eigenes Modell, eigener Loop, eigenes Firestore-Dokument), parallel im Runner, Datei-Locks gegen Konflikte | Anforderung „keine simulierten Rollen“ | separate Actions-Jobs (Overhead, gleicher Effekt) |
| D13 | Produktname **Agentix** (Repo-Name); Freiraum-Daten werden migriert | einheitliche Benennung | – |
| D14 | Unreal: nur Datei-/Konfig-/C++-Arbeit auf Cloud-Runnern; Build/Test nur auf self-hosted Runner mit `UE_ROOT` | Engine-Größe und GPU-Bedarf; ehrliche Fähigkeitsanzeige | – |
| D15 | Blender: offizielles Linux-Release wird im Runner bei Bedarf geladen und gecacht; Rendern mit Cycles CPU, headless | keine GPU, EEVEE braucht GPU | apt-Paket (veraltet) |
| D16 | Wort-für-Wort-Reveal-Animation entfernt; stattdessen **echtes Streaming** (SSE) bei direkten Chats | keine simulierte Aktivität | – |
| D17 | **GitHub Models nicht mehr verwenden** (Dienst am 30.07.2026 eingestellt; durch CI bestätigt) | Ursprünglich als schlüsselloses Gratismodell im Worker geplant | – |
| D18 | **Ollama im Runner als schlüssellose Basis** (Binary aus GitHub-Releases, GGUF direkt von Hugging Face, Cache per actions/cache, Kontext 16 384, Tool-Fähigkeit per `/api/show` verifiziert) | Garantiert lauffähige, unbegrenzte (aber langsame) Inferenz ohne Konto | gehostete Anbieter mit Kontingent |
| D19 | Transaktionale Lesezugriffe über `documents:batchGet` | `GET ?transaction=` blockierte im Test dauerhaft; batchGet ist der dokumentierte Weg | – |
| D20 | Typografie: Playfair Display (Überschriften, Markenzeichen), New York/ui-serif für Antworttexte, SF/System-Schrift für Bedienelemente | Lesbarkeit langer Antworten auf dem iPhone bei erhaltener Markenidentität | Playfair für Fließtext (schlecht lesbar) |
| D21 | Lokaler Windows-Dienst (`worker/server.mjs`) ersetzt durch denselben Runner im lokalen Modus | eine Implementierung statt zwei; gleiche Queue, Checkpoints und Werkzeuge | beide pflegen |
