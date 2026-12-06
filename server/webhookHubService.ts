import crypto from 'crypto';
import fs from 'fs';
import { getVoxCloudDataPath } from './storagePaths.ts';
import {
  deleteWebhookHubAppFromRtdb,
  getWebhookHubPulseFromRtdb,
  loadWebhookHubAppsFromRtdb,
  loadWebhookHubEventsFromRtdb,
  loadWebhookHubLogsFromRtdb,
  saveAllWebhookHubAppsToRtdb,
  saveWebhookHubAppToRtdb,
  saveWebhookHubEventsToRtdb,
  saveWebhookHubLogsToRtdb,
  touchWebhookHubPulseInRtdb,
} from './rtdbBridge.ts';

export type WebhookEventFilter = 'all' | 'messages' | 'statuses' | 'media' | 'calls';

export interface ConnectedAppEndpoint {
  id: string;
  name: string;
  webhookUrl: string;
  secretToken?: string;
  eventFilter: WebhookEventFilter;
  active: boolean;
  createdAt: number;
  lastDispatchedAt?: number;
  lastStatus?: 'success' | 'failed';
  lastStatusCode?: number;
  lastError?: string;
  totalDispatched: number;
  totalFailed: number;
}

export interface WebhookDispatchLog {
  id: string;
  appId: string;
  appName: string;
  webhookUrl: string;
  eventType: string;
  phoneNumberId?: string;
  contactPhone?: string;
  contactName?: string;
  preview?: string;
  statusCode: number;
  ok: boolean;
  durationMs: number;
  error?: string;
  timestamp: number;
}

export type WebhookLiveEventKind = 'customer_response' | 'outbound_message' | 'status_update';

export interface WebhookLiveEvent {
  id: string;
  kind: WebhookLiveEventKind;
  direction: 'inbound' | 'outbound' | 'status';
  contactPhone: string;
  contactName: string;
  messageType: string;
  body: string;
  source: string;
  waMessageId?: string;
  status?: string;
  errorMessage?: string;
  replyToMessageId?: string;
  replyToBody?: string;
  replyToSender?: string;
  buttonTitle?: string;
  buttonPayload?: string;
  templateName?: string;
  phoneNumberId?: string;
  timestamp: number;
}

const HUB_STORE_FILE = getVoxCloudDataPath('voxcloud_webhook_hub_apps.json');
const HUB_LOGS_FILE = getVoxCloudDataPath('voxcloud_webhook_hub_logs.json');
const HUB_EVENTS_FILE = getVoxCloudDataPath('voxcloud_webhook_hub_events.json');
const PULSE_CHECK_TTL_MS = 1000;

let connectedApps: ConnectedAppEndpoint[] = [];
let dispatchLogs: WebhookDispatchLog[] = [];
let liveEvents: WebhookLiveEvent[] = [];
let hubHydrated = false;
let hubHydratePromise: Promise<void> | null = null;
let lastPulseCheckAt = 0;
let lastKnownPulse = 0;

function isPrivateOrBlockedHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host === '0.0.0.0' ||
    host === '::' ||
    host === '::1' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.localhost')
  ) {
    return true;
  }

  // Block IPv4 loopback, private RFC1918, link-local/metadata (169.254.x.x), CGNAT (100.64.0.0/10)
  const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const [a, b] = [Number(ipv4Match[1]), Number(ipv4Match[2])];
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }

  // Block IPv6 private / link-local / mapped addresses
  if (host.includes(':')) {
    if (
      host.startsWith('fc') ||
      host.startsWith('fd') ||
      host.startsWith('fe80') ||
      host.startsWith('::ffff:')
    ) {
      return true;
    }
  }

  return false;
}

export function validateConnectedAppWebhookUrl(rawUrl: string): string {
  const cleaned = String(rawUrl || '').trim();
  if (!cleaned) {
    throw new Error('Webhook URL is required.');
  }
  let parsed: URL;
  try {
    parsed = new URL(cleaned);
  } catch {
    throw new Error('Invalid Webhook URL. Enter a full https:// endpoint URL.');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Webhook URL must start with https:// or http://.');
  }
  if (isPrivateOrBlockedHost(parsed.hostname)) {
    throw new Error(
      'Private, localhost, and internal network URLs are blocked for security. Use a public https:// webhook URL.'
    );
  }
  return parsed.toString();
}

function normalizeEventFilter(val: unknown): WebhookEventFilter {
  if (val === 'messages' || val === 'statuses' || val === 'media' || val === 'calls') {
    return val;
  }
  return 'all';
}

function normalizeAppsCollection(
  raw: Record<string, ConnectedAppEndpoint> | ConnectedAppEndpoint[] | null | undefined
): ConnectedAppEndpoint[] {
  if (!raw || typeof raw !== 'object') return [];
  const items = Array.isArray(raw) ? raw : Object.values(raw);
  const deduped = new Map<string, ConnectedAppEndpoint>();

  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    if (typeof item.id !== 'string' || !item.id.trim()) continue;
    if (typeof item.webhookUrl !== 'string' || !item.webhookUrl.trim()) continue;
    if (item.webhookUrl.includes('webhook.site/#!/view/sample-crm-endpoint')) continue;

    deduped.set(item.id, {
      id: item.id,
      name: typeof item.name === 'string' && item.name.trim() ? item.name.trim().slice(0, 120) : 'Connected App',
      webhookUrl: item.webhookUrl.trim(),
      ...(typeof item.secretToken === 'string' && item.secretToken.trim()
        ? { secretToken: item.secretToken.trim().slice(0, 200) }
        : {}),
      eventFilter: normalizeEventFilter(item.eventFilter),
      active: item.active !== false,
      createdAt: typeof item.createdAt === 'number' && Number.isFinite(item.createdAt) ? item.createdAt : Date.now(),
      ...(typeof item.lastDispatchedAt === 'number' ? { lastDispatchedAt: item.lastDispatchedAt } : {}),
      ...(item.lastStatus === 'success' || item.lastStatus === 'failed'
        ? { lastStatus: item.lastStatus }
        : {}),
      ...(typeof item.lastStatusCode === 'number' ? { lastStatusCode: item.lastStatusCode } : {}),
      ...(typeof item.lastError === 'string' && item.lastError ? { lastError: item.lastError } : {}),
      totalDispatched: typeof item.totalDispatched === 'number' && Number.isFinite(item.totalDispatched) ? item.totalDispatched : 0,
      totalFailed: typeof item.totalFailed === 'number' && Number.isFinite(item.totalFailed) ? item.totalFailed : 0,
    });
  }

  return Array.from(deduped.values()).sort((a, b) => b.createdAt - a.createdAt);
}

function normalizeLogsCollection(
  raw: Record<string, WebhookDispatchLog> | WebhookDispatchLog[] | null | undefined
): WebhookDispatchLog[] {
  if (!raw || typeof raw !== 'object') return [];
  const items = Array.isArray(raw) ? raw : Object.values(raw);
  return items
    .filter((l): l is WebhookDispatchLog => Boolean(l && typeof l === 'object' && typeof l.id === 'string'))
    .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0))
    .slice(0, 100);
}

function loadAppsLocal(): void {
  try {
    if (fs.existsSync(HUB_STORE_FILE)) {
      const raw = fs.readFileSync(HUB_STORE_FILE, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        connectedApps = normalizeAppsCollection(parsed);
      }
    }
  } catch {
    // Ignore local cache read error
  }
}

function saveAppsLocal(): void {
  try {
    fs.writeFileSync(HUB_STORE_FILE, JSON.stringify(connectedApps, null, 2), 'utf8');
  } catch {
    // Best-effort local disk cache
  }
}

function loadLogsLocal(): void {
  try {
    if (fs.existsSync(HUB_LOGS_FILE)) {
      const raw = fs.readFileSync(HUB_LOGS_FILE, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        dispatchLogs = normalizeLogsCollection(parsed);
      }
    }
  } catch {
    // Ignore local cache read error
  }
}

function saveLogsLocal(): void {
  try {
    fs.writeFileSync(HUB_LOGS_FILE, JSON.stringify(dispatchLogs.slice(0, 100), null, 2), 'utf8');
  } catch {
    // Best-effort local disk cache
  }
}

function normalizeEventsCollection(
  raw: Record<string, WebhookLiveEvent> | WebhookLiveEvent[] | null | undefined
): WebhookLiveEvent[] {
  if (!raw || typeof raw !== 'object') return [];
  const items = Array.isArray(raw) ? raw : Object.values(raw);
  const deduped = new Map<string, WebhookLiveEvent>();
  for (const item of items) {
    if (!item || typeof item !== 'object' || typeof item.id !== 'string') continue;
    deduped.set(item.id, item);
  }
  return Array.from(deduped.values())
    .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0))
    .slice(0, 120);
}

function loadEventsLocal(): void {
  try {
    if (fs.existsSync(HUB_EVENTS_FILE)) {
      const raw = fs.readFileSync(HUB_EVENTS_FILE, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        liveEvents = normalizeEventsCollection(parsed);
      }
    }
  } catch {
    // Ignore local cache read error
  }
}

function saveEventsLocal(): void {
  try {
    fs.writeFileSync(HUB_EVENTS_FILE, JSON.stringify(liveEvents.slice(0, 120), null, 2), 'utf8');
  } catch {
    // Best-effort local disk cache
  }
}

function toAppsMap(list: ConnectedAppEndpoint[]): Record<string, ConnectedAppEndpoint> {
  const map: Record<string, ConnectedAppEndpoint> = {};
  for (const app of list) {
    map[app.id] = app;
  }
  return map;
}

loadAppsLocal();
loadLogsLocal();
loadEventsLocal();

export async function ensureWebhookHubHydrated(forceRefresh = false): Promise<void> {
  const now = Date.now();
  if (hubHydrated && !forceRefresh) {
    if (now - lastPulseCheckAt < PULSE_CHECK_TTL_MS) {
      return;
    }
    lastPulseCheckAt = now;
    const remotePulse = await getWebhookHubPulseFromRtdb();
    if (remotePulse === null || remotePulse <= lastKnownPulse) {
      return;
    }
    forceRefresh = true;
  }

  if (hubHydratePromise && !forceRefresh) {
    return hubHydratePromise;
  }

  const run = (async () => {
    const wasHydrated = hubHydrated;
    if (!wasHydrated) {
      loadAppsLocal();
      loadLogsLocal();
      loadEventsLocal();
    }

    const [appsRes, logsRes, eventsRes, remotePulse] = await Promise.all([
      loadWebhookHubAppsFromRtdb<ConnectedAppEndpoint>(),
      loadWebhookHubLogsFromRtdb<WebhookDispatchLog>(),
      loadWebhookHubEventsFromRtdb<WebhookLiveEvent>(),
      getWebhookHubPulseFromRtdb(),
    ]);

    if (appsRes.ok) {
      const remoteApps = normalizeAppsCollection(appsRes.data);
      if (!wasHydrated && appsRes.data === null && connectedApps.length > 0) {
        // One-time migration of any existing local-only apps up to Firebase Realtime Database
        const migrated = await saveAllWebhookHubAppsToRtdb(toAppsMap(connectedApps));
        if (migrated) {
          const ts = Date.now();
          lastKnownPulse = ts;
          void touchWebhookHubPulseInRtdb(ts);
        }
      } else {
        connectedApps = remoteApps;
        saveAppsLocal();
      }
      hubHydrated = true;
      lastPulseCheckAt = Date.now();
      if (remotePulse !== null && remotePulse > lastKnownPulse) {
        lastKnownPulse = remotePulse;
      }
    }

    if (logsRes.ok) {
      const remoteLogs = normalizeLogsCollection(logsRes.data);
      if (!wasHydrated && logsRes.data === null && dispatchLogs.length > 0) {
        void saveWebhookHubLogsToRtdb(dispatchLogs);
      } else {
        dispatchLogs = remoteLogs;
        saveLogsLocal();
      }
    }

    if (eventsRes.ok) {
      const remoteEvents = normalizeEventsCollection(eventsRes.data);
      if (!wasHydrated && eventsRes.data === null && liveEvents.length > 0) {
        void saveWebhookHubEventsToRtdb(liveEvents);
      } else {
        liveEvents = remoteEvents;
        saveEventsLocal();
      }
    }
  })();

  hubHydratePromise = run;
  try {
    await run;
  } finally {
    if (hubHydratePromise === run) {
      hubHydratePromise = null;
    }
  }
}

export async function listConnectedApps(forceRefresh = false): Promise<ConnectedAppEndpoint[]> {
  await ensureWebhookHubHydrated(forceRefresh);
  return [...connectedApps].sort((a, b) => b.createdAt - a.createdAt);
}

export async function addConnectedApp(input: {
  name: string;
  webhookUrl: string;
  secretToken?: string;
  eventFilter?: WebhookEventFilter;
  active?: boolean;
}): Promise<{ app: ConnectedAppEndpoint; persistedToRtdb: boolean }> {
  await ensureWebhookHubHydrated(true);
  const validUrl = validateConnectedAppWebhookUrl(input.webhookUrl);
  const validFilter = normalizeEventFilter(input.eventFilter);
  const cleanSecret = input.secretToken?.trim().slice(0, 200) || undefined;

  const newApp: ConnectedAppEndpoint = {
    id: `app_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
    name: input.name.trim().slice(0, 120),
    webhookUrl: validUrl,
    ...(cleanSecret ? { secretToken: cleanSecret } : {}),
    eventFilter: validFilter,
    active: input.active ?? true,
    createdAt: Date.now(),
    totalDispatched: 0,
    totalFailed: 0,
  };
  connectedApps.push(newApp);
  saveAppsLocal();

  const persistedToRtdb = await saveWebhookHubAppToRtdb(newApp.id, newApp);
  const now = Date.now();
  lastKnownPulse = now;
  lastPulseCheckAt = now;
  if (persistedToRtdb) {
    void touchWebhookHubPulseInRtdb(now);
  }
  return { app: newApp, persistedToRtdb };
}

export async function updateConnectedApp(
  id: string,
  updates: Partial<{
    name: string;
    webhookUrl: string;
    secretToken: string;
    eventFilter: WebhookEventFilter;
    active: boolean;
  }>
): Promise<{ app: ConnectedAppEndpoint; persistedToRtdb: boolean } | null> {
  await ensureWebhookHubHydrated(true);
  const idx = connectedApps.findIndex((a) => a.id === id);
  if (idx === -1) return null;

  const existing = connectedApps[idx];
  const nextUrl =
    updates.webhookUrl !== undefined
      ? validateConnectedAppWebhookUrl(updates.webhookUrl)
      : existing.webhookUrl;
  const nextSecret =
    updates.secretToken !== undefined
      ? updates.secretToken.trim().slice(0, 200) || undefined
      : existing.secretToken;

  const updatedApp: ConnectedAppEndpoint = {
    ...existing,
    name: updates.name !== undefined ? updates.name.trim().slice(0, 120) : existing.name,
    webhookUrl: nextUrl,
    eventFilter:
      updates.eventFilter !== undefined &&
      ['all', 'messages', 'statuses', 'media', 'calls'].includes(updates.eventFilter)
        ? updates.eventFilter
        : existing.eventFilter,
    active: updates.active !== undefined ? Boolean(updates.active) : existing.active,
  };
  if (nextSecret) {
    updatedApp.secretToken = nextSecret;
  } else {
    delete updatedApp.secretToken;
  }

  connectedApps[idx] = updatedApp;
  saveAppsLocal();

  const persistedToRtdb = await saveWebhookHubAppToRtdb(updatedApp.id, updatedApp);
  const now = Date.now();
  lastKnownPulse = now;
  lastPulseCheckAt = now;
  if (persistedToRtdb) {
    void touchWebhookHubPulseInRtdb(now);
  }
  return { app: updatedApp, persistedToRtdb };
}

export async function deleteConnectedApp(
  id: string
): Promise<{ deleted: boolean; persistedToRtdb: boolean }> {
  await ensureWebhookHubHydrated(true);
  const initialLen = connectedApps.length;
  connectedApps = connectedApps.filter((a) => a.id !== id);
  if (connectedApps.length !== initialLen) {
    saveAppsLocal();
    const persistedToRtdb = await deleteWebhookHubAppFromRtdb(id);
    const now = Date.now();
    lastKnownPulse = now;
    lastPulseCheckAt = now;
    if (persistedToRtdb) {
      void touchWebhookHubPulseInRtdb(now);
    }
    return { deleted: true, persistedToRtdb };
  }
  return { deleted: false, persistedToRtdb: true };
}

export async function listWebhookDispatchLogs(forceRefresh = false): Promise<WebhookDispatchLog[]> {
  await ensureWebhookHubHydrated(forceRefresh);
  return dispatchLogs.slice(0, 60);
}

export async function listWebhookLiveEvents(forceRefresh = false): Promise<WebhookLiveEvent[]> {
  await ensureWebhookHubHydrated(forceRefresh);
  return liveEvents.slice(0, 100);
}

function safeTokenEquals(a: string, b: string): boolean {
  if (!a || !b) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export async function findConnectedAppBySecret(secret: string): Promise<ConnectedAppEndpoint | null> {
  const clean = String(secret || '').trim();
  if (!clean) return null;
  await ensureWebhookHubHydrated();
  return connectedApps.find((a) => a.active && safeTokenEquals((a.secretToken || '').trim(), clean)) || null;
}

export async function findConnectedAppByKey(appKey: string): Promise<ConnectedAppEndpoint | null> {
  const clean = String(appKey || '').trim();
  if (!clean) return null;
  await ensureWebhookHubHydrated();
  const slug = clean.toLowerCase().replace(/[^a-z0-9_-]+/g, '-');
  return (
    connectedApps.find((a) => a.active && a.id === clean) ||
    connectedApps.find(
      (a) =>
        a.active &&
        a.name
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9_-]+/g, '-') === slug
    ) ||
    connectedApps.find((a) => a.active && safeTokenEquals((a.secretToken || '').trim(), clean)) ||
    null
  );
}

export function recordWebhookLiveEvent(
  input: Omit<WebhookLiveEvent, 'id' | 'timestamp'> & { id?: string; timestamp?: number }
): WebhookLiveEvent {
  const evt: WebhookLiveEvent = {
    ...input,
    id: input.id || `wevt_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
    timestamp: input.timestamp || Date.now(),
    contactPhone: (input.contactPhone || '').slice(0, 32),
    contactName: (input.contactName || input.contactPhone || 'Customer').slice(0, 120),
    body: (input.body || '').slice(0, 1200),
    ...(input.replyToBody ? { replyToBody: input.replyToBody.slice(0, 500) } : {}),
    ...(input.errorMessage ? { errorMessage: input.errorMessage.slice(0, 300) } : {}),
  };

  // Deduplicate by waMessageId + kind if already recorded
  if (evt.waMessageId) {
    const existingIdx = liveEvents.findIndex(
      (e) => e.waMessageId === evt.waMessageId && e.kind === evt.kind
    );
    if (existingIdx !== -1) {
      liveEvents[existingIdx] = { ...liveEvents[existingIdx], ...evt };
    } else {
      liveEvents.unshift(evt);
    }
  } else {
    liveEvents.unshift(evt);
  }

  if (liveEvents.length > 120) {
    liveEvents = liveEvents.slice(0, 120);
  }
  saveEventsLocal();
  void saveWebhookHubEventsToRtdb(liveEvents).then((saved) => {
    if (saved) {
      const now = Date.now();
      lastKnownPulse = now;
      void touchWebhookHubPulseInRtdb(now);
    }
  });
  return evt;
}

export function updateWebhookLiveEventStatus(
  waMessageId: string,
  status: string,
  errorMessage?: string
): boolean {
  if (!waMessageId) return false;
  const idx = liveEvents.findIndex(
    (e) => e.waMessageId === waMessageId && e.kind === 'outbound_message'
  );
  if (idx === -1) return false;
  liveEvents[idx] = {
    ...liveEvents[idx],
    status,
    ...(errorMessage ? { errorMessage: errorMessage.slice(0, 300) } : {}),
  };
  saveEventsLocal();
  void saveWebhookHubEventsToRtdb(liveEvents).then((saved) => {
    if (saved) {
      const now = Date.now();
      lastKnownPulse = now;
      void touchWebhookHubPulseInRtdb(now);
    }
  });
  return true;
}

async function recordDispatchLog(log: WebhookDispatchLog): Promise<void> {
  dispatchLogs.unshift(log);
  if (dispatchLogs.length > 100) {
    dispatchLogs = dispatchLogs.slice(0, 100);
  }
  saveLogsLocal();
  try {
    const saved = await saveWebhookHubLogsToRtdb(dispatchLogs);
    if (saved) {
      const now = Date.now();
      lastKnownPulse = now;
      await touchWebhookHubPulseInRtdb(now);
    }
  } catch {
    // Non-blocking RTDB failure
  }
}

function analyzePayloadCategories(
  eventType: string,
  payload: unknown
): {
  hasMessages: boolean;
  hasStatuses: boolean;
  hasMedia: boolean;
  hasCalls: boolean;
  phoneNumberId?: string;
  contactPhone?: string;
  contactName?: string;
  preview?: string;
} {
  let hasMessages = eventType === 'smb_message_echoes';
  let hasStatuses = false;
  let hasMedia = false;
  let hasCalls = eventType === 'calls';
  let phoneNumberId: string | undefined;
  let contactPhone: string | undefined;
  let contactName: string | undefined;
  let preview: string | undefined;

  const body = payload as {
    entry?: Array<{
      changes?: Array<{
        field?: string;
        value?: {
          metadata?: { phone_number_id?: string };
          contacts?: Array<{ wa_id?: string; profile?: { name?: string } }>;
          messages?: Array<Record<string, unknown>>;
          message_echoes?: Array<Record<string, unknown>>;
          statuses?: Array<{ id?: string; status?: string; recipient_id?: string }>;
          calls?: Array<{ from?: string; event?: string }>;
        };
      }>;
    }>;
  };

  if (Array.isArray(body?.entry)) {
    for (const entry of body.entry) {
      for (const ch of entry?.changes || []) {
        const val = ch?.value;
        if (!phoneNumberId && val?.metadata?.phone_number_id) {
          phoneNumberId = String(val.metadata.phone_number_id).trim();
        }
        if (!contactName && Array.isArray(val?.contacts) && val.contacts[0]?.profile?.name) {
          contactName = String(val.contacts[0].profile.name).trim();
        }
        if (ch?.field === 'calls' || (Array.isArray(val?.calls) && val.calls.length > 0)) {
          hasCalls = true;
          const firstCall = val?.calls?.[0];
          if (!contactPhone && firstCall?.from) contactPhone = `+${String(firstCall.from).replace(/^\+/, '')}`;
          if (!preview && firstCall?.event) preview = `Call ${firstCall.event}`;
        }
        if (Array.isArray(val?.statuses) && val.statuses.length > 0) {
          hasStatuses = true;
          const st = val.statuses[0];
          if (!contactPhone && st?.recipient_id) contactPhone = `+${String(st.recipient_id).replace(/^\+/, '')}`;
          if (!preview && st?.status) preview = `Delivery status: ${st.status}`;
        }
        if (Array.isArray(val?.message_echoes) && val.message_echoes.length > 0) {
          hasMessages = true;
          const echo = val.message_echoes[0];
          if (!contactPhone && echo?.to) contactPhone = `+${String(echo.to).replace(/^\+/, '')}`;
          if (!preview) {
            const textBody = (echo?.text as { body?: string } | undefined)?.body;
            const tplName = (echo?.template as { name?: string } | undefined)?.name;
            preview = textBody
              ? `Sent: ${textBody.slice(0, 100)}`
              : tplName
              ? `Template: ${tplName}`
              : `Outbound ${String(echo?.type || 'message')}`;
          }
          if (
            val.message_echoes.some((m) =>
              ['image', 'video', 'document', 'audio', 'sticker'].includes(String(m?.type || ''))
            )
          ) {
            hasMedia = true;
          }
        }
        if (Array.isArray(val?.messages) && val.messages.length > 0) {
          hasMessages = true;
          const msg = val.messages[0];
          if (!contactPhone && msg?.from) contactPhone = `+${String(msg.from).replace(/^\+/, '')}`;
          if (!preview) {
            const msgType = String(msg?.type || 'text');
            if (msgType === 'text') {
              preview = String((msg?.text as { body?: string } | undefined)?.body || '').slice(0, 120);
            } else if (msgType === 'button') {
              const btn = msg?.button as { text?: string; payload?: string } | undefined;
              preview = `Button: ${btn?.text || btn?.payload || 'Clicked'}`;
            } else if (msgType === 'interactive') {
              const inter = msg?.interactive as {
                button_reply?: { title?: string };
                list_reply?: { title?: string };
              } | undefined;
              preview = `Reply: ${inter?.button_reply?.title || inter?.list_reply?.title || 'Interactive'}`;
            } else {
              preview = `Customer sent ${msgType}`;
            }
          }
          if (
            val.messages.some((m) =>
              ['image', 'video', 'document', 'audio', 'sticker'].includes(String(m?.type || ''))
            )
          ) {
            hasMedia = true;
          }
        }
      }
    }
  }

  return { hasMessages, hasStatuses, hasMedia, hasCalls, phoneNumberId, contactPhone, contactName, preview };
}

function doesFilterMatch(
  filter: WebhookEventFilter,
  categories: ReturnType<typeof analyzePayloadCategories>
): boolean {
  if (filter === 'all') return true;
  if (filter === 'messages') return categories.hasMessages;
  if (filter === 'statuses') return categories.hasStatuses;
  if (filter === 'media') return categories.hasMedia;
  if (filter === 'calls') return categories.hasCalls;
  return true;
}

export interface WebhookDispatchOptions {
  phoneNumberId?: string;
  rawBody?: Buffer;
  originalSignature?: string;
  originalSha1Signature?: string;
  fallbackAppSecret?: string;
}

export async function dispatchWebhookToConnectedApps(
  eventType: string,
  payload: unknown,
  options?: string | WebhookDispatchOptions
): Promise<void> {
  await ensureWebhookHubHydrated();
  const opts: WebhookDispatchOptions =
    typeof options === 'string' ? { phoneNumberId: options } : options || {};
  const categories = analyzePayloadCategories(eventType, payload);
  const phoneNumberId = opts.phoneNumberId || categories.phoneNumberId;

  const activeApps = connectedApps.filter(
    (app) => app.active && doesFilterMatch(app.eventFilter, categories)
  );
  if (activeApps.length === 0) return;

  // Preserve exact raw byte buffer so Meta's X-Hub-Signature-256 matches bit-for-bit
  const bodyBuffer = opts.rawBody
    ? Buffer.from(opts.rawBody)
    : Buffer.from(JSON.stringify(payload), 'utf8');
  const timestamp = Date.now();

  await Promise.allSettled(
    activeApps.map(async (app) => {
      const start = Date.now();
      let statusCode = 0;
      let ok = false;
      let errorMsg: string | undefined;

      try {
        const safeUrl = validateConnectedAppWebhookUrl(app.webhookUrl);
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
          'User-Agent': 'VoxCloud-WebhookHub/1.0',
          'X-VoxCloud-Event': eventType,
          'X-VoxCloud-Timestamp': String(timestamp),
          ...(phoneNumberId ? { 'X-VoxCloud-Phone-Number-Id': phoneNumberId } : {}),
        };

        const customSecret = (app.secretToken || '').trim();
        let hasSigningHeader = false;
        if (customSecret) {
          const sig = crypto
            .createHmac('sha256', customSecret)
            .update(bodyBuffer)
            .digest('hex');
          headers['X-Hub-Signature-256'] = `sha256=${sig}`;
          headers['X-VoxCloud-Signature'] = sig;
          hasSigningHeader = true;
        } else if (opts.originalSignature) {
          headers['X-Hub-Signature-256'] = opts.originalSignature;
          if (opts.originalSha1Signature) {
            headers['X-Hub-Signature'] = opts.originalSha1Signature;
          }
          hasSigningHeader = true;
        } else if (opts.fallbackAppSecret) {
          const sig = crypto
            .createHmac('sha256', opts.fallbackAppSecret)
            .update(bodyBuffer)
            .digest('hex');
          headers['X-Hub-Signature-256'] = `sha256=${sig}`;
          headers['X-VoxCloud-Signature'] = sig;
          hasSigningHeader = true;
        }

        // Up to 2 attempts so cold-starting target apps (502/503/504/429/network reset) never drop a customer reply
        for (let attempt = 0; attempt < 2; attempt += 1) {
          try {
            const resp = await fetch(safeUrl, {
              method: 'POST',
              headers,
              body: bodyBuffer,
              signal: AbortSignal.timeout(8000),
            });
            statusCode = resp.status;
            ok = resp.ok;
            if (ok) {
              errorMsg = undefined;
              break;
            }
            const text = await resp.text().catch(() => '');
            const sigHint =
              resp.status === 401 && !hasSigningHeader
                ? ' (No App Secret configured — X-Hub-Signature-256 not sent)'
                : resp.status === 401
                ? ' (Check that App Secret matches the target app)'
                : '';
            errorMsg = `HTTP ${resp.status}: ${text.slice(0, 220)}${sigHint}`;

            const isTransient = [429, 500, 502, 503, 504].includes(resp.status);
            if (!isTransient || attempt === 1) {
              break;
            }
          } catch (attemptErr) {
            errorMsg = attemptErr instanceof Error ? attemptErr.message : 'Network error';
            if (attempt === 1) break;
          }
          await new Promise((r) => setTimeout(r, 500));
        }
      } catch (err) {
        errorMsg = err instanceof Error ? err.message : 'Network error';
      }

      const durationMs = Date.now() - start;

      // Update app telemetry & persist to RTDB before Cloud Run closes the webhook request
      const idx = connectedApps.findIndex((a) => a.id === app.id);
      if (idx !== -1) {
        connectedApps[idx].lastDispatchedAt = timestamp;
        connectedApps[idx].lastStatus = ok ? 'success' : 'failed';
        connectedApps[idx].lastStatusCode = statusCode;
        if (errorMsg) {
          connectedApps[idx].lastError = errorMsg;
        } else {
          delete connectedApps[idx].lastError;
        }
        connectedApps[idx].totalDispatched += 1;
        if (!ok) connectedApps[idx].totalFailed += 1;
        saveAppsLocal();
        await saveWebhookHubAppToRtdb(connectedApps[idx].id, connectedApps[idx]).catch(() => false);
      }

      await recordDispatchLog({
        id: `log_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
        appId: app.id,
        appName: app.name,
        webhookUrl: app.webhookUrl,
        eventType,
        phoneNumberId,
        ...(categories.contactPhone ? { contactPhone: categories.contactPhone } : {}),
        ...(categories.contactName ? { contactName: categories.contactName } : {}),
        ...(categories.preview ? { preview: categories.preview } : {}),
        statusCode,
        ok,
        durationMs,
        error: errorMsg,
        timestamp,
      });
    })
  );
}

export async function testConnectedAppWebhook(
  id: string,
  options?: { fallbackAppSecret?: string; activePhoneNumberId?: string }
): Promise<WebhookDispatchLog | null> {
  await ensureWebhookHubHydrated(true);
  const app = connectedApps.find((a) => a.id === id);
  if (!app) return null;

  const testPhoneId = (options?.activePhoneNumberId || '').trim() || 'TEST_PHONE_ID';
  const testPayload = {
    object: 'whatsapp_business_account',
    voxcloud_test: true,
    timestamp: Date.now(),
    entry: [
      {
        id: 'TEST_WABA_ID',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: {
                display_phone_number: '+15550001234',
                phone_number_id: testPhoneId,
              },
              contacts: [{ profile: { name: 'VoxCloud Test Ping' }, wa_id: '15550009999' }],
              messages: [
                {
                  from: '15550009999',
                  id: `wamid.test_${Date.now()}`,
                  timestamp: String(Math.floor(Date.now() / 1000)),
                  text: { body: 'Webhook Hub connectivity test ping from VoxCloud!' },
                  type: 'text',
                },
              ],
            },
          },
        ],
      },
    ],
  };

  const rawBody = JSON.stringify(testPayload);
  const start = Date.now();
  let statusCode = 0;
  let ok = false;
  let errorMsg: string | undefined;

  try {
    const safeUrl = validateConnectedAppWebhookUrl(app.webhookUrl);
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'User-Agent': 'VoxCloud-WebhookHub/1.0',
      'X-VoxCloud-Event': 'test_ping',
      'X-VoxCloud-Timestamp': String(Date.now()),
      ...(testPhoneId ? { 'X-VoxCloud-Phone-Number-Id': testPhoneId } : {}),
    };

    const signingSecret = (app.secretToken || '').trim() || (options?.fallbackAppSecret || '').trim();
    if (signingSecret) {
      const sig = crypto
        .createHmac('sha256', signingSecret)
        .update(rawBody)
        .digest('hex');
      headers['X-Hub-Signature-256'] = `sha256=${sig}`;
      headers['X-VoxCloud-Signature'] = sig;
    }

    const resp = await fetch(safeUrl, {
      method: 'POST',
      headers,
      body: rawBody,
      signal: AbortSignal.timeout(8000),
    });
    statusCode = resp.status;
    ok = resp.ok;
    if (!ok) {
      const text = await resp.text().catch(() => '');
      const sigHint =
        resp.status === 401 && !signingSecret
          ? ' (No App Secret set — X-Hub-Signature-256 header was not sent)'
          : '';
      errorMsg = `HTTP ${resp.status}: ${text.slice(0, 180)}${sigHint}`;
    }
  } catch (err) {
    errorMsg = err instanceof Error ? err.message : 'Network error';
  }

  const durationMs = Date.now() - start;
  const log: WebhookDispatchLog = {
    id: `log_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
    appId: app.id,
    appName: app.name,
    webhookUrl: app.webhookUrl,
    eventType: 'test_ping',
    contactName: 'VoxCloud Test Ping',
    preview: 'Webhook Hub connectivity test ping',
    statusCode,
    ok,
    durationMs,
    error: errorMsg,
    timestamp: Date.now(),
  };

  const idx = connectedApps.findIndex((a) => a.id === app.id);
  if (idx !== -1) {
    connectedApps[idx].lastDispatchedAt = log.timestamp;
    connectedApps[idx].lastStatus = ok ? 'success' : 'failed';
    connectedApps[idx].lastStatusCode = statusCode;
    if (errorMsg) {
      connectedApps[idx].lastError = errorMsg;
    } else {
      delete connectedApps[idx].lastError;
    }
    connectedApps[idx].totalDispatched += 1;
    if (!ok) connectedApps[idx].totalFailed += 1;
    saveAppsLocal();
    await saveWebhookHubAppToRtdb(connectedApps[idx].id, connectedApps[idx]).catch(() => false);
  }

  await recordDispatchLog(log);
  return log;
}
