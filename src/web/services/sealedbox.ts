import nacl from 'tweetnacl';
import { blake2b } from 'blakejs';

/**
 * libsodium-kompatible crypto_box_seal-Implementierung (für GitHub Actions Secrets).
 * Format: ephemeral_pk (32) || crypto_box(m, nonce=blake2b(epk||pk, 24), pk, esk).
 */
export function sealedBox(message: Uint8Array, recipientPublicKey: Uint8Array): Uint8Array {
  if (recipientPublicKey.length !== nacl.box.publicKeyLength) throw new Error('Ungültiger öffentlicher Schlüssel.');
  const ephemeral = nacl.box.keyPair();
  const nonceInput = new Uint8Array(64);
  nonceInput.set(ephemeral.publicKey, 0); nonceInput.set(recipientPublicKey, 32);
  const nonce = blake2b(nonceInput, undefined, nacl.box.nonceLength);
  const boxed = nacl.box(message, nonce, recipientPublicKey, ephemeral.secretKey);
  const out = new Uint8Array(32 + boxed.length);
  out.set(ephemeral.publicKey, 0); out.set(boxed, 32);
  ephemeral.secretKey.fill(0);
  return out;
}

export const toBase64 = (bytes: Uint8Array) => { let text = ''; for (const byte of bytes) text += String.fromCharCode(byte); return btoa(text); };
export const fromBase64 = (text: string) => Uint8Array.from(atob(text), (char) => char.charCodeAt(0));

export function encryptSecretForGitHub(value: string, publicKeyBase64: string) {
  return toBase64(sealedBox(new TextEncoder().encode(value), fromBase64(publicKeyBase64)));
}
