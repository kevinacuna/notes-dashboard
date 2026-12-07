import { initializeApp } from 'firebase/app';
import {
  GoogleAuthProvider,
  getAuth,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  getFirestore,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  type Timestamp,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import type {
  ImprovementItem,
  PlaybookBlock,
  TranscriptSegment,
} from '../data/transcriptions';

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);
const googleProvider = new GoogleAuthProvider();

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error:', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Por favor revisa la configuración de Firebase.');
    }
  }
}
void testConnection();

export function subscribeToAuth(callback: (user: User | null) => void) {
  return onAuthStateChanged(auth, callback);
}

export async function signInWithGoogle(): Promise<User> {
  const result = await signInWithPopup(auth, googleProvider);
  return result.user;
}

export async function signOutUser(): Promise<void> {
  await signOut(auth);
}

export interface CloudSession {
  id: string;
  ownerId: string;
  sharedWithEmails: string[];
  title: string;
  subtitle: string;
  sourceType: 'audio' | 'notes';
  sourceFileName: string;
  focusSummary: string;
  rawTranscript: string;
  segments: TranscriptSegment[];
  improvements: ImprovementItem[];
  playbookBlocks: PlaybookBlock[];
  createdAtMs: number;
  localAudioUrl?: string;
}

export async function loadUserCompletedIds(uid: string): Promise<string[] | null> {
  const path = `users/${uid}`;
  try {
    const snap = await getDoc(doc(db, 'users', uid));
    if (!snap.exists()) return null;
    const data = snap.data();
    return Array.isArray(data.completedIds)
      ? data.completedIds.filter((x): x is string => typeof x === 'string')
      : [];
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function saveUserCompletedIds(uid: string, completedIds: string[]): Promise<void> {
  const path = `users/${uid}`;
  const docRef = doc(db, 'users', uid);
  const boundedIds = completedIds
    .filter((id) => typeof id === 'string' && id.length > 0 && id.length <= 128)
    .slice(0, 250);

  try {
    const existingSnap = await getDoc(docRef);
    if (!existingSnap.exists()) {
      await setDoc(docRef, {
        ownerId: uid,
        completedIds: boundedIds,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(
        docRef,
        {
          ownerId: uid,
          completedIds: boundedIds,
          createdAt: existingSnap.data().createdAt ?? serverTimestamp(),
          updatedAt: serverTimestamp(),
        },
        { merge: true },
      );
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

function mapDocToSession(id: string, data: Record<string, unknown>, fallbackOwner: string): CloudSession {
  const ts = data.createdAt as Timestamp | undefined;
  return {
    id,
    ownerId: String(data.ownerId ?? fallbackOwner),
    sharedWithEmails: Array.isArray(data.sharedWithEmails)
      ? data.sharedWithEmails.filter((e): e is string => typeof e === 'string')
      : [],
    title: String(data.title ?? 'Sesión guardada'),
    subtitle: String(data.subtitle ?? ''),
    sourceType: data.sourceType === 'notes' ? 'notes' : 'audio',
    sourceFileName: String(data.sourceFileName ?? ''),
    focusSummary: String(data.focusSummary ?? ''),
    rawTranscript: String(data.rawTranscript ?? ''),
    segments: Array.isArray(data.segments) ? (data.segments as TranscriptSegment[]) : [],
    improvements: Array.isArray(data.improvements)
      ? (data.improvements as ImprovementItem[])
      : [],
    playbookBlocks: Array.isArray(data.playbookBlocks)
      ? (data.playbookBlocks as PlaybookBlock[])
      : [],
    createdAtMs: ts && typeof ts.toMillis === 'function' ? ts.toMillis() : Date.now(),
  };
}

export async function loadUserSessions(
  uid: string,
  userEmail?: string | null,
): Promise<CloudSession[]> {
  const path = 'sessions';
  try {
    const ownedQuery = query(collection(db, path), where('ownerId', '==', uid), limit(50));
    const queries = [getDocs(ownedQuery)];

    const normalizedEmail = userEmail?.trim().toLowerCase();
    if (normalizedEmail) {
      const sharedQuery = query(
        collection(db, path),
        where('sharedWithEmails', 'array-contains', normalizedEmail),
        limit(50),
      );
      queries.push(getDocs(sharedQuery));
    }

    const snapshots = await Promise.all(queries);
    const byId = new Map<string, CloudSession>();

    for (const snap of snapshots) {
      for (const d of snap.docs) {
        if (!byId.has(d.id)) {
          byId.set(d.id, mapDocToSession(d.id, d.data() as Record<string, unknown>, uid));
        }
      }
    }

    return Array.from(byId.values()).sort((a, b) => a.createdAtMs - b.createdAtMs);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export interface CreateSessionInput {
  sessionId: string;
  ownerId: string;
  sharedWithEmails?: string[];
  title: string;
  subtitle: string;
  sourceType: 'audio' | 'notes';
  sourceFileName: string;
  focusSummary: string;
  rawTranscript: string;
  segments: TranscriptSegment[];
  improvements: ImprovementItem[];
  playbookBlocks: PlaybookBlock[];
}

export function normalizeEmailList(emails: string[]): string[] {
  const seen = new Set<string>();
  for (const raw of emails) {
    const clean = raw.trim().toLowerCase();
    if (clean.length >= 3 && clean.length <= 120 && clean.includes('@')) {
      seen.add(clean);
    }
    if (seen.size >= 10) break;
  }
  return Array.from(seen);
}

export async function createCloudSession(input: CreateSessionInput): Promise<void> {
  const path = `sessions/${input.sessionId}`;
  const sanitizedSegments = input.segments.slice(0, 60).map((seg, idx) => {
    const base: {
      id: string;
      topic: string;
      speaker: string;
      text: string;
      quote?: string;
    } = {
      id: (seg.id || `${input.sessionId}-seg-${idx + 1}`).slice(0, 128),
      topic: (seg.topic || `Bloque ${idx + 1}`).slice(0, 200),
      speaker: (seg.speaker || 'Participante').slice(0, 100),
      text: (seg.text || '').slice(0, 10000),
    };
    if (seg.quote && seg.quote.trim()) {
      base.quote = seg.quote.trim().slice(0, 2000);
    }
    return base;
  });

  const sanitizedImprovements = input.improvements.slice(0, 40).map((imp, idx) => ({
    id: (imp.id || `${input.sessionId}-imp-${idx + 1}`).slice(0, 128),
    category:
      imp.category === 'app' || imp.category === 'presentation' || imp.category === 'landing'
        ? imp.category
        : 'app',
    audioSource: (imp.audioSource || input.title).slice(0, 120),
    title: (imp.title || 'Mejora detectada').slice(0, 200),
    situation: (imp.situation || '').slice(0, 1000),
    action: (imp.action || '').slice(0, 1000),
    impact: (imp.impact || '').slice(0, 1000),
  }));

  const sanitizedPlaybook = input.playbookBlocks.slice(0, 10).map((blk, idx) => ({
    id: (blk.id || `${input.sessionId}-pb-${idx + 1}`).slice(0, 128),
    title: (blk.title || 'Notas clave').slice(0, 200),
    subtitle: (blk.subtitle || '').slice(0, 300),
    points: (Array.isArray(blk.points) ? blk.points : []).slice(0, 12).map((pt) => ({
      label: String(pt.label || 'Punto').slice(0, 140),
      detail: String(pt.detail || '').slice(0, 600),
    })),
  }));

  try {
    await setDoc(doc(db, 'sessions', input.sessionId), {
      ownerId: input.ownerId,
      sharedWithEmails: normalizeEmailList(input.sharedWithEmails ?? []),
      title: input.title.trim().slice(0, 160) || 'Nueva sesión',
      subtitle: input.subtitle.trim().slice(0, 240),
      sourceType: input.sourceType,
      sourceFileName: input.sourceFileName.trim().slice(0, 180),
      focusSummary: input.focusSummary.trim().slice(0, 600),
      rawTranscript: input.rawTranscript.slice(0, 80000),
      segments: sanitizedSegments,
      improvements: sanitizedImprovements,
      playbookBlocks: sanitizedPlaybook,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateSessionSharing(
  sessionId: string,
  emails: string[],
): Promise<string[]> {
  const path = `sessions/${sessionId}`;
  const cleanEmails = normalizeEmailList(emails);
  try {
    await updateDoc(doc(db, 'sessions', sessionId), {
      sharedWithEmails: cleanEmails,
      updatedAt: serverTimestamp(),
    });
    return cleanEmails;
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteCloudSession(sessionId: string): Promise<void> {
  const path = `sessions/${sessionId}`;
  try {
    await deleteDoc(doc(db, 'sessions', sessionId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}
