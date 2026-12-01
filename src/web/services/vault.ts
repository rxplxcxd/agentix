/**
 * Ende-zu-Ende-verschlüsselter Schlüsseltresor im Browser.
 * PBKDF2-SHA-256 (600 000 Iterationen) → AES-256-GCM. Die Passphrase verlässt das Gerät nie;
 * gespeichert (lokal oder in Firestore) wird nur der Chiffretext.
 */
export interface VaultBlob { version: 1; kdf: 'PBKDF2-SHA256'; iterations: number; salt: string; iv: string; data: string; updatedAt: string }
export type VaultSecrets = Record<string, string>;

const enc = new TextEncoder(); const dec = new TextDecoder();
const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const unb64 = (text: string) => Uint8Array.from(atob(text), (char) => char.charCodeAt(0));

async function deriveKey(passphrase: string, salt: Uint8Array, iterations: number) {
  const base = await crypto.subtle.importKey('raw', enc.encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: salt as BufferSource, iterations }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

export async function sealVault(secrets: VaultSecrets, passphrase: string, iterations = 600_000): Promise<VaultBlob> {
  if (passphrase.length < 10) throw new Error('Die Tresor-Passphrase braucht mindestens 10 Zeichen.');
  const salt = crypto.getRandomValues(new Uint8Array(16)); const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(passphrase, salt, iterations);
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(secrets))));
  return { version: 1, kdf: 'PBKDF2-SHA256', iterations, salt: b64(salt), iv: b64(iv), data: b64(data), updatedAt: new Date().toISOString() };
}

export async function openVault(blob: VaultBlob, passphrase: string): Promise<VaultSecrets> {
  const key = await deriveKey(passphrase, unb64(blob.salt), blob.iterations);
  try {
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(blob.iv) as BufferSource }, key, unb64(blob.data) as BufferSource);
    return JSON.parse(dec.decode(plain));
  } catch { throw new Error('Passphrase falsch – der Tresor konnte nicht entschlüsselt werden.'); }
}

/** Zeigt nur Anfang und Ende eines Schlüssels. */
export function maskSecret(value: string | undefined) { if (!value) return '–'; return value.length <= 10 ? '••••' : `${value.slice(0, 4)}…${value.slice(-4)}`; }
