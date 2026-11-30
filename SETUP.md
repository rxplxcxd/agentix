# SETUP · Konten und Grundkonfiguration

## Minimale Einrichtung für lokale Nutzung

1. Node.js 22 installieren: [nodejs.org](https://nodejs.org/).
2. Im Projektordner `start-freiraum.bat` ausführen. `index.html` nicht per Doppelklick öffnen.
3. Für KI-Anfragen zusätzlich `start-worker.bat` in einem zweiten Fenster starten und den Pairing-Code unter **Provider** eingeben.
4. Provider-Key und exakte Modell-ID im Formular unter **Provider** selbst eintragen. Schlüssel nicht an ChatGPT senden.

Für rein lokale Nutzung ist weder GitHub noch Firebase erforderlich. Ohne Key funktioniert die Datenverwaltung, aber keine Modellanfrage.

## Optionale Anmeldung und Cloud-Synchronisierung

1. Ein Firebase-Projekt in der [Firebase Console](https://console.firebase.google.com/) anlegen und im **Spark**-Tarif lassen. Keine Abrechnung verknüpfen.
2. Eine Web-App im Firebase-Projekt registrieren und die Firebase-Webkonfiguration notieren.
3. Unter **Authentication → Sign-in method** Google aktivieren.
4. Unter **Authentication → Settings → Authorized domains** die lokale Domain `localhost` und später `DEINNAME.github.io` freischalten.
5. Cloud Firestore anlegen. Die Datei `firestore.rules` in der Firebase Console unter **Firestore → Rules** veröffentlichen. Standardregeln sind absichtlich geschlossen.
6. Die bereitgestellte Firebase-Webkonfiguration ist bereits im Pages-Workflow enthalten. Bei einer späteren Firebase-Projektänderung aktualisierst du die Werte in `.github/workflows/pages.yml`.
7. Erst nach korrektem Auth- und Rules-Setup Google-Anmeldung in der App nutzen.

Firebase-Webkonfiguration enthält keine Admin-Geheimnisse. Verwende niemals einen Service-Account-Schlüssel in der Website oder im Repository.

## Setup-Status

Die App prüft beim Start lokal, ob die Firebase-Webkonfiguration vorhanden ist. Sie kann nicht sicher prüfen, ob Google als Provider freigeschaltet oder Firestore-Regeln veröffentlicht sind; diese Prüfungen erfolgen erst über einen tatsächlichen Login-/Synchronisationsversuch. Exakte KI-Restkontingente sind über diese Client-App nicht verfügbar und werden nicht geschätzt.
