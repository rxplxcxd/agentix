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
