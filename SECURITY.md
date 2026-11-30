# Sicherheit

- Firestore-Daten sind unter `/users/{uid}/...` gespeichert und durch UID-Regeln voneinander getrennt. Niemals Rules mit öffentlichem Lesen/Schreiben deployen.
- Provider-API-Keys werden über die App-Maske an den explizit lokalen PC-Dienst übertragen, dort mit AES-256-GCM verschlüsselt gespeichert und nur im Speicher des Dienstprozesses entschlüsselt. Das lokale Speicherpasswort wird in der PWA eingegeben, nicht im Terminal.
- Das kurzlebige Sitzungs-Pairing-Token liegt nur im `sessionStorage` der aktuellen Browser-Sitzung. Es wird vom PC-Dienst nur an die zugelassene PWA-Origin ausgegeben und ist ein lokales Zugriffstoken: teile es nicht und gib nur die Origin deiner eigenen PWA frei.
- Der PC-Dienst lauscht ausschließlich auf `127.0.0.1`. API-Keys werden nicht in Firebase oder im öffentlichen GitHub-Repository gespeichert. Eigene Endpunkte benötigen HTTPS; private Zielnetze und Redirects werden blockiert.
- Cloud-Anfragen werden nur mit der expliziten `FREE_ONLY` Freigabe des jeweiligen Providers zugelassen. Das ist kein Tarifnachweis: prüfe die tatsächlichen Kosten und Limits selbst. Die App misst nur ihre eigenen Anfragen, kann kein providerweites Restkontingent einsehen und pausiert bei gemeldetem HTTP 429.
- KI-generierte Schreibaktionen in Projekten und Aufgaben benötigen jeweils eine Bestätigung.
- Agentenwerkzeuge können nur auf Daten innerhalb des Workspace zugreifen. Es gibt kein generisches Terminal und keinen Zugriff auf Computerdateien.
- Firestore-Konfiguration und API-Keys nicht in Issues, Chats oder Screenshots posten.
- Importierte Workspace-Dateien werden als JSON validiert, aber es gibt derzeit keinen verschlüsselten Backup-Mechanismus.
- Neue Nutzer erhalten eigene UID-Namespaces. Geteilte Projekte oder Rollen sind noch nicht implementiert.
