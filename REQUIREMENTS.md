# Was Freiraum benötigt

## Gewählte Betriebsart

**Ohne Backend-Billing – der PC muss laufen.** GitHub Pages hostet die PWA kostenlos. Die Modelle und Provider-Schlüssel werden vom lokalen Windows-PC-Dienst verwendet. Der PC muss während einer Anfrage eingeschaltet sein; die PWA kann von einem anderen Gerät nicht auf `localhost` des PCs zugreifen.

## Einmalig auf dem Windows-PC

1. Node.js 22 oder neuer installieren: <https://nodejs.org/>.
2. Das öffentliche Repository als ZIP herunterladen und entpacken.
3. `start-freiraum.bat` doppelklicken. Das Programm startet den lokalen Dienst verborgen und öffnet die Pages-PWA.
4. Auf der Seite **KI einrichten → Diesen PC verbinden** wählen und das lokale Speicherpasswort in der Maske festlegen.
5. API-Keys im Providerformular eingeben. Keys niemals in diesen Chat, in Screenshots oder GitHub schreiben.

Details: [START_HERE.md](START_HERE.md).

## Provider- und Modellzugänge (optional)

Unterstützt sind Google AI Studio/Gemini, OpenAI, OpenRouter, Groq, DeepSeek, Kimi/Moonshot, Together AI, Cerebras, Hugging Face Inference Providers und eigene OpenAI-kompatible HTTPS-Endpunkte. Jeder Cloud-Provider benötigt seinen eigenen Schlüssel und eine tatsächliche Modell-ID. Provider, API-Key und Modell werden separat gespeichert.

Vor der App-Bestätigung prüfe direkt beim Anbieter:

- Ob genau dein Modell für dein Konto kostenlos ist.
- Ob ein Abrechnungsprofil verknüpft ist.
- Welches RPM-/TPM-/Tageslimit für dein Projekt gilt.
- Ob kostenloses Kontingent für API-Aufrufe und nicht nur für die Anbieter-Webseite gilt.

Die App startet Cloud-Anfragen erst nach deiner Free-Only-Bestätigung. Für OpenRouter begrenzt sie den Inferenzaufruf zusätzlich auf IDs mit `:free` und `openrouter/free`. Bei Gemini wird auf HTTP 429 ein Limitstatus gesetzt und das Modell pausiert. Die App kann Anbieter-Restkontingente oder Nutzung außerhalb dieser Installation nicht sehen; daher gibt es keine garantierte Restmenge oder automatische Kostenberechnung. Gemini-Fallback wird nur mit aktivierter, als kostenlos bestätigter Gemini-Konfiguration verwendet.

**Wichtig zum geteilten Gemini-Key:** Das im Chat und Screenshot gepostete Key muss in Google AI Studio widerrufen werden. Erzeuge ein neues Key und gib dieses ausschließlich in der App-Maske ein. Es wird nicht ins Repository übernommen.

## Lokale Modelle

Für lokale Modelle Ollama Desktop auf demselben PC installieren und starten. Im Model Hub eine konkrete Modell-ID aus der Ollama Library auswählen, herunterladen und testen. Downloads benötigen entsprechend Speicherplatz und unterstützte Hardware. Hugging Face-Suche dient aktuell zur Modellentdeckung; ein beliebiges Hugging Face-Repo wird nicht automatisch installiert.

## Firebase (optional)

Firebase wird nur für Google-Anmeldung und Workspace-Synchronisierung verwendet, nicht für KI-Aufrufe oder Provider-Schlüssel. Für diesen optionalen Sync:

1. Google Authentication im vorhandenen Firebase-Projekt aktivieren.
2. Cloud Firestore anlegen und die Regeln aus `firestore.rules` veröffentlichen.
3. `rxplxcxd.github.io` als autorisierte Auth-Domain eintragen.

Realtime Database wird derzeit nicht verwendet. Firebase-Admin-/Service-Account-Schlüssel gehören niemals in Pages oder GitHub.

## Noch nicht enthalten

Die PWA und der aktuelle lokale Agentenlauf sind keine autonome Dauer-Engine. Es fehlen persistente Continuous Task Execution, Queue/Recovery bei Browser- oder PC-Abbruch, Teamrollen, und Runner für Python, Blender, Unreal Engine und GitHub. Installiere diese Programme nicht in der Erwartung, dass sie bereits von der App gesteuert werden.

## Wenn du später Cloud-Ausführung ohne eingeschalteten PC möchtest

Dann ist ein dauerhaft erreichbares Backend mit Aufgaben-Queue erforderlich. GitHub Pages allein kann das nicht. Firebase Cloud Functions/Cloud Run benötigen ein verknüpftes Billingkonto; ein kostenloses Kontingent ist keine Garantie gegen Kosten. Diese Cloud-Variante ist derzeit nicht gewählt.

## Was du nicht schicken sollst

- Keine Provider-API-Keys, Firebase-Admin-/Service-Account-JSONs, GitHub-PATs, Passwörter oder Worker-Tokens im Chat.
- Die Firebase-Web-Clientkonfiguration ist public by design; sie verleiht keine Admin-Rechte. Schütze Firestore mit Authentifizierung und Security Rules.

Implementierungsstatus: [IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md). Providerdetails: [PROVIDERS.md](PROVIDERS.md).
