# Sicherheit

| Bereich | Umsetzung | Getestet |
|---|---|---|
| Authentifizierung | Firebase Auth (Google per Pop-up, E-Mail/Passwort) | Browser-E2E (Emulator) |
| Benutzertrennung | Firestore-Regeln: nur `users/{eigene UID}/…`, Allowlist der Sammlungen, alles andere gesperrt | `tests/emulator/firestore.test.ts` |
| Keine Klartext-Schlüssel in Firestore | Regeln lehnen Felder `apiKey`, `token`, `password` ab; Tresor-Dokument nur mit Chiffretext-Feldern | Emulator-Test |
| Tresor | AES-256-GCM, PBKDF2-SHA-256 mit 600 000 Iterationen; Passphrase verlässt das Gerät nie | – |
| Worker-Secrets | GitHub Actions Secrets, im Browser per libsodium-kompatibler Sealed Box verschlüsselt | E2E entschlüsselt mit privatem Testschlüssel und nutzt das Ergebnis echt |
| Worker-Identität | Firebase-Refresh-Token des Nutzers → Worker unterliegt denselben Regeln | Emulator-Test (fremde UID → 403) |
| Prozesse | ohne Shell (`argv`), Timeouts, Ausgabelimits, bereinigte Umgebung ohne Tokens; `sudo/su` gesperrt; optional separater Linux-Benutzer ohne Zugriff auf Secrets und `.git` | `tests/unit/sandbox.test.ts` |
| Dateipfade | nur innerhalb des Arbeitsbereichs, kein `..`, keine Symlink-Flucht, kein direkter `.git`-Zugriff | Unit-Test |
| Archive | Zip-Slip-Schutz, Größen-/Eintrags-/Kompressionsgrenzen, keine Links aus fremden Archiven | Unit-Test |
| Netzwerk | SSRF-Schutz (keine privaten/reservierten Ziele), nur HTTPS für Downloads | Tool-Test |
| Git | Push nur auf `agentix/*`; Checkout ohne persistierte Zugangsdaten | Tool-Test |
| Freigaben | Löschen, Pull Requests, Issues und (außerhalb des Autonom-Modus) Browser-Interaktionen brauchen Zustimmung in der App | Integrationstest |
| Prompt Injection | Werkzeug-/Webinhalte als nicht vertrauenswürdige Daten markiert; Kosten-, Freigabe- und Pfadregeln sind Code, nicht Prompt | – |
| Idempotenz | externe Aktionen über exklusives Ausführungsjournal (keine doppelten Pushes/PRs nach Recovery) | Emulator-Test (Journal) |
| Audit | jede Werkzeugausführung, Freigabe und Kostenblockade als Ereignis gespeichert | Integrationstests |

**Hinweis:** Der GitHub-Token im Tresor sollte als fein granularer Token nur für das Projekt-Repository gelten und ablaufen (Standard 90 Tage). Der Firebase-Refresh-Token im Repository-Secret gewährt Zugriff auf deinen Agentix-Datenbereich – bei Verdacht in der Firebase-Konsole das Passwort ändern (widerruft Tokens) und den Worker neu installieren.

## Drittanbieter-Assets
- Icons `mic`, `wave`, `sparkles`, `compass`, `blocks`, `grid` in `src/web/ui/icons.tsx` stammen aus [Lucide](https://lucide.dev) (ISC-Lizenz, © Lucide Icons and Contributors). Schriftart Playfair Display: SIL Open Font License.
- Markenzeichen in `src/web/ui/brandIcons.ts` stammen aus [Simple Icons](https://simpleicons.org) (CC0-1.0); die Marken gehören ihren Inhabern und dienen nur der Wiedererkennung der Integrationen.
