# Freiraum einrichten

## GitHub-PWA mit deinem PC verbinden

1. Installiere einmalig **Node.js 22 oder neuer** von [nodejs.org](https://nodejs.org/).
2. Lade das ZIP aus dem Repository herunter und entpacke den **gesamten** Ordner dauerhaft. Starte keine `.bat` direkt aus dem ZIP-Fenster.
3. Doppelklicke im entpackten Ordner auf `start-freiraum.bat`. `start-worker.bat` ist ein zweiter Name für denselben Startvorgang. Der PC-Dienst wird im Hintergrund gestartet und die GitHub-PWA geöffnet.
4. In der PWA öffne **KI einrichten** und klicke auf **Diesen PC verbinden**. Richte danach beim ersten Start ein Speicherpasswort mit mindestens 12 Zeichen ein.
5. Erlaube bei einer Browserabfrage den lokalen Netzwerkzugriff für `rxplxcxd.github.io`. Wenn der PC als offline angezeigt wird: Website-Einstellungen im Browser öffnen, lokalen Netzwerkzugriff erlauben, zur App zurückkehren und **Verbindung erneut prüfen** drücken.
6. Provider-Keys werden direkt im Formular **Provider verbinden** eingetragen. Sie werden auf diesem PC verschlüsselt gespeichert. Schlüssel nicht in Chat, Screenshots, GitHub oder Projektdateien einfügen.

Du brauchst kein Terminal, keinen Firebase-Login und keine Firebase-Einrichtung, um einen lokalen Provider oder Ollama zu verwenden. Der PC muss während der KI-Nutzung eingeschaltet bleiben. Auf jedem weiteren Gerät, das KI-Aufrufe ausführen soll, muss dessen eigener PC-Dienst laufen. Eine GitHub Page kann nicht auf den localhost eines anderen Geräts zugreifen.

## KI-Anbieter und lokale Modelle

- **OpenRouter, OpenAI, Groq, DeepSeek, Kimi/Moonshot, Together AI, Cerebras und Hugging Face Inference Providers:** Anbieter auswählen, Modell-ID laden oder eingeben und API-Key hinterlegen.
- **Google AI Studio / Gemini:** eigener API-Key und dynamische Modellliste.
- **Eigene Provider:** öffentliche HTTPS-Basis-URL hinzufügen, sofern sie den OpenAI Chat Completions-Endpunkt unterstützen.
- **Ollama:** Ollama auf demselben PC installieren und starten. Danach in **Model Hub → Ollama Store** suchen, eine Variante wählen und installieren.

Cloud-Modelle laufen beim jeweiligen Provider und lassen sich nicht lokal herunterladen. Cloud-Kosten und verbleibendes Free-Tier kann die App nicht unabhängig beim Provider verifizieren. `FREE_ONLY` verwendet nur Provider/Modelle, die ausdrücklich als kostenlos bestätigt wurden; bei Unsicherheit nicht freigeben.

## Google-Anmeldung und Cloud-Synchronisierung (optional)

Firebase wird nur gebraucht, wenn du Google-Login oder Cloud-Synchronisierung möchtest. Die lokale PWA und lokale Provider funktionieren auch ohne diese Dienste.

1. In Firebase Authentication Google als Anmeldeanbieter aktivieren und `rxplxcxd.github.io` zu den autorisierten Domains hinzufügen.
2. Cloud Firestore aktivieren und die Regeln aus `firestore.rules` veröffentlichen.
3. GitHub-Actions erneut ausführen, falls die Firebase-Konfiguration im Pages-Build geändert wurde.

Keine Abrechnung verknüpfen, wenn du Firebase ohne Billing nutzen willst. Firebase-Webkonfiguration ist für eine Web-App sichtbar und ersetzt keine Datenbank-Sicherheitsregeln. Realtime Database wird von dieser Version nicht verwendet.

## Daten und Protokolle

Provider-Schlüssel und Worker-Protokolle liegen lokal unter `%LOCALAPPDATA%\FreiraumAgent`. Die Modellgewichte liegen am von Ollama konfigurierten Speicherort. Die PWA selbst wird von GitHub Pages ausgeliefert; sie führt ohne laufenden Worker weder lokale Modelle noch Agenten aus.
