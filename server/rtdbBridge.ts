const DEFAULT_RTDB_URL =
  'https://perestier-default-rtdb.asia-southeast1.firebasedatabase.app';

function getRtdbBaseUrl(): string {
  const raw =
    process.env.FIREBASE_DATABASE_URL ||
    process.env.RTDB_DATABASE_URL ||
    process.env.VITE_RTDB_DATABASE_URL ||
    DEFAULT_RTDB_URL;
  return raw.trim().replace(/^["']|["']$/g, '').replace(/\/$/, '');
}

function sanitizeKey(raw: string): string {
  return (raw || String(Date.now()))
    .replace(/[.#$/[\]\s]+/g, '_')
    .slice(0, 100);
}

/**
 * Best-effort mirror of non-secret Meta webhook events into Firebase Realtime Database
 * so inbound messages/statuses persist even if no agent browser WebSocket is connected.
 */
export async function pushWebhookEventToRtdb(
  event: string,
  payload: Record<string, unknown>
): Promise<void> {
  // Only persist inbox-relevant events (skip ephemeral WebRTC SDP offers)
  if (
    event !== 'webhook:message' &&
    event !== 'webhook:bot_reply' &&
    event !== 'webhook:status' &&
    event !== 'webhook:call_permission'
  ) {
    return;
  }

  const baseUrl = getRtdbBaseUrl();
  if (!baseUrl) return;

  const id = sanitizeKey(`evt_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`);
  const endpoint = `${baseUrl}/voxcloud/webhookQueue/${encodeURIComponent(id)}.json`;

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 2500);
    await fetch(endpoint, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id,
        event,
        payload,
        ts: Date.now(),
      }),
      signal: controller.signal,
    });
    clearTimeout(timeout);
  } catch {
    // Non-blocking mirror: never interfere with live Meta 200 OK webhook handling
  }
}

/**
 * Ephemeral real-time bridge for WhatsApp WebRTC call signaling (offer / answer / terminate / status).
 * Ensures incoming calls and outbound SDP answers reach online agents even when Meta's webhook POST
 * lands on a different Cloud Run container instance or while a browser WebSocket is reconnecting.
 */
export async function pushCallSignalToRtdb(
  event: 'webhook:call_offer' | 'webhook:call_answer' | 'webhook:call_terminate' | 'webhook:call_status',
  payload: Record<string, unknown>,
  targetAgentUid?: string | null
): Promise<void> {
  const baseUrl = getRtdbBaseUrl();
  if (!baseUrl) return;

  const callIdPart = typeof payload.callId === 'string' ? payload.callId.slice(-16) : '';
  const id = sanitizeKey(
    `call_${Date.now()}_${callIdPart}_${Math.random().toString(36).slice(2, 6)}`
  );
  const endpoint = `${baseUrl}/voxcloud/callSignals/${encodeURIComponent(id)}.json`;

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 2500);
    await fetch(endpoint, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id,
        event,
        payload,
        targetAgentUid: targetAgentUid || null,
        ts: Date.now(),
      }),
      signal: controller.signal,
    });
    clearTimeout(timeout);
  } catch {
    // Non-blocking mirror
  }
}

export async function mirrorMetaConfigToRtdb(status: {
  mode: 'live' | 'simulator';
  phoneNumberId: string;
  wabaId: string;
  displayPhoneNumber?: string;
  verifiedName?: string;
  qualityRating?: string;
  source: string;
}): Promise<void> {
  const baseUrl = getRtdbBaseUrl();
  if (!baseUrl) return;

  const endpoint = `${baseUrl}/voxcloud/serverMetaStatus.json`;
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 2500);
    await fetch(endpoint, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: status.mode,
        phoneNumberId: status.phoneNumberId,
        wabaId: status.wabaId,
        displayPhoneNumber: status.displayPhoneNumber || '',
        verifiedName: status.verifiedName || '',
        qualityRating: status.qualityRating || 'UNKNOWN',
        source: status.source,
        updatedAt: Date.now(),
      }),
      signal: controller.signal,
    });
    clearTimeout(timeout);
  } catch {
    // Non-blocking best-effort server status mirror
  }
}

export async function saveActiveFlowToRtdb(flow: unknown): Promise<void> {
  const baseUrl = getRtdbBaseUrl();
  if (!baseUrl) return;

  const endpoint = `${baseUrl}/voxcloud/activeIvrFlow.json`;
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 2500);
    await fetch(endpoint, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        flow: flow || null,
        updatedAt: Date.now(),
      }),
      signal: controller.signal,
    });
    clearTimeout(timeout);
  } catch {
    // Non-blocking best-effort flow persistence
  }
}

export async function loadActiveFlowFromRtdb<T>(): Promise<T | null> {
  const baseUrl = getRtdbBaseUrl();
  if (!baseUrl) return null;

  const endpoint = `${baseUrl}/voxcloud/activeIvrFlow.json`;
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 2500);
    const resp = await fetch(endpoint, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    clearTimeout(timeout);
    if (!resp.ok) return null;
    const data = (await resp.json()) as { flow?: T } | null;
    return data?.flow || null;
  } catch {
    return null;
  }
}

/**
 * Persistent Firebase Realtime Database storage for Webhook Hub connected apps and dispatch logs.
 * Ensures connected app webhooks survive Cloud Run restarts, cold starts, and multi-instance scaling.
 */
export async function loadWebhookHubAppsFromRtdb<T>(): Promise<{
  ok: boolean;
  data: Record<string, T> | T[] | null;
}> {
  const baseUrl = getRtdbBaseUrl();
  if (!baseUrl) return { ok: false, data: null };

  const endpoint = `${baseUrl}/voxcloud/webhookHub/apps.json`;
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3500);
    const resp = await fetch(endpoint, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    clearTimeout(timeout);
    if (!resp.ok) return { ok: false, data: null };
    const data = (await resp.json()) as Record<string, T> | T[] | null;
    return { ok: true, data };
  } catch {
    return { ok: false, data: null };
  }
}

export async function saveWebhookHubAppToRtdb<T>(appId: string, appData: T): Promise<boolean> {
  const baseUrl = getRtdbBaseUrl();
  if (!baseUrl) return false;

  const safeId = sanitizeKey(appId);
  const endpoint = `${baseUrl}/voxcloud/webhookHub/apps/${encodeURIComponent(safeId)}.json`;
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3500);
    const resp = await fetch(endpoint, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(appData),
      signal: controller.signal,
    });
    clearTimeout(timeout);
    return resp.ok;
  } catch {
    return false;
  }
}

export async function saveAllWebhookHubAppsToRtdb<T>(
  appsMap: Record<string, T>
): Promise<boolean> {
  const baseUrl = getRtdbBaseUrl();
  if (!baseUrl) return false;

  const endpoint = `${baseUrl}/voxcloud/webhookHub/apps.json`;
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3500);
    const resp = await fetch(endpoint, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(appsMap),
      signal: controller.signal,
    });
    clearTimeout(timeout);
    return resp.ok;
  } catch {
    return false;
  }
}

export async function deleteWebhookHubAppFromRtdb(appId: string): Promise<boolean> {
  const baseUrl = getRtdbBaseUrl();
  if (!baseUrl) return false;

  const safeId = sanitizeKey(appId);
  const endpoint = `${baseUrl}/voxcloud/webhookHub/apps/${encodeURIComponent(safeId)}.json`;
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3500);
    const resp = await fetch(endpoint, {
      method: 'DELETE',
      signal: controller.signal,
    });
    clearTimeout(timeout);
    return resp.ok;
  } catch {
    return false;
  }
}

export async function loadWebhookHubLogsFromRtdb<T>(): Promise<{
  ok: boolean;
  data: Record<string, T> | T[] | null;
}> {
  const baseUrl = getRtdbBaseUrl();
  if (!baseUrl) return { ok: false, data: null };

  const endpoint = `${baseUrl}/voxcloud/webhookHub/logs.json`;
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3500);
    const resp = await fetch(endpoint, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    clearTimeout(timeout);
    if (!resp.ok) return { ok: false, data: null };
    const data = (await resp.json()) as Record<string, T> | T[] | null;
    return { ok: true, data };
  } catch {
    return { ok: false, data: null };
  }
}

export async function saveWebhookHubLogsToRtdb<T>(logs: T[]): Promise<boolean> {
  const baseUrl = getRtdbBaseUrl();
  if (!baseUrl) return false;

  const endpoint = `${baseUrl}/voxcloud/webhookHub/logs.json`;
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3500);
    const resp = await fetch(endpoint, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(logs.slice(0, 100)),
      signal: controller.signal,
    });
    clearTimeout(timeout);
    return resp.ok;
  } catch {
    return false;
  }
}

export async function getWebhookHubPulseFromRtdb(): Promise<number | null> {
  const baseUrl = getRtdbBaseUrl();
  if (!baseUrl) return null;

  const endpoint = `${baseUrl}/voxcloud/webhookHub/updatedAt.json`;
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 2500);
    const resp = await fetch(endpoint, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    clearTimeout(timeout);
    if (!resp.ok) return null;
    const val = await resp.json();
    return typeof val === 'number' && Number.isFinite(val) ? val : null;
  } catch {
    return null;
  }
}

export async function touchWebhookHubPulseInRtdb(ts = Date.now()): Promise<void> {
  const baseUrl = getRtdbBaseUrl();
  if (!baseUrl) return;

  const endpoint = `${baseUrl}/voxcloud/webhookHub/updatedAt.json`;
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 2500);
    await fetch(endpoint, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(ts),
      signal: controller.signal,
    });
    clearTimeout(timeout);
  } catch {
    // Non-blocking pulse update
  }
}

export async function loadWebhookHubEventsFromRtdb<T>(): Promise<{
  ok: boolean;
  data: Record<string, T> | T[] | null;
}> {
  const baseUrl = getRtdbBaseUrl();
  if (!baseUrl) return { ok: false, data: null };

  const endpoint = `${baseUrl}/voxcloud/webhookHub/liveEvents.json`;
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3500);
    const resp = await fetch(endpoint, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    clearTimeout(timeout);
    if (!resp.ok) return { ok: false, data: null };
    const data = (await resp.json()) as Record<string, T> | T[] | null;
    return { ok: true, data };
  } catch {
    return { ok: false, data: null };
  }
}

export async function saveWebhookHubEventsToRtdb<T>(events: T[]): Promise<boolean> {
  const baseUrl = getRtdbBaseUrl();
  if (!baseUrl) return false;

  const endpoint = `${baseUrl}/voxcloud/webhookHub/liveEvents.json`;
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3500);
    const resp = await fetch(endpoint, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(events.slice(0, 120)),
      signal: controller.signal,
    });
    clearTimeout(timeout);
    return resp.ok;
  } catch {
    return false;
  }
}


