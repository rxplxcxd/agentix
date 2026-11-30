# Freiraum starten und einrichten (Windows)

## Einmalige Vorbereitung

1. Lade den Projektordner als ZIP aus GitHub herunter und entpacke ihn dauerhaft an einen Ort auf deinem PC.
2. Installiere **Node.js 22 oder neuer** über die offizielle Webseite: <https://nodejs.org/>. Es ist keine Terminal-Eingabe nötig.
3. Doppelklicke im entpackten Ordner auf **`start-freiraum.bat`**. Die Datei startet den lokalen PC-Dienst im Hintergrund und öffnet die veröffentlichte PWA: <https://rxplxcxd.github.io/agentix/>.
4. Öffne **KI einrichten → Diesen PC verbinden**. Lege beim ersten Mal ein Speicherpasswort mit mindestens 12 Zeichen an. Das Passwort bleibt auf diesem PC.
5. Trage API-Keys ausschließlich in der Provider-Maske der App ein. Für jedes Modell musst du beim Anbieter selbst prüfen, ob der verwendete Tarif wirklich kostenlos ist.

> Wenn Windows meldet, dass Port 4318 bereits belegt ist, läuft möglicherweise noch eine ältere PC-Dienst-Version. Schließe deren Fenster einmalig und doppelklicke erneut auf `start-freiraum.bat`. Node- und Worker-Protokolle liegen in `%LOCALAPPDATA%\FreiraumAgent`.

## Anbieter und Modelle

- **OpenRouter, OpenAI, Groq, DeepSeek, Kimi/Moonshot, Together AI, Cerebras und Hugging Face Inference Providers:** eigener API-Key, Modell-ID und je nach API-Protokoll OpenAI-kompatibler Chat-Endpunkt.
- **Google AI Studio / Gemini:** eigener Gemini-Adapter und dynamische Modellliste.
- **Weitere OpenAI-kompatible Anbieter:** in **KI einrichten** „Eigener OpenAI-kompatibler Anbieter“ wählen und Anzeigename, öffentliche HTTPS-API-Basis-URL, Modell-ID und Key eintragen.
- **Ollama:** muss auf demselben PC installiert und gestartet sein. Öffne **Model Hub → Ollama Store**, suche zum Beispiel Qwen, Llama oder GLM, lade die Modellvarianten, prüfe die vom Ollama-Katalog gemeldete Größe und klicke auf **Installieren**. Die App zeigt den realen Downloadfortschritt und wählt das fertige Modell für den Chat aus. Installierte Modelle kannst du laden und testen, stoppen oder löschen.

Die Maske verwendet denselben Ablauf für alle Cloud-Provider. Proprietäre APIs ohne OpenAI-Kompatibilität benötigen einen passenden Adapter. In **Model Hub → Cloud-Modelle** lädst du Modell-IDs vom aktiven Provider; Cloud-Modelle werden beim Anbieter ausgeführt und können nicht durch diese App auf den PC heruntergeladen werden. **Ollama Store** ist der lokale Installationskatalog.

## FREE_ONLY und Kontingentanzeige

Ein Provider bleibt blockiert, bis du in der Maske bestätigst, dass die konkrete Kombination aus Modell und Tarif kostenlos ist. OpenRouter ist zusätzlich auf `:free`-Modelle und `openrouter/free` beschränkt. Die App zählt Modellanfragen und gemeldete Token dieses PC-Dienstes. Wenn ein Provider ein Limit mit HTTP 429 meldet, pausiert die App das betreffende Modell.

Die Anwendung kann kein verbleibendes Kontingent vom Anbieter-Konto abrufen und keine Nutzung außerhalb dieser App sehen. Die Oberfläche zeigt das ausdrücklich als unbekannt und verlinkt für Gemini direkt zu [AI Studio Limits](https://aistudio.google.com/rate-limit). Nach Prüfung kann ein erkannter Limitstatus manuell zurückgesetzt werden. Bei konfiguriertem, aktiviertem und als kostenlos bestätigtem Gemini wird bei Fehlern anderer Modelle automatisch der Gemini-Fallback versucht.

## Laufzeit und Geräte

Der PC muss eingeschaltet und der PC-Dienst muss laufen, solange die App lokale Modelle oder lokale Provider-Keys verwenden soll. **KI einrichten → PC-Dienst stoppen** beendet ihn ohne Terminal. Ein zweites Gerät kann nicht auf `localhost` des PCs zugreifen. GitHub Pages liefert die Benutzeroberfläche aus; es führt keine Modelle, Runner oder stundenlangen Aufgaben im Hintergrund aus.

## Sicherheit

- API-Keys niemals an ChatGPT senden, in GitHub einchecken oder in Screenshots teilen.
- Provider-Keys werden ausschließlich an den lokalen PC-Dienst übertragen und dort mit AES-256-GCM verschlüsselt. Der Entschlüsselungsschlüssel bleibt im Arbeitsspeicher des PC-Dienstes.
- Der PC-Dienst lauscht nur auf `127.0.0.1`; er ist nicht direkt im Internet erreichbar. Die PWA-Origin wird geprüft; Verbindung und Tresorfreigabe erfolgen über die App.
- Eigene Anbieter müssen über eine öffentliche HTTPS-Adresse erreichbar sein. Der Worker blockiert lokale/private Zielnetze und Redirects.
- Das Gemini-Key, das bereits in Chat und Screenshot gepostet wurde, gilt als kompromittiert: widerrufe es in AI Studio und speichere nur ein neu erzeugtes Key in der App.

Mehr zum Implementierungs- und Prüfstatus: [IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md), [PROVIDERS.md](PROVIDERS.md), [REQUIREMENTS.md](REQUIREMENTS.md).
