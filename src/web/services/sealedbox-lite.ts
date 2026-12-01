/** Base64-Helfer ohne Krypto-Abhängigkeiten (die Sealed Box selbst wird erst beim Setzen von Secrets geladen). */
export const toBase64 = (bytes: Uint8Array) => { let text = ''; for (const byte of bytes) text += String.fromCharCode(byte); return btoa(text); };
