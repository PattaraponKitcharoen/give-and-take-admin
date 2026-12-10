import { initializeApp } from "firebase/app";
import { getAuth } from "firebase/auth";
import { getFirestore } from "firebase/firestore";
import { getFunctions, httpsCallable } from "firebase/functions";

// Values come from .env.local (see .env.example), so this file can be in git.
const env = import.meta.env;
const firebaseConfig = {
  apiKey: env.VITE_FIREBASE_API_KEY,
  authDomain: env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: env.VITE_FIREBASE_APP_ID,
};
if (!firebaseConfig.apiKey) {
  throw new Error('Missing Firebase config: copy .env.example to .env.local and fill it in.');
}

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app);

// Same region as the app's Cloud Functions (functions/index.js).
export const functions = getFunctions(app, "asia-southeast1");

export type ModerateAction =
  | 'dismiss' | 'ban_listing' | 'unban_listing' | 'ban_user' | 'unban_user' | 'verify_email' | 'delete_account';
export interface ModerateRequest {
  action: ModerateAction;
  reason?: string;
  note?: string;
  days?: number | null;   // ban_user: null = permanent
  listingId?: string;
  userId?: string;
  report?: { type: string; id: string };  // the report target this answers
}
/** Every ban/unban/dismiss goes through this Cloud Function: it applies the
 * action, closes related reports, logs it and notifies the people involved. */
export const adminModerate = httpsCallable<ModerateRequest, { ok: boolean; reportsClosed: number }>(functions, 'adminModerate');

