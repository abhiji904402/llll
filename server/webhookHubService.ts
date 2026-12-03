import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';

export interface ConnectedApp {
  id: string;
  name: string;
  webhookUrl: string;
  secretToken: string;
  active: boolean;
  eventFilter: 'all' | 'messages' | 'statuses' | 'media';
  createdAt: number;
  lastDispatchedAt?: number;
  lastStatus?: number;
}

export interface WebhookDispatchLog {
  id: string;
  appId: string;
  appName: string;
  targetUrl: string;
  eventType: string;
  statusCode: number;
  success: boolean;
  durationMs: number;
  requestPayload: unknown;
  responseBody?: string;
  error?: string;
  timestamp: number;
}

const APPS_FILE = path.join(os.tmpdir(), 'voxcloud_connected_apps.json');
const LOGS_FILE = path.join(os.tmpdir(), 'voxcloud_webhook_dispatch_logs.json');

function loadApps(): ConnectedApp[] {
  try {
    if (fs.existsSync(APPS_FILE)) {
      const data = fs.readFileSync(APPS_FILE, 'utf-8');
      const parsed = JSON.parse(data);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch {
    // Ignore read errors
  }
  // Default sample connected app if empty
  return [
    {
      id: 'app_crm_default',
      name: 'Primary Enterprise CRM',
      webhookUrl: 'https://webhook.site/#!/view/sample-crm-endpoint',
      secretToken: 'whsec_' + crypto.randomBytes(8).toString('hex'),
      active: true,
      eventFilter: 'all',
      createdAt: Date.now(),
    },
  ];
}

function saveApps(apps: ConnectedApp[]): void {
  try {
    fs.writeFileSync(APPS_FILE, JSON.stringify(apps, null, 2), 'utf-8');
  } catch {
    // Ignore write errors
  }
}

function loadLogs(): WebhookDispatchLog[] {
  try {
    if (fs.existsSync(LOGS_FILE)) {
      const data = fs.readFileSync(LOGS_FILE, 'utf-8');
      const parsed = JSON.parse(data);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch {
    // Ignore read errors
  }
  return [];
}

function saveLogs(logs: WebhookDispatchLog[]): void {
  try {
    fs.writeFileSync(LOGS_FILE, JSON.stringify(logs.slice(0, 100), null, 2), 'utf-8');
  } catch {
    // Ignore write errors
  }
}

let connectedAppsCache: ConnectedApp[] = loadApps();
let dispatchLogsCache: WebhookDispatchLog[] = loadLogs();

export function listConnectedApps(): ConnectedApp[] {
  return connectedAppsCache;
}

export function addConnectedApp(params: {
  name: string;
  webhookUrl: string;
  secretToken?: string;
  eventFilter?: 'all' | 'messages' | 'statuses' | 'media';
  active?: boolean;
}): ConnectedApp {
  const newApp: ConnectedApp = {
    id: `app_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
    name: params.name.trim().slice(0, 80) || 'Unnamed App',
    webhookUrl: params.webhookUrl.trim(),
    secretToken: params.secretToken?.trim() || 'whsec_' + crypto.randomBytes(8).toString('hex'),
    active: params.active !== false,
    eventFilter: params.eventFilter || 'all',
    createdAt: Date.now(),
  };
  connectedAppsCache.unshift(newApp);
  saveApps(connectedAppsCache);
  return newApp;
}

export function updateConnectedApp(
  id: string,
  patch: Partial<ConnectedApp>
): ConnectedApp | null {
  const idx = connectedAppsCache.findIndex((a) => a.id === id);
  if (idx < 0) return null;
  const current = connectedAppsCache[idx];
  const updated: ConnectedApp = {
    ...current,
    ...(patch.name !== undefined ? { name: String(patch.name).trim().slice(0, 80) } : {}),
    ...(patch.webhookUrl !== undefined ? { webhookUrl: String(patch.webhookUrl).trim() } : {}),
    ...(patch.secretToken !== undefined ? { secretToken: String(patch.secretToken).trim() } : {}),
    ...(patch.active !== undefined ? { active: Boolean(patch.active) } : {}),
    ...(patch.eventFilter !== undefined ? { eventFilter: patch.eventFilter } : {}),
  };
  connectedAppsCache[idx] = updated;
  saveApps(connectedAppsCache);
  return updated;
}

export function deleteConnectedApp(id: string): boolean {
  const len = connectedAppsCache.length;
  connectedAppsCache = connectedAppsCache.filter((a) => a.id !== id);
  if (connectedAppsCache.length !== len) {
    saveApps(connectedAppsCache);
    return true;
  }
  return false;
}

export function listWebhookDispatchLogs(): WebhookDispatchLog[] {
  return dispatchLogsCache;
}

export async function dispatchWebhookToConnectedApps(
  eventType: string,
  payload: unknown
): Promise<WebhookDispatchLog[]> {
  const activeApps = connectedAppsCache.filter((a) => a.active && a.webhookUrl.startsWith('http'));
  if (activeApps.length === 0) return [];

  const results: WebhookDispatchLog[] = [];
  const now = Date.now();

  const promises = activeApps.map(async (app) => {
    // Check event filter
    if (app.eventFilter === 'messages' && !eventType.includes('message')) return;
    if (app.eventFilter === 'statuses' && !eventType.includes('status')) return;
    if (app.eventFilter === 'media' && !eventType.includes('media')) return;

    const start = Date.now();
    let statusCode = 0;
    let success = false;
    let responseBody = '';
    let errorMessage: string | undefined;

    try {
      const bodyString = JSON.stringify({
        event: eventType,
        timestamp: now,
        payload,
      });

      // Compute HMAC signature if secretToken is provided
      const signature = app.secretToken
        ? 'sha256=' + crypto.createHmac('sha256', app.secretToken).update(bodyString).digest('hex')
        : undefined;

      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'User-Agent': 'VoxCloud-WhatsApp-Hub/1.0',
        'X-VoxCloud-Event': eventType,
        'X-VoxCloud-Timestamp': String(now),
      };
      if (signature) {
        headers['X-VoxCloud-Signature'] = signature;
      }

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 8000);

      const res = await fetch(app.webhookUrl, {
        method: 'POST',
        headers,
        body: bodyString,
        signal: controller.signal,
      });

      clearTimeout(timeoutId);
      statusCode = res.status;
      success = res.ok;
      responseBody = (await res.text()).slice(0, 1000);
    } catch (err) {
      errorMessage = err instanceof Error ? err.message : 'Network dispatch error';
      statusCode = 0;
      success = false;
    }

    const durationMs = Date.now() - start;

    // Update app last status
    app.lastDispatchedAt = now;
    app.lastStatus = statusCode;

    const logEntry: WebhookDispatchLog = {
      id: `log_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      appId: app.id,
      appName: app.name,
      targetUrl: app.webhookUrl,
      eventType,
      statusCode,
      success,
      durationMs,
      requestPayload: payload,
      ...(responseBody ? { responseBody } : {}),
      ...(errorMessage ? { error: errorMessage } : {}),
      timestamp: now,
    };

    dispatchLogsCache.unshift(logEntry);
    results.push(logEntry);
  });

  await Promise.allSettled(promises);
  saveApps(connectedAppsCache);
  saveLogs(dispatchLogsCache);

  return results;
}

export async function testConnectedAppWebhook(appId: string): Promise<WebhookDispatchLog | null> {
  const app = connectedAppsCache.find((a) => a.id === appId);
  if (!app) return null;

  const samplePayload = {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: 'WHATSAPP_TEST_ACCOUNT_ID',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: {
                display_phone_number: '919820000100',
                phone_number_id: '100000000000000',
              },
              contacts: [
                {
                  profile: { name: 'Test User' },
                  wa_id: '919876543210',
                },
              ],
              messages: [
                {
                  from: '919876543210',
                  id: `wamid.test.${Date.now()}`,
                  timestamp: String(Math.floor(Date.now() / 1000)),
                  text: { body: 'Hello from VoxCloud Webhook Hub test ping!' },
                  type: 'text',
                },
              ],
            },
          },
        ],
      },
    ],
  };

  const start = Date.now();
  let statusCode = 0;
  let success = false;
  let responseBody = '';
  let errorMessage: string | undefined;

  try {
    const bodyString = JSON.stringify({
      event: 'whatsapp:test_ping',
      timestamp: start,
      payload: samplePayload,
    });

    const signature = app.secretToken
      ? 'sha256=' + crypto.createHmac('sha256', app.secretToken).update(bodyString).digest('hex')
      : undefined;

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'User-Agent': 'VoxCloud-WhatsApp-Hub/1.0',
      'X-VoxCloud-Event': 'whatsapp:test_ping',
      'X-VoxCloud-Timestamp': String(start),
    };
    if (signature) {
      headers['X-VoxCloud-Signature'] = signature;
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 8000);

    const res = await fetch(app.webhookUrl, {
      method: 'POST',
      headers,
      body: bodyString,
      signal: controller.signal,
    });

    clearTimeout(timeoutId);
    statusCode = res.status;
    success = res.ok;
    responseBody = (await res.text()).slice(0, 1000);
  } catch (err) {
    errorMessage = err instanceof Error ? err.message : 'Network dispatch error';
    statusCode = 0;
    success = false;
  }

  const durationMs = Date.now() - start;
  app.lastDispatchedAt = start;
  app.lastStatus = statusCode;
  saveApps(connectedAppsCache);

  const logEntry: WebhookDispatchLog = {
    id: `log_test_${Date.now()}`,
    appId: app.id,
    appName: app.name,
    targetUrl: app.webhookUrl,
    eventType: 'whatsapp:test_ping',
    statusCode,
    success,
    durationMs,
    requestPayload: samplePayload,
    ...(responseBody ? { responseBody } : {}),
    ...(errorMessage ? { error: errorMessage } : {}),
    timestamp: start,
  };

  dispatchLogsCache.unshift(logEntry);
  saveLogs(dispatchLogsCache);

  return logEntry;
}
