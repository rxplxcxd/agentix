/** Hilfen für Tests gegen den lokalen Firebase-Emulator (Projekt demo-agentix, keine echten Daten). */
import { decodeFields, encodeFields } from '../../runner/store/firestoreRest';

export const PROJECT = 'demo-agentix';
export const AUTH_HOST = '127.0.0.1:9099';
export const FS_HOST = '127.0.0.1:8080';
export const API_KEY = 'fake-api-key';
const DOCS = `http://${FS_HOST}/v1/projects/${PROJECT}/databases/(default)/documents`;

export async function resetEmulators() {
  await fetch(`http://${FS_HOST}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' });
  await fetch(`http://${AUTH_HOST}/emulator/v1/projects/${PROJECT}/accounts`, { method: 'DELETE' });
}

export async function emulatorAvailable() {
  try { await fetch(`http://${FS_HOST}/`); await fetch(`http://${AUTH_HOST}/`); return true; } catch { return false; }
}

export async function signUp(email: string, password = 'test-passwort-123') {
  const response = await fetch(`http://${AUTH_HOST}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=${API_KEY}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password, returnSecureToken: true }) });
  const data = await response.json();
  if (!response.ok) throw new Error(JSON.stringify(data));
  return { idToken: data.idToken as string, refreshToken: data.refreshToken as string, uid: data.localId as string };
}

export async function fsSet(path: string, data: Record<string, unknown>, idToken: string | null) {
  const response = await fetch(`${DOCS}/${path}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}) }, body: JSON.stringify({ fields: encodeFields(data) }) });
  return { status: response.status, body: await response.json().catch(() => ({})) };
}
export async function fsGet(path: string, idToken: string | null) {
  const response = await fetch(`${DOCS}/${path}`, { headers: idToken ? { Authorization: `Bearer ${idToken}` } : {} });
  const body = await response.json().catch(() => ({}));
  return { status: response.status, data: response.ok ? decodeFields(body.fields ?? {}) : null };
}
/** Admin-Lesezugriff (umgeht Regeln) für Testprüfungen. */
export async function adminQuery(parent: string, collectionId: string) {
  const response = await fetch(`${DOCS}/${parent}:runQuery`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner' }, body: JSON.stringify({ structuredQuery: { from: [{ collectionId }] } }) });
  const rows = await response.json();
  return (rows as Array<{ document?: { fields: Record<string, unknown> } }>).filter((row) => row.document).map((row) => decodeFields(row.document!.fields));
}
export async function adminGet(path: string) {
  const response = await fetch(`${DOCS}/${path}`, { headers: { Authorization: 'Bearer owner' } });
  if (!response.ok) return null;
  return decodeFields((await response.json()).fields ?? {});
}
export async function adminSet(path: string, data: Record<string, unknown>) {
  await fetch(`${DOCS}/${path}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner' }, body: JSON.stringify({ fields: encodeFields(data) }) });
}
