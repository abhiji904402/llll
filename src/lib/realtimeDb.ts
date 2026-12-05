import { getApp, getApps, initializeApp, type FirebaseApp } from 'firebase/app';
import { getAnalytics, isSupported as isAnalyticsSupported, type Analytics } from 'firebase/analytics';
import {
  getDatabase,
  onDisconnect,
  onValue,
  ref,
  remove,
  serverTimestamp as rtdbServerTimestamp,
  set,
  update,
  type Database,
} from 'firebase/database';
import type {
  AgentProfile,
  AgentStatus,
  BroadcastCampaign,
  CallLog,
  Contact,
  Conversation,
  IvrFlow,
  Message,
  MessageTemplate,
  MetaServerStatus,
  WorkspaceSettings,
} from '../types';

export const RTDB_APP_NAME = 'voxcloud-rtdb';

// Public Firebase Web SDK client configuration for the user's Realtime Database project (perestier)
export const rtdbFirebaseConfig = {
  apiKey: import.meta.env.VITE_RTDB_API_KEY || 'AIzaSyASoaJr5AKNcZcg7Ff3BHoK5gEtwByM7m0',
  authDomain: import.meta.env.VITE_RTDB_AUTH_DOMAIN || 'perestier.firebaseapp.com',
  databaseURL:
    import.meta.env.VITE_RTDB_DATABASE_URL ||
    'https://perestier-default-rtdb.asia-southeast1.firebasedatabase.app',
  projectId: import.meta.env.VITE_RTDB_PROJECT_ID || 'perestier',
  storageBucket: import.meta.env.VITE_RTDB_STORAGE_BUCKET || 'perestier.firebasestorage.app',
  messagingSenderId: import.meta.env.VITE_RTDB_MESSAGING_SENDER_ID || '1006113444325',
  appId: import.meta.env.VITE_RTDB_APP_ID || '1:1006113444325:web:702763971f90fb6cc9df0c',
  measurementId: import.meta.env.VITE_RTDB_MEASUREMENT_ID || 'G-W75KHF0XCN',
};

const rtdbApp: FirebaseApp = getApps().some((a) => a.name === RTDB_APP_NAME)
  ? getApp(RTDB_APP_NAME)
  : initializeApp(rtdbFirebaseConfig, RTDB_APP_NAME);

export const rtdb: Database = getDatabase(rtdbApp, rtdbFirebaseConfig.databaseURL);

let rtdbAnalytics: Analytics | null = null;
if (typeof window !== 'undefined') {
  void isAnalyticsSupported()
    .then((supported) => {
      if (supported) {
        rtdbAnalytics = getAnalytics(rtdbApp);
      }
    })
    .catch(() => {
      // Analytics is optional inside restricted iframe / ad-blocked browsers
    });
}

export function getRtdbAnalytics(): Analytics | null {
  return rtdbAnalytics;
}

export type RtdbSyncState = 'connecting' | 'connected' | 'permission_denied' | 'error';

export function sanitizeRtdbKey(raw: string): string {
  return (raw || 'default')
    .trim()
    .toLowerCase()
    .replace(/[.#$/[\]\s]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 120) || 'default';
}

export function getWorkspaceRtdbKey(email?: string | null, uid?: string): string {
  if (email && email.trim().length > 0) {
    return `ws_${sanitizeRtdbKey(email)}`;
  }
  return `ws_${sanitizeRtdbKey(uid || 'default')}`;
}

export function sanitizeForRtdb(value: unknown): unknown {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (Array.isArray(value)) {
    return value
      .map((item) => sanitizeForRtdb(item))
      .filter((item) => item !== undefined);
  }
  if (typeof value === 'object') {
    // Convert Firestore Timestamp instances to epoch milliseconds
    const maybeTs = value as { toMillis?: () => number; seconds?: number };
    if (typeof maybeTs.toMillis === 'function') {
      try {
        return maybeTs.toMillis();
      } catch {
        return Date.now();
      }
    }
    // Skip Firestore FieldValue sentinels (e.g. serverTimestamp()) or class instances
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) {
      return undefined;
    }

    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v === undefined) continue;
      const cleanedVal = sanitizeForRtdb(v);
      if (cleanedVal === undefined) continue;
      const safeKey = k.replace(/[.#$/[\]]/g, '_');
      if (safeKey.length > 0) {
        out[safeKey] = cleanedVal;
      }
    }
    return out;
  }
  return undefined;
}

export interface RtdbPresenceRecord {
  uid: string;
  displayName: string;
  status: AgentStatus;
  lastChangedAt: number;
}

export interface RtdbWorkspaceSnapshot {
  agents?: Record<string, AgentProfile>;
  contacts?: Record<string, Contact>;
  conversations?: Record<string, Conversation>;
  messages?: Record<string, Message>;
  call_logs?: Record<string, CallLog>;
  templates?: Record<string, MessageTemplate>;
  campaigns?: Record<string, BroadcastCampaign>;
  flows?: Record<string, IvrFlow>;
  settings?: Record<string, WorkspaceSettings>;
  presence?: Record<string, RtdbPresenceRecord>;
  metaStatus?: Partial<MetaServerStatus> & { updatedAt?: number };
}

export interface RtdbWebhookQueueItem {
  id: string;
  event: string;
  payload: Record<string, unknown>;
  ts: number;
}

export async function mirrorDocToRtdb(
  workspaceKey: string,
  collectionName: string,
  docId: string,
  data: Record<string, unknown>
): Promise<{ ok: boolean; error?: string }> {
  try {
    const safeDocId = sanitizeRtdbKey(docId);
    const cleaned = sanitizeForRtdb({
      ...data,
      _rtdbSyncedAt: Date.now(),
    }) as Record<string, unknown>;
    await update(ref(rtdb, `voxcloud/workspaces/${workspaceKey}/${collectionName}/${safeDocId}`), cleaned);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function mirrorCollectionToRtdb<T>(
  workspaceKey: string,
  collectionName: string,
  items: T[],
  getId: (item: T) => string,
  maxItems = 500
): Promise<{ ok: boolean; error?: string }> {
  try {
    const sliced = items.slice(0, maxItems);
    const mapPayload: Record<string, unknown> = {};
    for (const item of sliced) {
      const id = sanitizeRtdbKey(getId(item));
      const cleaned = sanitizeForRtdb(item);
      if (cleaned !== undefined) {
        mapPayload[id] = cleaned;
      }
    }
    await set(ref(rtdb, `voxcloud/workspaces/${workspaceKey}/${collectionName}`), mapPayload);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function mirrorMetaStatusToRtdb(
  workspaceKey: string,
  status: MetaServerStatus
): Promise<{ ok: boolean; error?: string }> {
  try {
    // Strictly non-secret metadata only — never mirror tokens or app secrets
    const nonSecret = sanitizeForRtdb({
      mode: status.mode,
      phoneNumberId: status.phoneNumberId,
      wabaId: status.wabaId,
      hasAccessToken: status.hasAccessToken,
      hasAppSecret: status.hasAppSecret,
      hasVerifyToken: status.hasVerifyToken,
      graphApiVersion: status.graphApiVersion,
      displayPhoneNumber: status.displayPhoneNumber || '',
      verifiedName: status.verifiedName || '',
      qualityRating: status.qualityRating || 'UNKNOWN',
      source: status.source,
      updatedAt: Date.now(),
    });
    await set(ref(rtdb, `voxcloud/workspaces/${workspaceKey}/metaStatus`), nonSecret);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export function bindRtdbPresence(params: {
  workspaceKey: string;
  uid: string;
  displayName: string;
  status: AgentStatus;
  onSyncState?: (state: RtdbSyncState, errorMsg?: string) => void;
}): () => void {
  const presenceRef = ref(
    rtdb,
    `voxcloud/workspaces/${params.workspaceKey}/presence/${sanitizeRtdbKey(params.uid)}`
  );
  const connectedRef = ref(rtdb, '.info/connected');

  const unsub = onValue(
    connectedRef,
    (snap) => {
      if (snap.val() !== true) return;
      void onDisconnect(presenceRef)
        .set({
          uid: params.uid,
          displayName: params.displayName,
          status: 'offline',
          lastChangedAt: rtdbServerTimestamp(),
        })
        .then(() =>
          set(presenceRef, {
            uid: params.uid,
            displayName: params.displayName,
            status: params.status,
            lastChangedAt: Date.now(),
          })
        )
        .then(() => {
          params.onSyncState?.('connected');
        })
        .catch((err) => {
          const msg = err instanceof Error ? err.message : String(err);
          params.onSyncState?.(
            /permission_denied/i.test(msg) ? 'permission_denied' : 'error',
            msg
          );
        });
    },
    (err) => {
      const msg = err.message || String(err);
      params.onSyncState?.(
        /permission_denied/i.test(msg) ? 'permission_denied' : 'error',
        msg
      );
    }
  );

  return () => {
    unsub();
  };
}

export function subscribeRtdbWorkspace(
  workspaceKey: string,
  onSnapshotData: (snapshot: RtdbWorkspaceSnapshot) => void,
  onSyncState?: (state: RtdbSyncState, errorMsg?: string) => void
): () => void {
  const wsRef = ref(rtdb, `voxcloud/workspaces/${workspaceKey}`);
  const unsub = onValue(
    wsRef,
    (snap) => {
      onSyncState?.('connected');
      const val = (snap.val() || {}) as RtdbWorkspaceSnapshot;
      onSnapshotData(val);
    },
    (err) => {
      const msg = err.message || String(err);
      onSyncState?.(
        /permission_denied/i.test(msg) ? 'permission_denied' : 'error',
        msg
      );
    }
  );
  return () => unsub();
}

export function subscribeRtdbWebhookQueue(
  onItems: (items: RtdbWebhookQueueItem[]) => void
): () => void {
  const queueRef = ref(rtdb, 'voxcloud/webhookQueue');
  const unsub = onValue(
    queueRef,
    (snap) => {
      const val = snap.val() as Record<string, RtdbWebhookQueueItem> | null;
      if (!val) return;
      const items = Object.entries(val)
        .map(([key, item]) => ({
          ...(item && typeof item === 'object' ? item : { event: '', payload: {}, ts: 0 }),
          id: key,
        }))
        .sort((a, b) => (a.ts || 0) - (b.ts || 0));
      if (items.length > 0) {
        onItems(items);
      }
    },
    () => {
      // Ignore permission errors on optional server queue
    }
  );
  return () => unsub();
}

export async function acknowledgeRtdbWebhookItem(itemId: string): Promise<void> {
  const safeKey = (itemId || '').replace(/[.#$/[\]]/g, '').trim();
  if (!safeKey) return;
  try {
    await remove(ref(rtdb, `voxcloud/webhookQueue/${safeKey}`));
  } catch {
    // Ignore cleanup errors
  }
}

export function subscribeRtdbWorkspacePulse(
  onPulse: (updatedAt: number) => void
): () => void {
  const pulseRef = ref(rtdb, 'voxcloud/sharedWorkspacePulse');
  const unsub = onValue(
    pulseRef,
    (snap) => {
      const val = snap.val() as { updatedAt?: number } | null;
      const updatedAt = Number(val?.updatedAt || 0);
      if (updatedAt > 0) {
        onPulse(updatedAt);
      }
    },
    () => {
      // Ignore RTDB permission/network errors on optional pulse listener
    }
  );
  return () => unsub();
}

export interface RtdbCallSignalItem {
  id: string;
  event: 'webhook:call_offer' | 'webhook:call_answer' | 'webhook:call_terminate' | 'webhook:call_status';
  payload: Record<string, unknown>;
  targetAgentUid?: string | null;
  ts: number;
}

export function subscribeRtdbCallSignals(
  onItems: (items: RtdbCallSignalItem[]) => void
): () => void {
  const callsRef = ref(rtdb, 'voxcloud/callSignals');
  const unsub = onValue(
    callsRef,
    (snap) => {
      const val = snap.val() as Record<string, RtdbCallSignalItem> | null;
      if (!val) return;
      const items = Object.entries(val)
        .map(([key, item]) => ({
          ...(item && typeof item === 'object'
            ? item
            : { event: 'webhook:call_terminate' as const, payload: {}, ts: 0 }),
          id: key,
        }))
        .sort((a, b) => (a.ts || 0) - (b.ts || 0));
      if (items.length > 0) {
        onItems(items);
      }
    },
    () => {
      // Ignore optional RTDB permission/network errors
    }
  );
  return () => unsub();
}

export async function acknowledgeRtdbCallSignal(itemId: string): Promise<void> {
  const safeKey = (itemId || '').replace(/[.#$/[\]]/g, '').trim();
  if (!safeKey) return;
  try {
    await remove(ref(rtdb, `voxcloud/callSignals/${safeKey}`));
  } catch {
    // Ignore cleanup errors
  }
}

export function subscribeRtdbWebhookHubPulse(onPulse: (updatedAt: number) => void): () => void {
  const pulseRef = ref(rtdb, 'voxcloud/webhookHub/updatedAt');
  const unsub = onValue(
    pulseRef,
    (snap) => {
      const val = snap.val();
      const updatedAt = typeof val === 'number' ? val : Number((val as { updatedAt?: number } | null)?.updatedAt || 0);
      if (updatedAt > 0) {
        onPulse(updatedAt);
      }
    },
    () => {
      // Ignore optional RTDB errors
    }
  );
  return () => unsub();
}

export function subscribeRtdbMeetingsPulse(onPulse: (updatedAt: number) => void): () => void {
  const pulseRef = ref(rtdb, 'voxcloud/meetingsPulse');
  const unsub = onValue(
    pulseRef,
    (snap) => {
      const val = snap.val();
      const updatedAt = typeof val === 'number' ? val : Number((val as { updatedAt?: number } | null)?.updatedAt || 0);
      if (updatedAt > 0) {
        onPulse(updatedAt);
      }
    },
    () => {
      // Ignore optional RTDB errors
    }
  );
  return () => unsub();
}

export function subscribeRtdbEmployeesPulse(onPulse: (updatedAt: number) => void): () => void {
  const pulseRef = ref(rtdb, 'voxcloud/serverPrivate/employeesPulse');
  const unsub = onValue(
    pulseRef,
    (snap) => {
      const val = snap.val();
      const updatedAt = typeof val === 'number' ? val : Number((val as { updatedAt?: number } | null)?.updatedAt || 0);
      if (updatedAt > 0) {
        onPulse(updatedAt);
      }
    },
    () => {
      // Ignore optional RTDB errors
    }
  );
  return () => unsub();
}

