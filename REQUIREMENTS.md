# Was für Freiraum benötigt wird

## Bereits erledigt

- GitHub-Repository: [`rxplxcxd/agentix`](https://github.com/rxplxcxd/agentix).
- GitHub Pages ist auf **GitHub Actions** gestellt.
- PWA ist online: [https://rxplxcxd.github.io/agentix/](https://rxplxcxd.github.io/agentix/).
- Firebase-Web-App-Konfiguration ist für den Client-Build eingetragen. Sie ist öffentlich sichtbare Firebase-Client-Konfiguration, kein Admin-Schlüssel.
- Playfair-Display-Schrift wurde eingebaut und ausgerollt.

## Wichtig: Es gibt zwei grundsätzlich verschiedene Betriebsarten

### A. Ohne laufende Cloud-Kosten: Ausführung auf deinem PC

Die Website kann von GitHub Pages kommen, aber dein PC ist der Rechner, auf dem die KI und die Programme laufen. Der PC muss eingeschaltet und die Runtime gestartet sein. Ein lokales Modell wie Ollama braucht zusätzlich Speicherplatz und passende Hardware. Agentenaufgaben können nur so lange arbeiten, wie der PC und die Runtime laufen.

Diese Variante eignet sich für lokale Modelle, private API-Keys sowie Programme wie Python, Git und Blender. Für Unreal Engine müssen Unreal selbst, Speicher und Hardware auf dem PC installiert sein. Von einem anderen Gerät aus ist dein PC nicht erreichbar, solange du keinen sicheren Fernzugriff einrichtest.

### B. Cloud-Ausführung von jedem Gerät

Dann müssen Keys und Aufgaben an einen privaten Server gesendet werden. GitHub Pages allein kann das nicht. Firebase Cloud Functions benötigen laut aktueller Firebase-Dokumentation den Blaze-Tarif mit verknüpftem Billingkonto; es gibt kostenlose Kontingente, aber keine absolute Garantie, dass nie Kosten entstehen. Lange Agentenläufe und Software-Runner können diese Kontingente überschreiten.

Cloud-Runner können Python und manche headless Tools ausführen. Sie bieten nicht automatisch deinen Windows-Desktop, installierte Unreal Engine oder GPU/VRAM. Für Unreal oder echte Software-Desktop-Automation braucht es wahrscheinlich einen Windows-Rechner oder bezahlte, passende Cloud-Hardware.

## Zugangsdaten und Einrichtung, die für die Cloud-Variante nötig wären

Diese Informationen niemals an ChatGPT schicken. Im aktuellen PC-Modus gibst du Provider-Keys im App-Formular ein, nachdem der PC-Dienst verbunden ist. Die gewünschte Cloud-Maske ist noch nicht bereitgestellt. Dafür wären einmalig folgende Kontozugriffe nötig:

1. **Firebase:** Im Projekt `my-own-ai-agent-e5c05` Google Auth, Firestore und die Regeln aus `firestore.rules` aktivieren/veröffentlichen.
2. **Google Cloud Billing:** Für Functions/Cloud Run Billing aktivieren und Budgetalarme setzen. Firebase weist darauf hin, dass ein Billingkonto das Projekt auf Blaze umstellt. Erst nach dieser Entscheidung sollte die Cloud-Ausführung bereitgestellt werden.
3. **Cloud-Deploy-Berechtigung:** Ein Google Cloud Service Account mit minimal nötigen Deploy-Rechten. Der private JSON-Key wird von dir selbst als GitHub Actions Secret oder über eine sicherere OIDC-Verbindung eingerichtet; niemals als Datei in Git einchecken.
4. **KI-Provider:** Mindestens einen eigenen Provider-API-Key erzeugen, zum Beispiel Gemini oder einen anderen Adapter. Den Key anschließend in der App eintragen. Das Gratis-Kontingent und die Nutzungskonditionen direkt beim Provider prüfen.
5. **Google Domains:** `rxplxcxd.github.io` in Firebase Authentication als autorisierte Domain eintragen.
6. **Software-Runner je nach gewünschter Arbeit:** Python, Git, Blender und/oder Unreal Engine. Konten, Lizenzbedingungen und Hardware hängen von der jeweiligen Software und dem Runner ab.

Der bestehende GitHub-/Pages-Zugang und die Firebase-Webkonfiguration reichen noch nicht aus, um eine sichere Cloud-Task-Engine bereitzustellen. Es fehlen Cloud-Backend und Runner. Derzeitige Provider-Keys werden lokal im PC-Dienst verschlüsselt; die App speichert sie noch nicht in einem Cloud-Vault.

## Was du nicht schicken sollst

- Keine Provider-API-Keys, Firebase-Admin-/Service-Account-JSONs, GitHub-PATs, Passwörter oder Pairing-Codes im Chat.
- Öffentliche Firebase-Web-App-Konfiguration ist kein Admin-Zugriff. Admin- und Provider-Geheimnisse bleiben privat.

Die konkreten Grenzen und Prüfergebnisse stehen in [IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md). Die aktuelle Bedienung des lokalen Modus steht in [START_HERE.md](START_HERE.md).
