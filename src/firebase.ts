import { initializeApp, getApps, type FirebaseApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, onAuthStateChanged, signInWithPopup, signInWithRedirect, signOut, type User } from 'firebase/auth';
import { collection, deleteDoc, doc, getDocs, getFirestore, setDoc, type Firestore } from 'firebase/firestore';
import type { Workspace } from './types';

const config = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
};
const ready = Boolean(config.apiKey && config.authDomain && config.projectId && config.appId);
let app: FirebaseApp | undefined;
let db: Firestore | undefined;
let account: User | null = null;
let previous: Workspace | null = null;

export function firebaseConfigured() { return ready; }
function getFirebase() {
  if (!ready) throw new Error('Firebase ist nicht konfiguriert.');
  app ??= getApps()[0] ?? initializeApp(config);
  db ??= getFirestore(app);
  return { auth: getAuth(app), db };
}
export function observeAuth(callback: (user: User | null) => void) {
  if (!ready) { callback(null); return () => undefined; }
  const { auth } = getFirebase();
  return onAuthStateChanged(auth, (user) => { account = user; previous = null; callback(user); });
}
export function currentUser() { return account; }
export async function login() {
  const { auth } = getFirebase();
  const provider = new GoogleAuthProvider();
  if (/Android|iPhone|iPad|iPod/i.test(navigator.userAgent)) await signInWithRedirect(auth, provider);
  else await signInWithPopup(auth, provider);
}
export async function logout() { if (ready) await signOut(getFirebase().auth); }

const collections = ['projects', 'chats', 'tasks'] as const;
type CollectionName = typeof collections[number];
function userCollection(name: CollectionName) { return collection(getFirebase().db, 'users', account!.uid, name); }

export async function syncWorkspace(local: Workspace | null): Promise<Workspace | null> {
  if (!ready || !account) return null;
  const cloud: Partial<Workspace> = { schemaVersion: 1, projects: [], chats: [], tasks: [] };
  for (const name of collections) {
    const docs = await getDocs(userCollection(name));
    (cloud[name] as unknown[]) = docs.docs.map((item) => item.data());
  }
  const settingsSnap = await getDocs(collection(getFirebase().db, 'users', account.uid, 'settings'));
  const settingsData = settingsSnap.docs.find((item) => item.id === 'main')?.data();
  cloud.settings = settingsData?.settings ?? { providerId: '', model: '' };
  cloud.updatedAt = settingsData?.updatedAt ?? new Date(0).toISOString();
  const cloudWorkspace = cloud as Workspace;
  if (!local) { previous = cloudWorkspace; return cloudWorkspace; }

  for (const name of collections) await writeChanged(name, local[name], previous?.[name] ?? []);
  if (!previous || JSON.stringify(previous.settings) !== JSON.stringify(local.settings)) {
    await setDoc(doc(getFirebase().db, 'users', account.uid, 'settings', 'main'), { settings: local.settings, updatedAt: local.updatedAt });
  }
  previous = structuredClone(local);
  return null;
}

async function writeChanged(name: CollectionName, rows: Array<{ id: string; updatedAt: string }>, oldRows: Array<{ id: string; updatedAt: string }>) {
  const old = new Map(oldRows.map((row) => [row.id, row]));
  const nextIds = new Set(rows.map((row) => row.id));
  const operations: Promise<unknown>[] = [];
  for (const row of rows) {
    if (JSON.stringify(row) !== JSON.stringify(old.get(row.id))) operations.push(setDoc(doc(userCollection(name), row.id), row));
  }
  for (const row of oldRows) if (!nextIds.has(row.id)) operations.push(deleteDoc(doc(userCollection(name), row.id)));
  await Promise.all(operations);
}
