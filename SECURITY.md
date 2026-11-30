# Sicherheit

- Firestore-Daten sind unter `/users/{uid}/...` gespeichert und durch UID-Regeln voneinander getrennt. Niemals Rules mit öffentlichem Lesen/Schreiben deployen.
- Provider-API-Keys werden an den explizit lokal gekoppelten Worker übertragen, dort mit AES-256-GCM verschlüsselt gespeichert und nur im Speicher des Worker-Prozesses entschlüsselt. Das Worker-Speicherpasswort wird beim Start im Terminal abgefragt.
- Das Pairing-Token liegt nur im `sessionStorage` der aktuellen Browser-Sitzung. Es ist ein lokales Zugriffstoken: teile es nicht und gib im Worker nur die Origin deiner eigenen PWA frei.
- Cloud-Anfragen werden nur mit der expliziten `FREE_ONLY` Freigabe des jeweiligen Providers zugelassen. Das ist kein Tarifnachweis: halte Billing aus oder setze Limits beim Anbieter und prüfe die aktuellen Kosten selbst.
- KI-generierte Schreibaktionen in Projekten und Aufgaben benötigen jeweils eine Bestätigung.
- Agentenwerkzeuge können nur auf Daten innerhalb des Workspace zugreifen. Es gibt kein generisches Terminal und keinen Zugriff auf Computerdateien.
- Firestore-Konfiguration und API-Keys nicht in Issues, Chats oder Screenshots posten.
- Importierte Workspace-Dateien werden als JSON validiert, aber es gibt derzeit keinen verschlüsselten Backup-Mechanismus.
- Neue Nutzer erhalten eigene UID-Namespaces. Geteilte Projekte oder Rollen sind noch nicht implementiert.
