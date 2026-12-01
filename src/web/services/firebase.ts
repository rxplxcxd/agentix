import type { FirebaseApp } from 'firebase/app';
import type { Auth, User } from 'firebase/auth';
import type { Firestore } from 'firebase/firestore';
import { FirestoreDB } from './db';

export const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY as string | undefined,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN as string | undefined,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID as string | undefined,
  appId: import.meta.env.VITE_FIREBASE_APP_ID as string | undefined,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID as string | undefined,
};
export const useEmulators = import.meta.env.VITE_USE_EMULATORS === '1';
export const firebaseConfigured = () => Boolean(firebaseConfig.apiKey && firebaseConfig.projectId && (firebaseConfig.appId || useEmulators));

let app: FirebaseApp | null = null; let auth: Auth | null = null; let firestore: Firestore | null = null;
let fsModule: typeof import('firebase/firestore') | null = null;
let authModule: typeof import('firebase/auth') | null = null;

export async function loadFirebase() {
  if (app && auth && authModule) return { app, auth, authModule };
  const appModule = await import('firebase/app');
  authModule = await import('firebase/auth');
  app = appModule.getApps()[0] ?? appModule.initializeApp(firebaseConfig);
  auth = authModule.initializeAuth(app, { persistence: [authModule.indexedDBLocalPersistence, authModule.browserLocalPersistence], popupRedirectResolver: authModule.browserPopupRedirectResolver });
  if (useEmulators) authModule.connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
  return { app, auth, authModule };
}

export async function openFirestore(uid: string) {
  const { app } = await loadFirebase();
  fsModule ??= await import('firebase/firestore');
  if (!firestore) {
    try {
      firestore = fsModule.initializeFirestore(app!, useEmulators ? {} : { localCache: fsModule.persistentLocalCache({ tabManager: fsModule.persistentMultipleTabManager() }) });
    } catch { firestore = fsModule.getFirestore(app!); }
    if (useEmulators) fsModule.connectFirestoreEmulator(firestore, '127.0.0.1', 8080);
  }
  return new FirestoreDB(uid, fsModule, firestore);
}

export async function observeAuth(callback: (user: User | null) => void) {
  if (!firebaseConfigured()) { callback(null); return () => undefined; }
  const { auth, authModule } = await loadFirebase();
  return authModule.onAuthStateChanged(auth, callback);
}

/** Google-Anmeldung per Popup. Redirect wird bewusst nicht genutzt: auf iOS scheitert er bei fremder authDomain. */
export async function signInGoogle() {
  const { auth, authModule } = await loadFirebase();
  const provider = new authModule.GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  return authModule.signInWithPopup(auth, provider);
}
/**
 * Google-Anmeldung für die iOS-Homescreen-App: OpenID-Connect-Weiterleitung direkt zurück zur App-Adresse
 * (kein Pop-up, keine Firebase-Hilfsseite auf fremder Domain – deren Speicher ist in iOS-Web-Apps getrennt).
 * Die Client-ID des von Firebase angelegten Google-Clients wird automatisch über createAuthUri ermittelt.
 */
export const googleRedirectUri = () => `${location.origin}${location.pathname}`;
export async function signInGoogleRedirect() {
  const response = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:createAuthUri?key=${firebaseConfig.apiKey}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ providerId: 'google.com', continueUri: googleRedirectUri() }) });
  const body = await response.json() as { authUri?: string; error?: { message: string } };
  const clientId = body.authUri ? new URL(body.authUri).searchParams.get('client_id') : null;
  if (!clientId) throw new Error(`Google-Anmeldung ist im Firebase-Projekt nicht aktiviert (${body.error?.message ?? 'keine Client-ID'}).`);
  const nonce = crypto.randomUUID(); const state = crypto.randomUUID();
  localStorage.setItem('agentix-google', JSON.stringify({ nonce, state, at: Date.now() }));
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  for (const [key, value] of Object.entries({ client_id: clientId, redirect_uri: googleRedirectUri(), response_type: 'id_token', scope: 'openid email profile', nonce, state, prompt: 'select_account' })) url.searchParams.set(key, value);
  location.assign(url.toString());
}
/** Beim Start: Rückkehr von Google (#id_token=…) verarbeiten. Liefert eine Fehlermeldung oder null. */
export async function completeGoogleRedirect(): Promise<string | null> {
  if (!/[#&](id_token|error)=/.test(location.hash)) return null;
  const params = new URLSearchParams(location.hash.slice(1));
  history.replaceState(null, '', `${location.pathname}#/chat`);
  const saved = JSON.parse(localStorage.getItem('agentix-google') ?? '{}') as { nonce?: string; state?: string };
  localStorage.removeItem('agentix-google');
  if (params.get('error')) return params.get('error') === 'redirect_uri_mismatch' ? 'redirect_uri_mismatch' : `Google: ${params.get('error_description') ?? params.get('error')}`;
  const idToken = params.get('id_token');
  if (!idToken || !saved.state || params.get('state') !== saved.state) return 'Google-Anmeldung abgelehnt (ungültiger Status).';
  try { if (JSON.parse(atob(idToken.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).nonce !== saved.nonce) return 'Google-Anmeldung abgelehnt (Nonce).'; } catch { return 'Ungültiges Google-Token.'; }
  const { auth, authModule } = await loadFirebase();
  await authModule.signInWithCredential(auth, authModule.GoogleAuthProvider.credential(idToken));
  return null;
}

export async function signInEmail(email: string, password: string, create: boolean) {
  const { auth, authModule } = await loadFirebase();
  return create ? authModule.createUserWithEmailAndPassword(auth, email, password) : authModule.signInWithEmailAndPassword(auth, email, password);
}
export async function resetPassword(email: string) { const { auth, authModule } = await loadFirebase(); await authModule.sendPasswordResetEmail(auth, email); }
export async function signOutUser() { if (!auth) return; const { authModule } = await loadFirebase(); await authModule.signOut(auth); }
export function currentRefreshToken() { return auth?.currentUser?.refreshToken ?? null; }

export function authErrorMessage(error: unknown) {
  const code = (error as { code?: string })?.code ?? '';
  const map: Record<string, string> = {
    'auth/popup-blocked': 'Das Anmeldefenster wurde blockiert. Erlaube Pop-ups oder nutze die Anmeldung mit E-Mail.',
    'auth/popup-closed-by-user': 'Das Anmeldefenster wurde geschlossen.',
    'auth/operation-not-supported-in-this-environment': 'Google-Anmeldung ist in dieser App-Ansicht nicht möglich. Nutze die Anmeldung mit E-Mail oder öffne die Seite in Safari.',
    'auth/operation-not-allowed': 'Diese Anmeldeart ist im Firebase-Projekt nicht aktiviert (Firebase-Konsole → Authentication → Sign-in method).',
    'auth/invalid-credential': 'E-Mail oder Passwort ist falsch.',
    'auth/email-already-in-use': 'Für diese E-Mail gibt es bereits ein Konto – bitte anmelden.',
    'auth/weak-password': 'Das Passwort braucht mindestens 6 Zeichen.',
    'auth/unauthorized-domain': 'Diese Domain ist im Firebase-Projekt nicht autorisiert (Authentication → Settings → Authorized domains).',
    'auth/network-request-failed': 'Keine Verbindung zu Firebase.',
  };
  return map[code] ?? (error instanceof Error ? error.message : 'Anmeldung fehlgeschlagen.');
}
