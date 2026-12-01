# Verteilung: App Store, Play Store, itch.io, Desktop

Agentix ist eine PWA. Alle Varianten laden dieselbe gehostete App (`https://rxplxcxd.github.io/agentix/`) und sind damit
immer aktuell – Anmeldung, Daten und Worker sind identisch. Gebaut wird kostenlos mit GitHub Actions:
**Actions → „Native Apps (Android, Desktop, Web-Paket)“ → Run workflow**. Die Ergebnisse hängen als Artefakte am Lauf.

| Ziel | Ergebnis | Kosten | Was du entscheiden/tun musst |
|---|---|---|---|
| **iPhone/iPad ohne Store** | „Zum Home-Bildschirm“ in Safari | kostenlos | nichts – funktioniert heute |
| **Android ohne Store** | `agentix-android-apk` (Debug-APK zum Installieren) | kostenlos | auf dem Gerät „Unbekannte Apps installieren“ erlauben |
| **Google Play** | signiertes App-Bundle | einmalig 25 US$ (Play-Konsole) | Konto anlegen, Signaturschlüssel erzeugen – **deine Entscheidung (Kosten, Konto)** |
| **Apple App Store** | Xcode-Projekt (`npx cap add ios` auf einem Mac) | 99 US$/Jahr (Apple Developer Program) | Konto, Mac mit Xcode; Apple lehnt reine Web-Hüllen teils ab (Richtlinie 4.2) – **deine Entscheidung** |
| **Windows / macOS / Linux** | `agentix-desktop-*` (MSI/EXE, DMG, DEB/AppImage) | kostenlos | Installer sind unsigniert: Windows SmartScreen bzw. macOS Gatekeeper warnen beim ersten Start |
| **itch.io / eigener Webspace** | `agentix-web-zip` (relative Pfade) | kostenlos | Bei itch „HTML“-Projekt anlegen, ZIP hochladen; die itch-Domain in Firebase unter Authentication → Settings → Autorisierte Domains eintragen |

## Anmeldung in den Hüllen
- E-Mail/Passwort funktioniert überall.
- Google blockiert Anmeldungen in eingebetteten WebViews teilweise (Android). Die App zeigt dann einen Hinweis; Abhilfe:
  einmal im Browser mit „Passwort vergessen“ ein Passwort für das Google-Konto setzen und in der App mit E-Mail anmelden.
- Für neue Domains (itch.io, eigener Webspace) muss die Domain in Firebase autorisiert und – für den Google-Login über die
  Weiterleitung – die Weiterleitungs-URI `https://<domain>/<pfad>/` im OAuth-Client eingetragen werden (siehe SETUP.md 8b).

## Für andere Nutzer
Jede Person meldet sich mit eigenem Konto an; Daten liegen getrennt unter `users/{uid}` (Firestore-Regeln). Worker laufen im
**eigenen** GitHub-Konto der Person (kostenlose Actions-Minuten) und optional auf eigenem PC, Server oder Hugging Face Space.
Die gemeinsame Firebase-Spark-Instanz hat Tageskontingente (50 000 Lese-, 20 000 Schreibvorgänge); bei vielen aktiven Nutzern
sollte das Projekt beobachtet werden (Firebase-Konsole → Nutzung). Ein Wechsel in einen kostenpflichtigen Tarif erfolgt nie
automatisch.
