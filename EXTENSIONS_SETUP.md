# Erweiterungen: Web-Push, GitHub App, Desktop-Steuerung (Version 2.9.0, 02.12.2026)

In der App: **Einstellungen → Erweiterungen**. Dort steht jede Checkliste mit Status, Links und Aktionen.

Testebenen: **L** = lokal gegen Ersatzserver (echte Kryptografie, echter Worker-Prozess), **E** = Browser-E2E mit Firebase-Emulator, **O** = CI auf echtem GitHub-Runner, **P** = produktiv mit deinem Konto (noch offen, braucht deine Schritte unten).

## 1. Web-Push
**Architektur:** Kein Server, keine Cloud Functions (die bräuchten den kostenpflichtigen Blaze-Tarif). Der Cloud-Worker sendet bei Abschluss, Freigabebedarf, Fehler und Pause über **Firebase Cloud Messaging HTTP v1** (kostenlos). Der Service Worker der App zeigt die Nachricht auch bei geschlossener App und öffnet beim Antippen den passenden Chat (nur eigene Adressen).

| Teil | Stand |
|---|---|
| Versand im Worker (Service-Account-JWT → Token nur mit Scope `firebase.messaging` → FCM), abgemeldete Geräte werden entfernt, Ereignisse abschaltbar | ✅ L (unit + Worker-Prozess) |
| Service Worker: Anzeige, Klick öffnet Chat | ✅ umgesetzt; Anzeige auf echten Geräten erst P |
| Browser: Berechtigung, FCM-Gerätetoken, Ablage in `meta/push` | ✅ umgesetzt; FCM-Registrierung aus dem Browser erlaubt (CORS in CI gemessen); echtes Token erst P (braucht VAPID-Schlüssel) |
| Service-Account-Upload nur als verschlüsseltes Actions-Secret (nicht Tresor, nicht Firestore), Prüfung auf richtiges Projekt | ✅ E (Workflow wird um den Secret-Namen ergänzt) |
| Ende-zu-Ende-Test aus der App (Worker-Aufgabe `push-test`) | ✅ umgesetzt; Ergebnis erst P |

**Plattformen:** Android/Chrome, Desktop-Browser: ja. iPhone/iPad: nur als Home-Bildschirm-App ab iOS 16.4.

## 2. GitHub App
**Architektur:** GitHub-Manifest-Ablauf. Ein Klick öffnet GitHub mit vorausgefüllter App: Rechte **Contents, Pull requests, Issues (schreiben), Metadata (lesen)**, keine Webhooks. GitHub leitet mit einem einmaligen Code zurück. Agentix tauscht ihn erst, wenn der Tresor entsperrt ist, und legt App-ID und privaten Schlüssel ausschließlich als Actions-Secrets ab. Der Worker erzeugt je Auftrag ein Installations-Token nur für das eine Repository (1 h gültig, nach 45 min erneuert, aus Logs entfernt).

| Teil | Stand |
|---|---|
| Worker: App-JWT, Installations-Token mit minimalen Rechten, Nutzung beim Klonen/Push fremder Repositories, Erneuerung | ✅ L (Signatur kryptografisch geprüft, echter Worker-Prozess) |
| App: Manifest, Rücksprung, Code-Tausch nach Entsperren, Secrets + Workflow, Installation | ✅ E (GitHub-Antworten simuliert) |
| Browser-Aufruf von `api.github.com/app-manifests/…/conversions` (CORS) | ✅ O: in der CI gemessen, erlaubt (`Access-Control-Allow-Origin: *`) |
| Echte App bei GitHub | erst P (dein Klick) |

Dein persönlicher Token bleibt nur noch für die Worker-Verwaltung im Worker-Repository nötig (Worker starten, Secrets setzen). Diese Aktionen brauchen Rechte im Worker-Repository; eine App ohne Server kann im Browser keine Tokens erzeugen.

## 3. Desktop-Steuerung
**Architektur:** `runner/desktop.ts` mit austauschbarem `DesktopBackend` (Bildschirmfoto, Maus, Tastatur, Programme). Umgesetzt ist **Xvfb + xdotool + ImageMagick**: ein virtueller Linux-Bildschirm, isoliert und kostenlos auf GitHub-Runnern. Eingaben sind auf den Bildschirm begrenzt, es gibt keine Shell, Tasten werden geprüft. Windows/macOS: Schnittstelle vorbereitet, nicht umgesetzt. Erkennung, Registrierung beim Worker-Start (`capabilities.desktop`), Worker-Aufgabe `desktop-probe` mit echtem Bildschirmfoto und Klick, Status und Umgebungsvergleich in der App.

| Teil | Stand |
|---|---|
| Erkennung + ehrliche Fehlliste, Eingabeschutz | ✅ L |
| Echter virtueller Bildschirm, Bildschirmfoto, Klick | ✅ O: auf GitHub-Ubuntu-Runner nachgewiesen (Xvfb, xdotool, ImageMagick; 4 CPU, 16 GB, keine GPU) |
| Agentenwerkzeuge (Bildschirm → Vision-Modell → Aktion) | ⏳ vorbereitet: erst freischalten, wenn Praxistest grün **und** ein kostenloses Vision-Modell aktiv ist |
| Blender | ✅ im Worker per Download (CPU-Rendering) |
| Unreal Engine, GPU | ⛔ nicht auf kostenlosen Runnern (≈ 100 GB, GPU) – als nicht verfügbar gekennzeichnet |

Umgebungen (Stand der Prüfung): GitHub Actions (kostenlos, je Lauf neu, keine GPU), Codespaces (kostenloses Stundenkontingent, nicht dauerhaft), Hugging Face Spaces (CPU kostenlos, schläft), Oracle Always Free (**Kreditkarte zur Verifizierung** → nur mit deiner ausdrücklichen Entscheidung), GPU-Maschinen (UNKNOWN, kein dauerhaft kostenloses Angebot bekannt). Dein eigener Rechner wird nicht vorausgesetzt.
