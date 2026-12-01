// Stellt die Firestore-Regeln als Textdatei für den Setup-Assistenten bereit (Kopieren in die Firebase-Konsole).
import fs from 'node:fs/promises';
await fs.copyFile('firestore.rules', 'public/firestore.rules.txt');
