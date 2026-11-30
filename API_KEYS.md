# Zugangsdaten und Konfiguration

## Modellanbieter

Lege den API-Key beim gewünschten Anbieter an und trage ihn direkt in der App unter **Provider → Provider hinzufügen oder aktualisieren** ein. Der Key wird nur zum gekoppelten Local Worker auf demselben PC gesendet, dort AES-256-GCM-verschlüsselt abgelegt und nicht wieder an die PWA ausgegeben. Schlüssel niemals an ChatGPT schicken.

Aktuell unterstützte Provider-Endpunkte: Gemini, OpenRouter, Groq, DeepSeek, Together AI, Cerebras und Hugging Face Inference Providers. Vor Cloud-Nutzung muss beim jeweiligen Anbieter das aktuelle kostenlose Kontingent für genau dieses Modell geprüft werden. Das gesetzte `FREE_ONLY` bestätigt nur deine bewusste Freigabe und kann Anbieter-Tarife, Limits oder spätere Billing-Änderungen nicht absichern.

## Firebase-Webkonfiguration

Werte: API Key, Auth Domain, Project ID, App ID, Messaging Sender ID. Das sind öffentliche Client-Konfigurationsdaten, keine privilegierten Zugangsdaten. Für dieses Projekt liegen sie in der Actions-Build-Konfiguration und in der lokalen, ignorierten `.env.local`. Firestore Rules und Authentication begrenzen den Zugriff.

## Nie hier speichern

Keine Firebase Admin SDK JSON, Google OAuth Client Secret, GitHub PAT oder andere Service-Secrets in `VITE_*`, HTML, JavaScript, GitHub Actions oder ein öffentliches Repository einfügen. Die `VITE_FIREBASE_*`-Werte sind lediglich Firebase-Webkonfiguration und kein Ersatz für Provider-Schlüssel. Für diese Version werden keine privilegierten GitHub- oder Firebase-Service-Secrets benötigt.
