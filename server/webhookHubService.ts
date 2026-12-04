import crypto from 'crypto';
import fs from 'fs';
import { getVoxCloudDataPath } from './storagePaths.ts';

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
  statusCode: number;
  ok: boolean;
  durationMs: number;
  error?: string;
  timestamp: number;
}

const HUB_STORE_FILE = getVoxCloudDataPath('voxcloud_webhook_hub_apps.json');
const HUB_LOGS_FILE = getVoxCloudDataPath('voxcloud_webhook_hub_logs.json');

let connectedApps: ConnectedAppEndpoint[] = [];
let dispatchLogs: WebhookDispatchLog[] = [];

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

function loadApps(): void {
  try {
    if (fs.existsSync(HUB_STORE_FILE)) {
      const raw = fs.readFileSync(HUB_STORE_FILE, 'utf8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        // Filter out the legacy placeholder webhook.site hash-fragment URL if previously seeded
        connectedApps = parsed.filter(
          (a) =>
            a &&
            typeof a.webhookUrl === 'string' &&
            !a.webhookUrl.includes('webhook.site/#!/view/sample-crm-endpoint')
        );
      }
    }
  } catch {
    connectedApps = [];
  }
}

function saveApps(): void {
  try {
    fs.writeFileSync(HUB_STORE_FILE, JSON.stringify(connectedApps, null, 2), 'utf8');
  } catch {
    // Best-effort persistence
  }
}

function loadLogs(): void {
  try {
    if (fs.existsSync(HUB_LOGS_FILE)) {
      const raw = fs.readFileSync(HUB_LOGS_FILE, 'utf8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        dispatchLogs = parsed;
      }
    }
  } catch {
    dispatchLogs = [];
  }
}

function saveLogs(): void {
  try {
    fs.writeFileSync(HUB_LOGS_FILE, JSON.stringify(dispatchLogs.slice(0, 100), null, 2), 'utf8');
  } catch {
    // Best-effort persistence
  }
}

loadApps();
loadLogs();

export function listConnectedApps(): ConnectedAppEndpoint[] {
  loadApps();
  return [...connectedApps].sort((a, b) => b.createdAt - a.createdAt);
}

export function addConnectedApp(input: {
  name: string;
  webhookUrl: string;
  secretToken?: string;
  eventFilter?: WebhookEventFilter;
  active?: boolean;
}): ConnectedAppEndpoint {
  loadApps();
  const validUrl = validateConnectedAppWebhookUrl(input.webhookUrl);
  const validFilter: WebhookEventFilter =
    input.eventFilter === 'messages' ||
    input.eventFilter === 'statuses' ||
    input.eventFilter === 'media' ||
    input.eventFilter === 'calls'
      ? input.eventFilter
      : 'all';

  const newApp: ConnectedAppEndpoint = {
    id: `app_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
    name: input.name.trim().slice(0, 120),
    webhookUrl: validUrl,
    secretToken: input.secretToken?.trim().slice(0, 200) || undefined,
    eventFilter: validFilter,
    active: input.active ?? true,
    createdAt: Date.now(),
    totalDispatched: 0,
    totalFailed: 0,
  };
  connectedApps.push(newApp);
  saveApps();
  return newApp;
}

export function updateConnectedApp(
  id: string,
  updates: Partial<{
    name: string;
    webhookUrl: string;
    secretToken: string;
    eventFilter: WebhookEventFilter;
    active: boolean;
  }>
): ConnectedAppEndpoint | null {
  loadApps();
  const idx = connectedApps.findIndex((a) => a.id === id);
  if (idx === -1) return null;

  const existing = connectedApps[idx];
  const nextUrl =
    updates.webhookUrl !== undefined
      ? validateConnectedAppWebhookUrl(updates.webhookUrl)
      : existing.webhookUrl;

  connectedApps[idx] = {
    ...existing,
    name: updates.name !== undefined ? updates.name.trim().slice(0, 120) : existing.name,
    webhookUrl: nextUrl,
    secretToken:
      updates.secretToken !== undefined
        ? updates.secretToken.trim().slice(0, 200) || undefined
        : existing.secretToken,
    eventFilter:
      updates.eventFilter !== undefined &&
      ['all', 'messages', 'statuses', 'media', 'calls'].includes(updates.eventFilter)
        ? updates.eventFilter
        : existing.eventFilter,
    active: updates.active !== undefined ? Boolean(updates.active) : existing.active,
  };
  saveApps();
  return connectedApps[idx];
}

export function deleteConnectedApp(id: string): boolean {
  loadApps();
  const initialLen = connectedApps.length;
  connectedApps = connectedApps.filter((a) => a.id !== id);
  if (connectedApps.length !== initialLen) {
    saveApps();
    return true;
  }
  return false;
}

export function listWebhookDispatchLogs(): WebhookDispatchLog[] {
  loadLogs();
  return dispatchLogs.slice(0, 60);
}

function recordDispatchLog(log: WebhookDispatchLog): void {
  dispatchLogs.unshift(log);
  if (dispatchLogs.length > 100) {
    dispatchLogs = dispatchLogs.slice(0, 100);
  }
  saveLogs();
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
} {
  let hasMessages = eventType === 'smb_message_echoes';
  let hasStatuses = false;
  let hasMedia = false;
  let hasCalls = eventType === 'calls';
  let phoneNumberId: string | undefined;

  const body = payload as {
    entry?: Array<{
      changes?: Array<{
        field?: string;
        value?: {
          metadata?: { phone_number_id?: string };
          messages?: Array<{ type?: string }>;
          statuses?: unknown[];
          calls?: unknown[];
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
        if (ch?.field === 'calls' || (Array.isArray(val?.calls) && val.calls.length > 0)) {
          hasCalls = true;
        }
        if (Array.isArray(val?.statuses) && val.statuses.length > 0) {
          hasStatuses = true;
        }
        if (Array.isArray(val?.messages) && val.messages.length > 0) {
          hasMessages = true;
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

  return { hasMessages, hasStatuses, hasMedia, hasCalls, phoneNumberId };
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
  fallbackAppSecret?: string;
}

export async function dispatchWebhookToConnectedApps(
  eventType: string,
  payload: unknown,
  options?: string | WebhookDispatchOptions
): Promise<void> {
  loadApps();
  const opts: WebhookDispatchOptions =
    typeof options === 'string' ? { phoneNumberId: options } : options || {};
  const categories = analyzePayloadCategories(eventType, payload);
  const phoneNumberId = opts.phoneNumberId || categories.phoneNumberId;

  const activeApps = connectedApps.filter(
    (app) => app.active && doesFilterMatch(app.eventFilter, categories)
  );
  if (activeApps.length === 0) return;

  const rawBody = opts.rawBody ? opts.rawBody.toString('utf8') : JSON.stringify(payload);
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
        if (customSecret) {
          const sig = crypto
            .createHmac('sha256', customSecret)
            .update(rawBody)
            .digest('hex');
          headers['X-Hub-Signature-256'] = `sha256=${sig}`;
          headers['X-VoxCloud-Signature'] = sig;
        } else if (opts.originalSignature) {
          headers['X-Hub-Signature-256'] = opts.originalSignature;
        } else if (opts.fallbackAppSecret) {
          const sig = crypto
            .createHmac('sha256', opts.fallbackAppSecret)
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
          errorMsg = `HTTP ${resp.status}: ${text.slice(0, 120)}`;
        }
      } catch (err) {
        errorMsg = err instanceof Error ? err.message : 'Network error';
      }

      const durationMs = Date.now() - start;

      // Update app telemetry
      const idx = connectedApps.findIndex((a) => a.id === app.id);
      if (idx !== -1) {
        connectedApps[idx].lastDispatchedAt = timestamp;
        connectedApps[idx].lastStatus = ok ? 'success' : 'failed';
        connectedApps[idx].lastStatusCode = statusCode;
        connectedApps[idx].lastError = errorMsg;
        connectedApps[idx].totalDispatched += 1;
        if (!ok) connectedApps[idx].totalFailed += 1;
        saveApps();
      }

      recordDispatchLog({
        id: `log_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
        appId: app.id,
        appName: app.name,
        webhookUrl: app.webhookUrl,
        eventType,
        phoneNumberId,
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
  loadApps();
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
      errorMsg = `HTTP ${resp.status}: ${text.slice(0, 120)}`;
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
    connectedApps[idx].lastError = errorMsg;
    connectedApps[idx].totalDispatched += 1;
    if (!ok) connectedApps[idx].totalFailed += 1;
    saveApps();
  }

  recordDispatchLog(log);
  return log;
}
