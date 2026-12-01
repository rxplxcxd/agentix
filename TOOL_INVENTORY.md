# TOOL_INVENTORY – Werkzeuge der Agenten (Stand 01.12.2026)

Zentrale Registry: `src/core/tools/spec.ts` (Schemas, Kategorie, Berechtigung, Freigabe, Abhängigkeiten) +
`runner/tools/*` (Implementierung, Verfügbarkeit je Worker-Fähigkeiten) + Integrationswerkzeuge (MCP/API) über
`runner/integrations.ts` mit eigener Berechtigungsstufe (read/write/execute/delete/admin) und Journal.
Alle Werkzeuge laufen im Worker; Subagents erhalten eine rollenabhängige Teilmenge (`ROLE_TOOLS` im Orchestrator).

Legende Test: ✅ automatischer Test mit echter Ausführung · 🌐 nur in CI mit Internet (online) · ⚪ ohne automatischen Test

| Werkzeug | Kategorie | Berechtigung | Freigabe | Benötigt | Test | Anmerkung |
|---|---|---|---|---|---|---|
| plan_tasks, start_task, complete_task | Planung | read | – | – | ✅ | Aufgabenbaum mit Abhängigkeiten |
| fail_task | Planung | read | – | – | ⚪ | über Recovery-Tests indirekt |
| report_status | Planung | read | – | – | ✅ | **neu: erscheint als Fortschritt im Chat** |
| save_note | Planung | read | – | – | ⚪ | bleibt über Checkpoints erhalten |
| discover_tools | Planung | read | – | – | ✅ | Integrationswerkzeuge freischalten |
| spawn_subagent | Agenten | execute | – | – | ✅ | parallel |
| list_files, read_file, search_files, file_info | Dateien | read | – | – | ✅ | Pfade auf Arbeitsbereich begrenzt |
| write_file, edit_file, move_file, copy_file | Dateien | write | – | – | ✅ | Diff im Protokoll |
| delete_file | Dateien | write | **ja** | – | ✅ | |
| file_history | Dateien | read | – | git | ✅ | |
| **diff_files** | Dateien | read | – | – | ✅ | **neu** – Unified Diff zweier Dateien |
| archive_create/list/extract/verify | Archive | read/write | – | – | ✅ | Zip-Slip- und Größenschutz |
| download_file | Download | network | – | – | 🌐 | SHA-256, Größenlimit |
| run_command | Code | execute | – | – | ✅ | ohne Shell, bereinigte Umgebung |
| run_python, run_node | Code | execute | – | python3/node | ✅ | venv |
| git_status, git_diff, git_log, git_commit, git_branch | Git | read/write | – | git | ✅ | nur `agentix/*`-Branches |
| git_push | GitHub | external | – | git + Token | ✅ | nur Arbeitsbranch |
| git_pull | GitHub | network | – | git + Token | ⚪ | |
| github_search, github_clone, github_actions | GitHub | network | – | Token | ⚪ | Online-Test fehlt (Token nötig) |
| github_create_pr, github_issue | GitHub | external | **ja** | Token | ⚪ | Freigabe vor Ausführung |
| web_search | Recherche | network | – | – | 🌐 | Tavily/Brave/SearXNG mit Schlüssel, sonst Wikipedia |
| fetch_url | Recherche | network | – | – | 🌐 | Ausgabe als „untrusted“ markiert, SSRF-Schutz ✅ |
| **http_request** | Recherche | network | – | – | ✅ | **neu** – nur GET/HEAD/OPTIONS, nur öffentliche HTTPS-Ziele, keine Auth-Header |
| browser_open, browser_act, preview_web | Browser | network/external/execute | – | Playwright | ✅ | Screenshots als Zwischenergebnis im Chat |
| blender_run, blender_render | Blender | execute | – | Blender | ✅ | lädt Blender bei Bedarf |
| unreal_project, unreal_scaffold_class, unreal_config | Unreal | read/write | – | – | ✅ | |
| unreal_build | Unreal | execute | – | Engine | ✅ | meldet fehlende Engine ehrlich |
| image_process, ffmpeg | Medien | execute | – | ffmpeg | ✅ | überlappen bewusst (einfach vs. frei) |
| publish_artifact | Ergebnisse | write | – | – | ✅ | Bilder/Videos als Zwischenmeldung |
| Integrationswerkzeuge (MCP/API) | je Integration | je Stufe | je Richtlinie | Integration | ✅ | Journal gegen Doppelausführung |

**Summe:** 54 native Werkzeuge (2 neu), dazu dynamische Integrationswerkzeuge. Ohne automatischen Test: 8 (fail_task,
save_note, git_pull, github_search, github_clone, github_actions, github_create_pr, github_issue).

## Redundanz / Zusammenführung
- `image_process` und `ffmpeg`: bewusst getrennt (einfache, sichere Bildumwandlung vs. freie ffmpeg-Argumente). Kein Verlust bei Beibehaltung.
- `fetch_url` (Webseiten als Text) und `http_request` (API-Antworten roh mit Status/Headern) ergänzen sich.
- `move_file`/`copy_file`, `git_push`/`git_pull`: unterschiedliche Semantik – keine Zusammenführung.

## Sicherheit
- Berechtigungsstufen je Werkzeug; Löschen, Pull Requests und Issues brauchen Freigabe; Integrationen mit Stufen bis „admin“.
- Werkzeugausgaben aus Web/Dateien werden als nicht vertrauenswürdige Daten gekennzeichnet (Prompt-Injection-Schutz).
- **Neu:** Bekannte Secret-Werte und typische Schlüsselformate werden aus Ereignissen, Chat-Meldungen und Worker-Logs entfernt.
- Kindprozesse erben keine Zugangsdaten; Sandbox-Benutzer, wenn verfügbar (auf GitHub-Runnern aktuell Zeitüberschreitung beim Anlegen → Werkzeuge laufen dann als Runner-Benutzer, wird im Log gemeldet).

## Fehlende Werkzeuge – Bewertung
| Bereich | Bewertung |
|---|---|
| PDF/Dokumente, Tabellen, OCR | über `run_python` mit pip-Paketen möglich (pypdf, openpyxl, pytesseract nur mit System-Tesseract). Eigenes Werkzeug lohnt erst mit fester Paketauswahl im Cache. |
| Bildgenerierung/-bearbeitung | braucht Modelle mit `image-generation`; kostenlose Quellen sind unstet (OpenRouter-Bildmodelle, Cloudflare). Offen – erst nach bestätigtem kostenlosen Modell. |
| Audio/Video | ffmpeg vorhanden; Transkription würde ein kostenloses Audio-Modell benötigen – offen. |
| Diagramme | über `run_python` (matplotlib) oder Mermaid-Datei + `preview_web` möglich. |
| Code-Review, Tests, API-Tests | `run_command` (Linter/Tests), **neu `http_request`**, `diff_files`. |
| Docker | auf GitHub-Runnern vorhanden, über `run_command` nutzbar; im Docker-Worker nicht (kein Docker-in-Docker). |
| Datenbanken | Integrationen (PostgreSQL/SQLite/Redis per MCP) mit eigener Instanz. |
