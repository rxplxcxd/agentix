/**
 * Web-Push im Browser: Berechtigung, Geräte-Registrierung bei Firebase Cloud Messaging und Ablage des Geräte-Tokens
 * in users/{uid}/meta/push. Gesendet wird vom Cloud-Worker (runner/push.ts) – ohne kostenpflichtige Server.
 */
import { db, effectiveSettings, saveSettings } from '../state';
import { firebaseConfig, loadFirebase } from './firebase';
import { addWorkerSecret, dispatchWorkerTask } from './runs';

export interface PushStatus {
  supported: boolean; reason: string | null; standalone: boolean; ios: boolean;
  permission: NotificationPermission | 'unsupported'; vapidKey: boolean; serviceAccount: boolean; worker: boolean;
}

const isIos = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = () => matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;

export function pushStatus(): PushStatus {
  const settings = effectiveSettings.value;
  const base = { standalone: isStandalone(), ios: isIos(), vapidKey: Boolean(settings.push?.vapidKey), serviceAccount: Boolean(settings.push?.serviceAccount), worker: Boolean(settings.github?.installedAt) };
  if (!('serviceWorker' in navigator) || typeof Notification === 'undefined' || !('PushManager' in window)) {
    return { ...base, supported: false, permission: 'unsupported', reason: base.ios && !base.standalone ? 'Auf dem iPhone funktioniert Web-Push nur, wenn Agentix zum Home-Bildschirm hinzugefügt wurde (Teilen → „Zum Home-Bildschirm“, iOS 16.4 oder neuer).' : 'Dieser Browser unterstützt keine Web-Push-Benachrichtigungen.' };
  }
  return { ...base, supported: true, permission: Notification.permission, reason: null };
}

async function sha256Hex(text: string) {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Dieses Gerät registrieren: Berechtigung (nur nach Nutzeraktion), FCM-Token, Ablage in Firestore. */
export async function enablePush(): Promise<string> {
  const status = pushStatus();
  if (!status.supported) throw new Error(status.reason ?? 'Nicht unterstützt.');
  const vapidKey = effectiveSettings.value.push?.vapidKey;
  if (!vapidKey) throw new Error('Zuerst den öffentlichen Web-Push-Schlüssel (VAPID) aus der Firebase-Konsole eintragen.');
  if (!db.value || db.value.kind !== 'firestore') throw new Error('Bitte anmelden – Geräte werden in deiner Cloud-Datenbank gespeichert.');
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') throw new Error('Benachrichtigungen wurden nicht erlaubt. Du kannst das in den Browser- bzw. iOS-Einstellungen ändern.');
  const registration = await navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`);
  await navigator.serviceWorker.ready;
  const { app } = await loadFirebase();
  const messaging = await import('firebase/messaging');
  if (!(await messaging.isSupported())) throw new Error('Firebase Cloud Messaging wird in diesem Browser nicht unterstützt.');
  const token = await messaging.getToken(messaging.getMessaging(app), { vapidKey, serviceWorkerRegistration: registration });
  if (!token) throw new Error('Kein Geräte-Token erhalten – VAPID-Schlüssel prüfen.');
  const key = (await sha256Hex(token)).slice(0, 32);
  await db.value.increment('meta/push', { [`tokens.${key}`]: { token, createdAt: new Date().toISOString(), platform: `${status.ios ? 'iOS' : 'Web'}${status.standalone ? ' (App)' : ''}` }, appUrl: `${location.origin}${import.meta.env.BASE_URL}` }, {});
  try { localStorage.setItem('agentix.pushKey', key); } catch { /* privat */ }
  return key;
}

export async function disablePush() {
  let key: string | null = null; try { key = localStorage.getItem('agentix.pushKey'); } catch { /* privat */ }
  try { const { app } = await loadFirebase(); const messaging = await import('firebase/messaging'); await messaging.deleteToken(messaging.getMessaging(app)); } catch { /* bereits entfernt */ }
  if (key && db.value) await db.value.update('meta/push', { [`tokens.${key}`]: null }).catch(() => undefined);
  try { localStorage.removeItem('agentix.pushKey'); } catch { /* privat */ }
}

export const thisDeviceRegistered = () => { try { return Boolean(localStorage.getItem('agentix.pushKey')); } catch { return false; } };

export async function saveVapidKey(value: string) {
  const key = value.trim();
  if (!/^[A-Za-z0-9_-]{80,100}$/.test(key)) throw new Error('Das sieht nicht wie ein VAPID-Schlüssel aus (Firebase → Projekteinstellungen → Cloud Messaging → Web-Push-Zertifikate → Schlüsselpaar).');
  await saveSettings({ push: { ...(effectiveSettings.value.push ?? {}), vapidKey: key } });
}

/** Service-Account-JSON prüfen und ausschließlich als Actions-Secret hinterlegen (nicht im Tresor, nicht in Firestore). */
export function checkServiceAccount(text: string): { clientEmail: string; projectId: string } {
  let parsed: Record<string, unknown>;
  try { parsed = JSON.parse(text); } catch { throw new Error('Keine gültige JSON-Datei.'); }
  if (parsed.type !== 'service_account' || typeof parsed.client_email !== 'string' || typeof parsed.private_key !== 'string' || !String(parsed.private_key).includes('PRIVATE KEY')) throw new Error('Das ist kein Service-Account-Schlüssel (erwartet: type „service_account“, client_email, private_key).');
  if (firebaseConfig.projectId && parsed.project_id !== firebaseConfig.projectId) throw new Error(`Der Schlüssel gehört zum Projekt „${String(parsed.project_id)}“, Agentix nutzt „${firebaseConfig.projectId}“.`);
  return { clientEmail: parsed.client_email, projectId: String(parsed.project_id) };
}

export async function uploadServiceAccount(text: string) {
  const info = checkServiceAccount(text);
  // Nur die nötigen Felder weitergeben.
  const parsed = JSON.parse(text) as Record<string, string>;
  await addWorkerSecret('AGENTIX_FCM_SERVICE_ACCOUNT', JSON.stringify({ type: 'service_account', project_id: parsed.project_id, client_email: parsed.client_email, private_key: parsed.private_key, token_uri: parsed.token_uri ?? 'https://oauth2.googleapis.com/token' }));
  await saveSettings({ push: { ...(effectiveSettings.value.push ?? {}), serviceAccount: { ...info, uploadedAt: new Date().toISOString() } } });
}

/** Ende-zu-Ende-Test: ein Worker sendet eine Testnachricht an alle registrierten Geräte. */
export async function sendTestPush() {
  await dispatchWorkerTask('push-test');
  await saveSettings({ push: { ...(effectiveSettings.value.push ?? {}), testedAt: new Date().toISOString() } });
}
