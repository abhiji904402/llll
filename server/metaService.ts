import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type {
  IvrFlow,
  MetaServerStatus,
  TemplateButton,
  TemplateStatus,
  WhatsAppBusinessProfile,
  WhatsAppAccountSummary,
} from '../src/types.ts';
import { getVoxCloudDataPath } from './storagePaths.ts';

const ACTIVE_FLOW_FILE = getVoxCloudDataPath('voxcloud_active_ivr_flow.json');

interface RawMetaTemplateComponent {
  type: string;
  format?: string;
  text?: string;
  example?: {
    body_text?: string[][];
    body_text_named_params?: Array<{ param_name?: string; example?: string }>;
    header_text?: string[];
    header_text_named_params?: Array<{ param_name?: string; example?: string }>;
    header_handle?: string[];
  };
  buttons?: Array<{
    type?: string;
    otp_type?: string;
    text?: string;
    url?: string;
    phone_number?: string;
    example?: string[] | string;
  }>;
}

interface RawMetaTemplateRecord {
  id?: string;
  name: string;
  category?: string;
  language?: string;
  status?: string;
  parameter_format?: string;
  rejected_reason?: string;
  quality_score?: { score?: string };
  components?: RawMetaTemplateComponent[];
}

const DEFAULT_SAMPLE_HEADER_IMAGE =
  'https://images.unsplash.com/photo-1556742049-0cfed4f6a45d?auto=format&fit=crop&w=1200&q=80';
const DEFAULT_SAMPLE_HEADER_DOCUMENT =
  'https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf';
const DEFAULT_SAMPLE_HEADER_VIDEO =
  'https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4';

let rawTemplateCache: RawMetaTemplateRecord[] = [];
let rawTemplateCacheFetchedAt = 0;

function extractPlaceholderTokens(text: string): {
  isNamed: boolean;
  names: string[];
  count: number;
} {
  if (!text) return { isNamed: false, names: [], count: 0 };
  const positionalMatches = Array.from(text.matchAll(/\{\{(\d+)\}\}/g));
  if (positionalMatches.length > 0) {
    const maxPos = positionalMatches.reduce((m, match) => Math.max(m, Number(match[1]) || 0), 0);
    return {
      isNamed: false,
      names: Array.from({ length: maxPos }, (_, i) => String(i + 1)),
      count: maxPos,
    };
  }
  const namedMatches = Array.from(text.matchAll(/\{\{([a-zA-Z_][a-zA-Z0-9_]*)\}\}/g));
  if (namedMatches.length > 0) {
    const uniqueNames: string[] = [];
    for (const m of namedMatches) {
      const n = m[1];
      if (!uniqueNames.includes(n)) uniqueNames.push(n);
    }
    return {
      isNamed: true,
      names: uniqueNames,
      count: uniqueNames.length,
    };
  }
  return { isNamed: false, names: [], count: 0 };
}

export interface MetaRuntimeConfig {
  phoneNumberId: string;
  wabaId: string;
  accessToken: string;
  webhookVerifyToken: string;
  appSecret: string;
  graphApiVersion: string;
  displayPhoneNumber?: string;
  verifiedName?: string;
  qualityRating?: string;
  nameStatus?: string;
  source: 'env' | 'runtime' | 'unconfigured';
}

function readEnv(...keys: string[]): string {
  for (const key of keys) {
    const raw = process.env[key];
    if (typeof raw === 'string') {
      const cleaned = raw.trim().replace(/^["']|["']$/g, '').trim();
      if (cleaned.length > 0) {
        return cleaned;
      }
    }
  }
  return '';
}

function readEnvSnapshot(): {
  phoneNumberId: string;
  wabaId: string;
  accessToken: string;
  webhookVerifyToken: string;
  appSecret: string;
  graphApiVersion: string;
} {
  return {
    phoneNumberId: readEnv(
      'META_PHONE_NUMBER_ID',
      'WHATSAPP_PHONE_NUMBER_ID',
      'WA_PHONE_NUMBER_ID',
      'PHONE_NUMBER_ID'
    ),
    wabaId: readEnv(
      'META_WABA_ID',
      'WHATSAPP_WABA_ID',
      'WA_WABA_ID',
      'WHATSAPP_BUSINESS_ACCOUNT_ID',
      'WABA_ID'
    ),
    accessToken: readEnv(
      'META_ACCESS_TOKEN',
      'WHATSAPP_ACCESS_TOKEN',
      'WHATSAPP_TOKEN',
      'WA_ACCESS_TOKEN',
      'META_SYSTEM_USER_TOKEN',
      'SYSTEM_USER_ACCESS_TOKEN',
      'PERMANENT_ACCESS_TOKEN'
    ),
    webhookVerifyToken:
      readEnv(
        'META_WEBHOOK_VERIFY_TOKEN',
        'WHATSAPP_VERIFY_TOKEN',
        'WEBHOOK_VERIFY_TOKEN',
        'VERIFY_TOKEN'
      ) || 'voxcloud_verify_token',
    appSecret: readEnv(
      'META_APP_SECRET',
      'WHATSAPP_APP_SECRET',
      'FACEBOOK_APP_SECRET',
      'APP_SECRET'
    ),
    graphApiVersion: readEnv('META_GRAPH_API_VERSION', 'WHATSAPP_API_VERSION') || 'v21.0',
  };
}

const initialEnv = readEnvSnapshot();
let hasRuntimeOverride = false;
let lastMetadataFetchAt = 0;

const config: MetaRuntimeConfig = {
  phoneNumberId: initialEnv.phoneNumberId,
  wabaId: initialEnv.wabaId,
  accessToken: initialEnv.accessToken,
  webhookVerifyToken: initialEnv.webhookVerifyToken,
  appSecret: initialEnv.appSecret,
  graphApiVersion: initialEnv.graphApiVersion,
  source:
    initialEnv.accessToken && initialEnv.phoneNumberId ? 'env' : 'unconfigured',
};

interface StoredWhatsAppAccount {
  id: string;
  label: string;
  phoneNumberId: string;
  wabaId: string;
  accessToken: string;
  webhookVerifyToken: string;
  appSecret: string;
  graphApiVersion: string;
  displayPhoneNumber?: string;
  verifiedName?: string;
  qualityRating?: 'GREEN' | 'YELLOW' | 'RED' | 'UNKNOWN';
  nameStatus?: string;
}

const ACCOUNTS_STORE_FILE = getVoxCloudDataPath('voxcloud_whatsapp_accounts_store.json');

let storedAccounts: StoredWhatsAppAccount[] = [];
let activeAccountId: string | null = null;

function loadAccountsStore(): void {
  try {
    if (fs.existsSync(ACCOUNTS_STORE_FILE)) {
      const raw = fs.readFileSync(ACCOUNTS_STORE_FILE, 'utf8');
      const parsed = JSON.parse(raw) as { accounts?: StoredWhatsAppAccount[]; activeAccountId?: string | null };
      if (parsed && Array.isArray(parsed.accounts)) {
        storedAccounts = parsed.accounts;
        activeAccountId = parsed.activeAccountId || (storedAccounts[0]?.id ?? null);
      }
    }
  } catch {
    // Ignore store read errors
  }

  if (storedAccounts.length === 0) {
    const envSnap = readEnvSnapshot();
    if (envSnap.phoneNumberId || envSnap.accessToken) {
      const defaultAcct: StoredWhatsAppAccount = {
        id: 'acct_env_default',
        label: 'Primary WhatsApp (Env)',
        phoneNumberId: envSnap.phoneNumberId,
        wabaId: envSnap.wabaId,
        accessToken: envSnap.accessToken,
        webhookVerifyToken: envSnap.webhookVerifyToken,
        appSecret: envSnap.appSecret,
        graphApiVersion: envSnap.graphApiVersion,
      };
      storedAccounts = [defaultAcct];
      activeAccountId = defaultAcct.id;
      saveAccountsStore();
    }
  } else if (!activeAccountId && storedAccounts.length > 0) {
    activeAccountId = storedAccounts[0].id;
  }
}

function saveAccountsStore(): void {
  try {
    fs.writeFileSync(
      ACCOUNTS_STORE_FILE,
      JSON.stringify({ accounts: storedAccounts, activeAccountId }, null, 2),
      'utf8'
    );
  } catch {
    // Best-effort disk persistence
  }
}

loadAccountsStore();

function applyActiveAccountToConfig(): void {
  loadAccountsStore();
  if (!activeAccountId && storedAccounts.length > 0) {
    activeAccountId = storedAccounts[0].id;
  }
  const active = storedAccounts.find((a) => a.id === activeAccountId) || storedAccounts[0];
  if (active) {
    config.phoneNumberId = active.phoneNumberId;
    config.wabaId = active.wabaId;
    config.accessToken = active.accessToken;
    config.webhookVerifyToken = active.webhookVerifyToken || 'voxcloud_verify_token';
    config.appSecret = active.appSecret;
    config.graphApiVersion = active.graphApiVersion || 'v21.0';
    config.displayPhoneNumber = active.displayPhoneNumber;
    config.verifiedName = active.verifiedName;
    config.qualityRating = (active.qualityRating as any) || 'UNKNOWN';
    config.nameStatus = active.nameStatus;
    config.source = active.phoneNumberId && active.accessToken ? 'runtime' : 'unconfigured';
  } else {
    syncConfigFromEnv();
  }
  rawTemplateCache = [];
  rawTemplateCacheFetchedAt = 0;
}

export function listWhatsAppAccounts(): WhatsAppAccountSummary[] {
  loadAccountsStore();
  if (storedAccounts.length === 0) {
    syncConfigFromEnv();
    if (config.phoneNumberId || config.accessToken) {
      return [
        {
          id: 'acct_env_default',
          label: 'Primary WhatsApp (Env)',
          phoneNumberId: config.phoneNumberId,
          wabaId: config.wabaId,
          displayPhoneNumber: config.displayPhoneNumber,
          verifiedName: config.verifiedName,
          qualityRating: (config.qualityRating as any) || 'UNKNOWN',
          isActive: true,
          hasAccessToken: Boolean(config.accessToken),
          graphApiVersion: config.graphApiVersion,
        },
      ];
    }
    return [];
  }
  return storedAccounts.map((acct) => ({
    id: acct.id,
    label: acct.label || 'WhatsApp Account',
    phoneNumberId: acct.phoneNumberId,
    wabaId: acct.wabaId,
    displayPhoneNumber: acct.displayPhoneNumber,
    verifiedName: acct.verifiedName,
    qualityRating: acct.qualityRating || 'UNKNOWN',
    isActive: acct.id === activeAccountId,
    hasAccessToken: Boolean(acct.accessToken),
    graphApiVersion: acct.graphApiVersion || 'v21.0',
  }));
}

export function getActiveWhatsAppAccountId(): string | null {
  loadAccountsStore();
  if (!activeAccountId && storedAccounts.length > 0) {
    activeAccountId = storedAccounts[0].id;
  }
  return activeAccountId;
}

export function getActivePhoneNumberId(): string {
  syncConfigFromEnv();
  loadAccountsStore();
  if (config.phoneNumberId) {
    return config.phoneNumberId.trim();
  }
  const active = storedAccounts.find((a) => a.id === activeAccountId) || storedAccounts[0];
  return (active?.phoneNumberId || '').trim();
}

export function hasAnyConfiguredWhatsAppAccount(): boolean {
  syncConfigFromEnv();
  loadAccountsStore();
  return Boolean(
    config.phoneNumberId.trim() ||
      storedAccounts.some((a) => String(a.phoneNumberId || '').trim().length > 0)
  );
}

export function findWhatsAppAccountByPhoneNumberId(phoneNumberId: string): {
  id: string;
  label: string;
  phoneNumberId: string;
  wabaId: string;
  accessToken: string;
  webhookVerifyToken: string;
  appSecret: string;
  graphApiVersion: string;
  isActive: boolean;
} | null {
  const cleanId = String(phoneNumberId || '').trim();
  if (!cleanId) return null;
  syncConfigFromEnv();
  loadAccountsStore();

  const activePnId = getActivePhoneNumberId();
  const matched = storedAccounts.find(
    (a) => String(a.phoneNumberId || '').trim() === cleanId
  );
  if (matched) {
    return {
      id: matched.id,
      label: matched.label,
      phoneNumberId: matched.phoneNumberId.trim(),
      wabaId: matched.wabaId || '',
      accessToken: matched.accessToken || '',
      webhookVerifyToken: matched.webhookVerifyToken || 'voxcloud_verify_token',
      appSecret: matched.appSecret || '',
      graphApiVersion: matched.graphApiVersion || 'v21.0',
      isActive: matched.id === activeAccountId || cleanId === activePnId,
    };
  }

  if (config.phoneNumberId && config.phoneNumberId.trim() === cleanId) {
    return {
      id: activeAccountId || 'acct_env_default',
      label: 'Primary WhatsApp',
      phoneNumberId: config.phoneNumberId.trim(),
      wabaId: config.wabaId || '',
      accessToken: config.accessToken || '',
      webhookVerifyToken: config.webhookVerifyToken || 'voxcloud_verify_token',
      appSecret: config.appSecret || '',
      graphApiVersion: config.graphApiVersion || 'v21.0',
      isActive: true,
    };
  }

  return null;
}

export function switchActiveWhatsAppAccount(id: string): WhatsAppAccountSummary {
  loadAccountsStore();
  const found = storedAccounts.find((a) => a.id === id);
  if (!found) {
    throw new Error(`WhatsApp account with ID "${id}" not found.`);
  }
  activeAccountId = found.id;
  saveAccountsStore();
  hasRuntimeOverride = true;
  applyActiveAccountToConfig();
  return {
    id: found.id,
    label: found.label,
    phoneNumberId: found.phoneNumberId,
    wabaId: found.wabaId,
    displayPhoneNumber: found.displayPhoneNumber,
    verifiedName: found.verifiedName,
    qualityRating: found.qualityRating || 'UNKNOWN',
    isActive: true,
    hasAccessToken: Boolean(found.accessToken),
    graphApiVersion: found.graphApiVersion || 'v21.0',
  };
}

export function addWhatsAppAccount(input: {
  label: string;
  phoneNumberId: string;
  wabaId?: string;
  accessToken: string;
  webhookVerifyToken?: string;
  appSecret?: string;
  graphApiVersion?: string;
  setActive?: boolean;
}): WhatsAppAccountSummary {
  loadAccountsStore();
  const label = (input.label || '').trim() || `WhatsApp #${storedAccounts.length + 1}`;
  const phoneNumberId = (input.phoneNumberId || '').trim();
  const accessToken = (input.accessToken || '').trim();

  if (!phoneNumberId) {
    throw new Error('Phone Number ID is required.');
  }
  if (!accessToken) {
    throw new Error('Access Token is required.');
  }

  const newAccount: StoredWhatsAppAccount = {
    id: `wa_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
    label,
    phoneNumberId,
    wabaId: (input.wabaId || '').trim(),
    accessToken,
    webhookVerifyToken: (input.webhookVerifyToken || '').trim() || 'voxcloud_verify_token',
    appSecret: (input.appSecret || '').trim(),
    graphApiVersion: (input.graphApiVersion || '').trim() || 'v21.0',
    qualityRating: 'UNKNOWN',
  };

  storedAccounts.push(newAccount);
  if (input.setActive !== false || storedAccounts.length === 1) {
    activeAccountId = newAccount.id;
  }
  saveAccountsStore();
  applyActiveAccountToConfig();

  return {
    id: newAccount.id,
    label: newAccount.label,
    phoneNumberId: newAccount.phoneNumberId,
    wabaId: newAccount.wabaId,
    displayPhoneNumber: newAccount.displayPhoneNumber,
    verifiedName: newAccount.verifiedName,
    qualityRating: newAccount.qualityRating || 'UNKNOWN',
    isActive: newAccount.id === activeAccountId,
    hasAccessToken: Boolean(newAccount.accessToken),
    graphApiVersion: newAccount.graphApiVersion,
  };
}

export function updateWhatsAppAccount(
  id: string,
  input: Partial<MetaRuntimeConfig & { label: string }>
): WhatsAppAccountSummary {
  loadAccountsStore();
  const acct = storedAccounts.find((a) => a.id === id);
  if (!acct) {
    throw new Error(`WhatsApp account with ID "${id}" not found.`);
  }

  if (typeof input.label === 'string' && input.label.trim()) {
    acct.label = input.label.trim();
  }
  if (typeof input.phoneNumberId === 'string' && input.phoneNumberId.trim()) {
    acct.phoneNumberId = input.phoneNumberId.trim();
  }
  if (typeof input.wabaId === 'string') {
    acct.wabaId = input.wabaId.trim();
  }
  if (
    typeof input.accessToken === 'string' &&
    input.accessToken.trim().length > 0 &&
    !input.accessToken.includes('••')
  ) {
    acct.accessToken = input.accessToken.trim();
  }
  if (
    typeof input.webhookVerifyToken === 'string' &&
    input.webhookVerifyToken.trim().length > 0 &&
    !input.webhookVerifyToken.includes('••')
  ) {
    acct.webhookVerifyToken = input.webhookVerifyToken.trim();
  }
  if (
    typeof input.appSecret === 'string' &&
    input.appSecret.trim().length > 0 &&
    !input.appSecret.includes('••')
  ) {
    acct.appSecret = input.appSecret.trim();
  }
  if (typeof input.graphApiVersion === 'string' && input.graphApiVersion.trim()) {
    acct.graphApiVersion = input.graphApiVersion.trim();
  }

  saveAccountsStore();
  if (acct.id === activeAccountId) {
    applyActiveAccountToConfig();
  }

  return {
    id: acct.id,
    label: acct.label,
    phoneNumberId: acct.phoneNumberId,
    wabaId: acct.wabaId,
    displayPhoneNumber: acct.displayPhoneNumber,
    verifiedName: acct.verifiedName,
    qualityRating: acct.qualityRating || 'UNKNOWN',
    isActive: acct.id === activeAccountId,
    hasAccessToken: Boolean(acct.accessToken),
    graphApiVersion: acct.graphApiVersion,
  };
}

export function deleteWhatsAppAccount(id: string): void {
  loadAccountsStore();
  const idx = storedAccounts.findIndex((a) => a.id === id);
  if (idx === -1) {
    throw new Error(`WhatsApp account with ID "${id}" not found.`);
  }
  storedAccounts.splice(idx, 1);
  if (activeAccountId === id) {
    activeAccountId = storedAccounts[0]?.id ?? null;
  }
  saveAccountsStore();
  applyActiveAccountToConfig();
}

export async function testWhatsAppAccountConnection(
  id: string
): Promise<{ ok: boolean; message: string; account: WhatsAppAccountSummary }> {
  loadAccountsStore();
  const acct = storedAccounts.find((a) => id === 'active' ? a.id === activeAccountId : a.id === id) || storedAccounts[0];
  if (!acct) {
    throw new Error('No WhatsApp account configured to test.');
  }

  const prevConfig = { ...config };
  config.phoneNumberId = acct.phoneNumberId;
  config.wabaId = acct.wabaId;
  config.accessToken = acct.accessToken;
  config.graphApiVersion = acct.graphApiVersion || 'v21.0';

  try {
    const res = await testMetaConnection();
    acct.displayPhoneNumber = res.displayPhoneNumber;
    acct.verifiedName = res.verifiedName;
    acct.qualityRating = res.qualityRating as any;
    acct.nameStatus = res.nameStatus;
    saveAccountsStore();

    if (acct.id === activeAccountId) {
      applyActiveAccountToConfig();
    }

    return {
      ok: res.ok,
      message: res.message,
      account: {
        id: acct.id,
        label: acct.label,
        phoneNumberId: acct.phoneNumberId,
        wabaId: acct.wabaId,
        displayPhoneNumber: acct.displayPhoneNumber,
        verifiedName: acct.verifiedName,
        qualityRating: acct.qualityRating || 'UNKNOWN',
        isActive: acct.id === activeAccountId,
        hasAccessToken: Boolean(acct.accessToken),
        graphApiVersion: acct.graphApiVersion,
      },
    };
  } finally {
    if (acct.id !== activeAccountId) {
      config.phoneNumberId = prevConfig.phoneNumberId;
      config.wabaId = prevConfig.wabaId;
      config.accessToken = prevConfig.accessToken;
      config.graphApiVersion = prevConfig.graphApiVersion;
    }
  }
}

export function getRevealableAccountCredentials(id: string): {
  label: string;
  phoneNumberId: string;
  wabaId: string;
  accessToken: string;
  webhookVerifyToken: string;
  appSecret: string;
  graphApiVersion: string;
} {
  loadAccountsStore();
  const acct = storedAccounts.find((a) => a.id === id);
  if (!acct) {
    return {
      label: 'Primary Account',
      phoneNumberId: config.phoneNumberId,
      wabaId: config.wabaId,
      accessToken: config.accessToken,
      webhookVerifyToken: config.webhookVerifyToken,
      appSecret: config.appSecret,
      graphApiVersion: config.graphApiVersion,
    };
  }
  return {
    label: acct.label,
    phoneNumberId: acct.phoneNumberId,
    wabaId: acct.wabaId,
    accessToken: acct.accessToken,
    webhookVerifyToken: acct.webhookVerifyToken,
    appSecret: acct.appSecret,
    graphApiVersion: acct.graphApiVersion,
  };
}

export function isValidWebhookVerifyToken(token: string): boolean {
  loadAccountsStore();
  const cleanToken = String(token || '').trim();
  if (!cleanToken) return false;
  if (cleanToken === config.webhookVerifyToken) return true;
  for (const acct of storedAccounts) {
    if (acct.webhookVerifyToken && acct.webhookVerifyToken === cleanToken) {
      return true;
    }
  }
  return cleanToken === 'voxcloud_verify_token';
}

let activeFlow: IvrFlow | null = null;

function syncConfigFromEnv(): void {
  if (hasRuntimeOverride) return;
  const env = readEnvSnapshot();
  config.phoneNumberId = env.phoneNumberId;
  config.wabaId = env.wabaId;
  config.accessToken = env.accessToken;
  config.webhookVerifyToken = env.webhookVerifyToken;
  config.appSecret = env.appSecret;
  config.graphApiVersion = env.graphApiVersion;
  config.source = env.phoneNumberId && env.accessToken ? 'env' : 'unconfigured';
}

export function getMetaConfig(): MetaRuntimeConfig {
  syncConfigFromEnv();
  return config;
}

export function isLiveMetaConfigured(): boolean {
  syncConfigFromEnv();
  return Boolean(config.phoneNumberId && config.accessToken);
}

export function maskSecret(value: string): string {
  if (!value) return '';
  if (value.length <= 8) return '••••••••';
  return `${value.slice(0, 4)}••••••••${value.slice(-4)}`;
}

export async function ensureLiveMetaMetadata(force = false): Promise<void> {
  if (!isLiveMetaConfigured()) return;
  const now = Date.now();
  if (!force && config.displayPhoneNumber && now - lastMetadataFetchAt < 5 * 60 * 1000) {
    return;
  }
  lastMetadataFetchAt = now;
  try {
    await testMetaConnection();
  } catch {
    // Keep server responsive even if Meta Graph API is temporarily unreachable
  }
}

export function getPublicMetaStatus(baseUrl: string): MetaServerStatus {
  syncConfigFromEnv();
  loadAccountsStore();
  const activeAcct = storedAccounts.find((a) => a.id === activeAccountId);
  const cleanBase = baseUrl.replace(/\/$/, '');
  const hasCustomVerifyToken = Boolean(
    config.webhookVerifyToken &&
      (config.webhookVerifyToken !== 'voxcloud_verify_token' ||
        Boolean(
          readEnv(
            'META_WEBHOOK_VERIFY_TOKEN',
            'WHATSAPP_VERIFY_TOKEN',
            'WEBHOOK_VERIFY_TOKEN',
            'VERIFY_TOKEN'
          )
        ) ||
        hasRuntimeOverride)
  );
  return {
    mode: isLiveMetaConfigured() ? 'live' : 'simulator',
    phoneNumberId: config.phoneNumberId,
    wabaId: config.wabaId,
    hasAccessToken: Boolean(config.accessToken),
    maskedAccessToken: maskSecret(config.accessToken),
    hasAppSecret: Boolean(config.appSecret),
    maskedAppSecret: maskSecret(config.appSecret),
    hasVerifyToken: hasCustomVerifyToken || Boolean(config.webhookVerifyToken),
    maskedVerifyToken: maskSecret(config.webhookVerifyToken),
    webhookUrl: `${cleanBase}/webhook`,
    graphApiVersion: config.graphApiVersion,
    displayPhoneNumber: config.displayPhoneNumber,
    verifiedName: config.verifiedName,
    qualityRating: config.qualityRating,
    nameStatus: config.nameStatus,
    source: config.source,
    activeAccountId: activeAcct?.id || activeAccountId || undefined,
    activeAccountLabel: activeAcct?.label,
  };
}

export function getRevealableMetaCredentials(): {
  phoneNumberId: string;
  wabaId: string;
  accessToken: string;
  webhookVerifyToken: string;
  appSecret: string;
} {
  syncConfigFromEnv();
  return {
    phoneNumberId: config.phoneNumberId,
    wabaId: config.wabaId,
    accessToken: config.accessToken,
    webhookVerifyToken: config.webhookVerifyToken,
    appSecret: config.appSecret,
  };
}

export function updateMetaConfig(input: Partial<MetaRuntimeConfig>): void {
  syncConfigFromEnv();
  loadAccountsStore();
  hasRuntimeOverride = true;
  if (typeof input.phoneNumberId === 'string') {
    config.phoneNumberId = input.phoneNumberId.trim();
  }
  if (typeof input.wabaId === 'string') {
    config.wabaId = input.wabaId.trim();
  }
  if (
    typeof input.accessToken === 'string' &&
    input.accessToken.trim().length > 0 &&
    !input.accessToken.includes('••')
  ) {
    config.accessToken = input.accessToken.trim();
  }
  if (
    typeof input.webhookVerifyToken === 'string' &&
    input.webhookVerifyToken.trim().length > 0 &&
    !input.webhookVerifyToken.includes('••')
  ) {
    config.webhookVerifyToken = input.webhookVerifyToken.trim();
  }
  if (
    typeof input.appSecret === 'string' &&
    input.appSecret.trim().length > 0 &&
    !input.appSecret.includes('••')
  ) {
    config.appSecret = input.appSecret.trim();
  }
  lastMetadataFetchAt = 0;
  rawTemplateCache = [];
  rawTemplateCacheFetchedAt = 0;
  config.source = config.phoneNumberId && config.accessToken ? 'runtime' : 'unconfigured';

  // Keep storedAccounts store synchronized with Meta Settings edits so account switching
  // and strict phoneNumberId webhook routing always share one source of truth.
  if (config.phoneNumberId || config.accessToken) {
    let target =
      storedAccounts.find((a) => a.id === activeAccountId) ||
      (config.phoneNumberId
        ? storedAccounts.find((a) => a.phoneNumberId === config.phoneNumberId)
        : undefined);
    if (!target) {
      target = {
        id: activeAccountId || `wa_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
        label: 'Primary WhatsApp',
        phoneNumberId: config.phoneNumberId,
        wabaId: config.wabaId,
        accessToken: config.accessToken,
        webhookVerifyToken: config.webhookVerifyToken || 'voxcloud_verify_token',
        appSecret: config.appSecret,
        graphApiVersion: config.graphApiVersion || 'v21.0',
        qualityRating: 'UNKNOWN',
      };
      storedAccounts.push(target);
      activeAccountId = target.id;
    } else {
      target.phoneNumberId = config.phoneNumberId;
      target.wabaId = config.wabaId;
      if (config.accessToken) target.accessToken = config.accessToken;
      if (config.webhookVerifyToken) target.webhookVerifyToken = config.webhookVerifyToken;
      if (typeof input.appSecret === 'string' && !input.appSecret.includes('••')) {
        target.appSecret = config.appSecret;
      }
      target.graphApiVersion = config.graphApiVersion || 'v21.0';
      activeAccountId = target.id;
    }
    saveAccountsStore();
  }
}

export function verifyMetaSignature(rawBody: Buffer, signatureHeader: string | undefined): boolean {
  syncConfigFromEnv();
  loadAccountsStore();

  const candidateSecrets = Array.from(
    new Set(
      [config.appSecret, ...storedAccounts.map((a) => a.appSecret)]
        .map((s) => String(s || '').trim())
        .filter((s) => s.length > 0)
    )
  );

  if (candidateSecrets.length === 0) {
    return true;
  }
  if (!signatureHeader || !signatureHeader.startsWith('sha256=')) {
    return false;
  }
  const providedHex = signatureHeader.slice(7).trim();
  if (!/^[a-fA-F0-9]{64}$/.test(providedHex)) {
    return false;
  }
  const providedBuf = Buffer.from(providedHex, 'hex');

  for (const secret of candidateSecrets) {
    const expectedHex = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
    const expectedBuf = Buffer.from(expectedHex, 'hex');
    if (providedBuf.length === expectedBuf.length && crypto.timingSafeEqual(providedBuf, expectedBuf)) {
      return true;
    }
  }
  return false;
}

export function setActiveIvrFlow(flow: IvrFlow | null): void {
  activeFlow = flow;
  try {
    if (flow) {
      fs.writeFileSync(ACTIVE_FLOW_FILE, JSON.stringify(flow), 'utf8');
    } else if (fs.existsSync(ACTIVE_FLOW_FILE)) {
      fs.unlinkSync(ACTIVE_FLOW_FILE);
    }
  } catch {
    // Non-blocking best-effort disk persistence
  }
}

export function getActiveIvrFlow(): IvrFlow | null {
  if (!activeFlow) {
    try {
      if (fs.existsSync(ACTIVE_FLOW_FILE)) {
        const raw = fs.readFileSync(ACTIVE_FLOW_FILE, 'utf8');
        const parsed = JSON.parse(raw) as IvrFlow;
        if (parsed && typeof parsed === 'object' && parsed.id) {
          activeFlow = parsed;
        }
      }
    } catch {
      // Ignore corrupt cache file
    }
  }
  return activeFlow;
}

export function normalizePhone(phone: string): string {
  return phone.replace(/[^\d+]/g, '');
}

export function normalizeWhatsAppDigits(raw: string): string {
  let digits = (raw || '').replace(/[^\d]/g, '');
  if (digits.length === 11 && digits.startsWith('0')) {
    digits = digits.slice(1);
  }
  // Auto-prepend India country code (91) for standard 10-digit Indian mobile numbers (6-9XXXXXXXXX)
  if (digits.length === 10 && /^[6-9]/.test(digits)) {
    digits = `91${digits}`;
  }
  return digits;
}

export async function testMetaConnection(): Promise<{
  ok: boolean;
  mode: 'live' | 'simulator';
  verifiedName: string;
  displayPhoneNumber: string;
  qualityRating: 'GREEN' | 'YELLOW' | 'RED' | 'UNKNOWN';
  nameStatus?: string;
  status: string;
  message: string;
}> {
  if (!isLiveMetaConfigured()) {
    return {
      ok: true,
      mode: 'simulator',
      verifiedName: 'VoxCloud Sandbox Desk',
      displayPhoneNumber: '+91 98200 00100',
      qualityRating: 'GREEN',
      nameStatus: 'APPROVED',
      status: 'SANDBOX_ACTIVE',
      message: 'No live Meta token configured yet. Running in Built-in Webhook & Call Simulator mode.',
    };
  }

  const url = `https://graph.facebook.com/${config.graphApiVersion}/${encodeURIComponent(
    config.phoneNumberId
  )}?fields=verified_name,display_phone_number,quality_rating,status,code_verification_status,name_status`;

  const resp = await fetch(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${config.accessToken}`,
      Accept: 'application/json',
    },
  });

  const data = (await resp.json()) as {
    verified_name?: string;
    display_phone_number?: string;
    quality_rating?: string;
    status?: string;
    name_status?: string;
    error?: { message?: string };
  };

  if (!resp.ok) {
    return {
      ok: false,
      mode: 'live',
      verifiedName: '',
      displayPhoneNumber: '',
      qualityRating: 'UNKNOWN',
      status: 'ERROR',
      message: data.error?.message || `Meta Graph API returned HTTP ${resp.status}`,
    };
  }

  const rating =
    data.quality_rating === 'GREEN' ||
    data.quality_rating === 'YELLOW' ||
    data.quality_rating === 'RED'
      ? data.quality_rating
      : 'UNKNOWN';

  config.displayPhoneNumber = data.display_phone_number || '';
  config.verifiedName = data.verified_name || 'Connected Business';
  config.qualityRating = rating;
  config.nameStatus = data.name_status || undefined;

  return {
    ok: true,
    mode: 'live',
    verifiedName: config.verifiedName,
    displayPhoneNumber: config.displayPhoneNumber,
    qualityRating: rating,
    nameStatus: config.nameStatus,
    status: data.status || 'CONNECTED',
    message: `Connected to Meta Graph API ${config.graphApiVersion} (${config.verifiedName})`,
  };
}

export interface SendMessageParams {
  to: string;
  phoneNumberId?: string;
  type: 'text' | 'image' | 'video' | 'document' | 'audio' | 'interactive' | 'template' | 'call_permission';
  body?: string;
  mediaUrl?: string;
  mediaId?: string;
  mediaName?: string;
  templateName?: string;
  templateLanguage?: string;
  templateVariables?: string[];
  templateHeaderMediaUrl?: string;
  templateHeaderText?: string;
  templateButtonParam?: string;
  interactive?: {
    kind: 'button' | 'list';
    header?: string;
    body: string;
    footer?: string;
    buttons?: { id: string; title: string }[];
    listButtonText?: string;
    rows?: { id: string; title: string; description?: string }[];
  };
}

const MEDIA_CACHE_DIR = getVoxCloudDataPath('voxcloud_media_cache');
const VALID_MEDIA_ID_RE = /^[a-zA-Z0-9_-]{3,128}$/;
const MAX_CACHED_MEDIA_FILES = 120;

const ALLOWED_META_MEDIA_HOSTS = [
  '.fbsbx.com',
  '.facebook.com',
  '.fbcdn.net',
  '.whatsapp.net',
  '.cdninstagram.com',
];

function isAllowedMetaDownloadUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (
      !host ||
      host === 'localhost' ||
      host.endsWith('.local') ||
      /^\d{1,3}(\.\d{1,3}){3}$/.test(host) ||
      host.includes(':')
    ) {
      return false;
    }
    return ALLOWED_META_MEDIA_HOSTS.some(
      (suffix) => host === suffix.slice(1) || host.endsWith(suffix)
    );
  } catch {
    return false;
  }
}

export function isValidWhatsAppMediaId(mediaId: string): boolean {
  return VALID_MEDIA_ID_RE.test(String(mediaId || '').trim());
}

export function inferExtensionFromMime(mimeType?: string): string {
  const clean = String(mimeType || '').split(';')[0].trim().toLowerCase();
  const map: Record<string, string> = {
    'image/jpeg': 'jpg',
    'image/jpg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp',
    'image/gif': 'gif',
    'image/bmp': 'bmp',
    'image/heic': 'heic',
    'video/mp4': 'mp4',
    'video/3gpp': '3gp',
    'video/webm': 'webm',
    'video/quicktime': 'mov',
    'video/x-matroska': 'mkv',
    'audio/ogg': 'ogg',
    'audio/opus': 'opus',
    'audio/mpeg': 'mp3',
    'audio/mp3': 'mp3',
    'audio/mp4': 'm4a',
    'audio/aac': 'aac',
    'audio/amr': 'amr',
    'audio/wav': 'wav',
    'audio/webm': 'webm',
    'application/pdf': 'pdf',
    'application/msword': 'doc',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
    'application/vnd.ms-excel': 'xls',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
    'application/vnd.ms-powerpoint': 'ppt',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
    'text/plain': 'txt',
    'text/csv': 'csv',
    'application/json': 'json',
    'application/xml': 'xml',
    'text/xml': 'xml',
    'application/zip': 'zip',
    'application/x-zip-compressed': 'zip',
    'application/x-rar-compressed': 'rar',
    'application/vnd.rar': 'rar',
    'application/x-7z-compressed': '7z',
    'application/vnd.android.package-archive': 'apk',
  };
  return map[clean] || '';
}

export function inferMediaFilename(
  mimeType?: string,
  kind: 'image' | 'video' | 'audio' | 'document' | 'sticker' = 'document',
  explicitName?: string
): string {
  const safeExplicit = String(explicitName || '')
    .replace(/[\r\n\0/\\]+/g, '_')
    .trim()
    .slice(0, 180);
  if (safeExplicit) return safeExplicit;
  const ext = inferExtensionFromMime(mimeType);
  if (kind === 'sticker') return `sticker.${ext || 'webp'}`;
  if (kind === 'image') return `photo.${ext || 'jpg'}`;
  if (kind === 'video') return `video.${ext || 'mp4'}`;
  if (kind === 'audio') return `voice_note.${ext || 'ogg'}`;
  return ext ? `file.${ext}` : 'attachment.bin';
}

function getCacheFilePaths(mediaId: string): { binPath: string; metaPath: string } {
  if (!fs.existsSync(MEDIA_CACHE_DIR)) {
    fs.mkdirSync(MEDIA_CACHE_DIR, { recursive: true });
  }
  const hash = crypto.createHash('sha256').update(mediaId).digest('hex');
  const binPath = path.resolve(MEDIA_CACHE_DIR, `${hash}.bin`);
  const metaPath = path.resolve(MEDIA_CACHE_DIR, `${hash}.json`);
  const prefix = `${MEDIA_CACHE_DIR}${path.sep}`;
  if (!binPath.startsWith(prefix) || !metaPath.startsWith(prefix)) {
    throw new Error('Invalid media cache path');
  }
  return { binPath, metaPath };
}

function pruneMediaCacheIfNeeded(): void {
  try {
    if (!fs.existsSync(MEDIA_CACHE_DIR)) return;
    const entries = fs
      .readdirSync(MEDIA_CACHE_DIR)
      .filter((f) => f.endsWith('.json'))
      .map((f) => {
        const full = path.resolve(MEDIA_CACHE_DIR, f);
        try {
          const stat = fs.statSync(full);
          return { base: f.slice(0, -5), mtimeMs: stat.mtimeMs };
        } catch {
          return { base: f.slice(0, -5), mtimeMs: 0 };
        }
      })
      .sort((a, b) => a.mtimeMs - b.mtimeMs);

    if (entries.length <= MAX_CACHED_MEDIA_FILES) return;
    const removeCount = entries.length - MAX_CACHED_MEDIA_FILES;
    for (let i = 0; i < removeCount; i += 1) {
      const base = entries[i].base;
      const binFile = path.resolve(MEDIA_CACHE_DIR, `${base}.bin`);
      const jsonFile = path.resolve(MEDIA_CACHE_DIR, `${base}.json`);
      try {
        if (fs.existsSync(binFile)) fs.unlinkSync(binFile);
        if (fs.existsSync(jsonFile)) fs.unlinkSync(jsonFile);
      } catch {
        // Best-effort eviction
      }
    }
  } catch {
    // Non-blocking cache maintenance
  }
}

export function saveMediaToCache(
  mediaId: string,
  data: { buffer: Buffer; mimeType: string; fileName?: string }
): void {
  if (!isValidWhatsAppMediaId(mediaId)) return;
  try {
    const { binPath, metaPath } = getCacheFilePaths(mediaId);
    fs.writeFileSync(binPath, data.buffer);
    fs.writeFileSync(
      metaPath,
      JSON.stringify({
        mediaId,
        mimeType: data.mimeType || 'application/octet-stream',
        fileName: data.fileName || '',
        size: data.buffer.length,
        savedAt: Date.now(),
      }),
      'utf8'
    );
    pruneMediaCacheIfNeeded();
  } catch {
    // Best-effort local disk cache
  }
}

export function readMediaFromCache(
  mediaId: string
): { buffer: Buffer; mimeType: string; fileName: string } | null {
  if (!isValidWhatsAppMediaId(mediaId)) return null;
  try {
    const { binPath, metaPath } = getCacheFilePaths(mediaId);
    if (!fs.existsSync(binPath) || !fs.existsSync(metaPath)) return null;
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as {
      mimeType?: string;
      fileName?: string;
    };
    const buffer = fs.readFileSync(binPath);
    if (!buffer || buffer.length === 0) return null;
    return {
      buffer,
      mimeType: meta.mimeType || 'application/octet-stream',
      fileName: meta.fileName || '',
    };
  } catch {
    return null;
  }
}

export async function downloadWhatsAppMedia(
  mediaId: string,
  targetPhoneNumberId?: string
): Promise<{
  buffer: Buffer;
  mimeType: string;
  fileName: string;
}> {
  const cleanId = String(mediaId || '').trim();
  if (!isValidWhatsAppMediaId(cleanId)) {
    throw new Error('Invalid WhatsApp media ID');
  }

  const cached = readMediaFromCache(cleanId);
  if (cached) {
    return cached;
  }

  syncConfigFromEnv();
  const targetAcct = targetPhoneNumberId
    ? findWhatsAppAccountByPhoneNumberId(targetPhoneNumberId)
    : null;
  const effectiveToken = targetAcct?.accessToken || config.accessToken;
  const effectiveVersion = targetAcct?.graphApiVersion || config.graphApiVersion;
  if (!effectiveToken) {
    throw new Error('Meta Cloud API credentials are not configured on the server.');
  }

  // Step 1: Retrieve short-lived signed download URL from Meta Graph API
  const metaEndpoint = `https://graph.facebook.com/${effectiveVersion}/${encodeURIComponent(
    cleanId
  )}`;
  const metaResp = await fetch(metaEndpoint, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${effectiveToken}`,
      Accept: 'application/json',
    },
  });

  const metaData = (await metaResp.json()) as {
    url?: string;
    mime_type?: string;
    file_size?: number;
    error?: { code?: number; message?: string };
  };

  if (!metaResp.ok || !metaData.url) {
    throw new Error(
      metaData.error?.message || `Meta Graph API could not resolve media (${metaResp.status})`
    );
  }

  if (!isAllowedMetaDownloadUrl(metaData.url)) {
    throw new Error('Blocked media download from untrusted host');
  }

  // Step 2: Download raw media binary bytes from Meta CDN with Bearer auth
  const binResp = await fetch(metaData.url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${effectiveToken}`,
      'User-Agent': 'VoxCloud-WhatsApp-MediaProxy/1.0',
    },
  });

  if (!binResp.ok) {
    throw new Error(`Meta media CDN returned HTTP ${binResp.status}`);
  }

  const arrayBuf = await binResp.arrayBuffer();
  const buffer = Buffer.from(arrayBuf);
  if (buffer.length === 0) {
    throw new Error('Downloaded media file was empty');
  }

  const headerMime = (binResp.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  const metaMime = String(metaData.mime_type || '').split(';')[0].trim().toLowerCase();
  const mimeType =
    metaMime ||
    (headerMime && headerMime !== 'application/octet-stream' ? headerMime : '') ||
    headerMime ||
    'application/octet-stream';

  const cdHeader = binResp.headers.get('content-disposition') || '';
  const cdMatch = cdHeader.match(/filename\*?=(?:UTF-8''|")?([^";\r\n]+)/i);
  const rawCdName = cdMatch?.[1] ? decodeURIComponent(cdMatch[1].replace(/^"|"$/g, '').trim()) : '';
  const inferredKind: 'image' | 'video' | 'audio' | 'document' = mimeType.startsWith('image/')
    ? 'image'
    : mimeType.startsWith('video/')
    ? 'video'
    : mimeType.startsWith('audio/')
    ? 'audio'
    : 'document';
  const fileName = inferMediaFilename(mimeType, inferredKind, rawCdName || undefined);

  saveMediaToCache(cleanId, { buffer, mimeType, fileName });

  return { buffer, mimeType, fileName };
}

export async function uploadWhatsAppMedia(params: {
  fileName: string;
  mimeType: string;
  base64Data: string;
}): Promise<{ mediaId: string; mediaUrl: string; mode: 'live' | 'simulator' }> {
  const normalizedMime = (params.mimeType || 'application/octet-stream')
    .split(';')[0]
    .trim()
    .toLowerCase();
  const allowedMimes = [
    'image/jpeg',
    'image/jpg',
    'image/png',
    'image/webp',
    'video/mp4',
    'video/3gpp',
    'application/pdf',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.ms-powerpoint',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'text/plain',
    'text/csv',
    'application/json',
    'application/zip',
    'application/x-zip-compressed',
    'application/octet-stream',
    'audio/ogg',
    'audio/opus',
    'audio/mpeg',
    'audio/mp4',
    'audio/aac',
    'audio/amr',
    'audio/webm',
  ];
  const uploadMime = allowedMimes.includes(normalizedMime)
    ? normalizedMime
    : 'application/octet-stream';

  const buffer = Buffer.from(params.base64Data, 'base64');
  const maxBytes = uploadMime.startsWith('video/') ? 16 * 1024 * 1024 : 20 * 1024 * 1024;
  if (buffer.length > maxBytes) {
    throw new Error(
      uploadMime.startsWith('video/')
        ? 'Video exceeds WhatsApp Cloud API maximum size of 16 MB'
        : 'Attachment exceeds maximum size of 20 MB'
    );
  }

  if (!isLiveMetaConfigured()) {
    const simMediaId = `sim_media_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    saveMediaToCache(simMediaId, {
      buffer,
      mimeType: normalizedMime || uploadMime,
      fileName: params.fileName || 'upload',
    });
    return {
      mediaId: simMediaId,
      mediaUrl: `/api/whatsapp/media/${encodeURIComponent(simMediaId)}`,
      mode: 'simulator',
    };
  }

  const endpoint = `https://graph.facebook.com/${config.graphApiVersion}/${encodeURIComponent(
    config.phoneNumberId
  )}/media`;

  const form = new FormData();
  form.append('messaging_product', 'whatsapp');
  form.append('type', uploadMime);
  const blob = new Blob([buffer], { type: uploadMime });
  form.append('file', blob, params.fileName || 'upload');

  const resp = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.accessToken}`,
    },
    body: form,
  });

  const data = (await resp.json()) as {
    id?: string;
    error?: { code?: number; message?: string; error_data?: { details?: string } };
  };

  if (!resp.ok || !data.id) {
    const codePrefix = data.error?.code ? `#${data.error.code} ` : '';
    const details = data.error?.error_data?.details ? ` — ${data.error.error_data.details}` : '';
    throw new Error(
      `${codePrefix}${data.error?.message || `Meta media upload failed (HTTP ${resp.status})`}${details}`
    );
  }

  saveMediaToCache(data.id, {
    buffer,
    mimeType: normalizedMime || uploadMime,
    fileName: params.fileName || 'upload',
  });

  return {
    mediaId: data.id,
    mediaUrl: `/api/whatsapp/media/${encodeURIComponent(data.id)}`,
    mode: 'live',
  };
}

export async function sendWhatsAppGraphMessage(
  params: SendMessageParams
): Promise<{ waMessageId: string; mode: 'live' | 'simulator'; rawResponse?: unknown }> {
  const recipient = normalizeWhatsAppDigits(params.to);
  if (recipient.length < 8 || recipient.length > 16) {
    throw new Error(
      `Invalid recipient phone number "${params.to}". Use full number with country code (e.g., 919266424088).`
    );
  }

  const targetAcct = params.phoneNumberId
    ? findWhatsAppAccountByPhoneNumberId(params.phoneNumberId)
    : null;
  const effectivePhoneNumberId = targetAcct?.phoneNumberId || config.phoneNumberId;
  const effectiveAccessToken = targetAcct?.accessToken || config.accessToken;
  const effectiveGraphVersion = targetAcct?.graphApiVersion || config.graphApiVersion;

  if (!effectivePhoneNumberId || !effectiveAccessToken) {
    const simId = `wamid.SIM_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    return { waMessageId: simId, mode: 'simulator' };
  }

  const endpoint = `https://graph.facebook.com/${effectiveGraphVersion}/${encodeURIComponent(
    effectivePhoneNumberId
  )}/messages`;

  let payload: Record<string, unknown> = {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: recipient,
  };

  if (params.type === 'text') {
    const bodyText = params.body || '';
    payload = {
      ...payload,
      type: 'text',
      text: {
        preview_url: /https?:\/\/\S+/i.test(bodyText),
        body: bodyText,
      },
    };
  } else if (params.type === 'image') {
    payload = {
      ...payload,
      type: 'image',
      image: params.mediaId
        ? { id: params.mediaId, caption: params.body || '' }
        : { link: params.mediaUrl, caption: params.body || '' },
    };
  } else if (params.type === 'video') {
    payload = {
      ...payload,
      type: 'video',
      video: params.mediaId
        ? { id: params.mediaId, caption: params.body || '' }
        : { link: params.mediaUrl, caption: params.body || '' },
    };
  } else if (params.type === 'document') {
    payload = {
      ...payload,
      type: 'document',
      document: params.mediaId
        ? {
            id: params.mediaId,
            filename: params.mediaName || 'document.pdf',
            caption: params.body || '',
          }
        : {
            link: params.mediaUrl,
            filename: params.mediaName || 'document.pdf',
            caption: params.body || '',
          },
    };
  } else if (params.type === 'audio') {
    payload = {
      ...payload,
      type: 'audio',
      audio: params.mediaId ? { id: params.mediaId } : { link: params.mediaUrl },
    };
  } else if (params.type === 'call_permission') {
    payload = {
      ...payload,
      type: 'interactive',
      interactive: {
        type: 'call_permission_request',
        action: { name: 'call_permission_request' },
        body: {
          text:
            params.body ||
            'May our support specialist call you on WhatsApp to assist with your inquiry?',
        },
      },
    };
  } else if (params.type === 'interactive' && params.interactive) {
    if (params.interactive.kind === 'button') {
      payload = {
        ...payload,
        type: 'interactive',
        interactive: {
          type: 'button',
          ...(params.interactive.header
            ? { header: { type: 'text', text: params.interactive.header } }
            : {}),
          body: { text: params.interactive.body },
          ...(params.interactive.footer ? { footer: { text: params.interactive.footer } } : {}),
          action: {
            buttons: (params.interactive.buttons || []).slice(0, 3).map((b) => ({
              type: 'reply',
              reply: { id: b.id, title: b.title.slice(0, 20) },
            })),
          },
        },
      };
    } else {
      payload = {
        ...payload,
        type: 'interactive',
        interactive: {
          type: 'list',
          ...(params.interactive.header
            ? { header: { type: 'text', text: params.interactive.header } }
            : {}),
          body: { text: params.interactive.body },
          ...(params.interactive.footer ? { footer: { text: params.interactive.footer } } : {}),
          action: {
            button: (params.interactive.listButtonText || 'View Options').slice(0, 20),
            sections: [
              {
                title: 'Menu Options',
                rows: (params.interactive.rows || []).slice(0, 10).map((r) => ({
                  id: r.id,
                  title: r.title.slice(0, 24),
                  description: r.description?.slice(0, 72) || '',
                })),
              },
            ],
          },
        },
      };
    }
  } else if (params.type === 'template') {
    const templateName = (params.templateName || 'hello_world').trim();
    let languageCode = (params.templateLanguage || 'en_US').trim();
    const rawVars = Array.isArray(params.templateVariables) ? params.templateVariables : [];
    const cleanedVars = rawVars.map((v) =>
      String(v ?? '')
        .replace(/[\r\n\t]+/g, ' ')
        .replace(/\s{2,}/g, ' ')
        .trim()
    );

    // Resolve live Meta template schema so pre-approved templates with media headers,
    // text header variables, named parameters, OTP/URL/copy-code buttons, or differing
    // language codes (e.g. `en` vs `en_US`) ALWAYS match Meta's exact schema!
    let schema: RawMetaTemplateRecord | null = null;
    if (config.wabaId) {
      schema = await resolveMetaTemplateSchema(templateName, languageCode);
    }

    if (schema?.language) {
      languageCode = schema.language;
    }

    const components: Array<Record<string, unknown>> = [];

    if (schema && Array.isArray(schema.components)) {
      const isNamedFormat =
        String(schema.parameter_format || '').toUpperCase() === 'NAMED';

      // 1. HEADER component (Media or dynamic Text header)
      const headerComp = schema.components.find((c) => c.type === 'HEADER');
      if (headerComp) {
        const fmt = String(headerComp.format || '').toUpperCase();
        if (fmt === 'IMAGE' || fmt === 'VIDEO' || fmt === 'DOCUMENT') {
          const mediaLink =
            (params.templateHeaderMediaUrl || params.mediaUrl || '').trim() ||
            (fmt === 'IMAGE'
              ? DEFAULT_SAMPLE_HEADER_IMAGE
              : fmt === 'VIDEO'
              ? DEFAULT_SAMPLE_HEADER_VIDEO
              : DEFAULT_SAMPLE_HEADER_DOCUMENT);
          const lowerFmt = fmt.toLowerCase();
          components.push({
            type: 'header',
            parameters: [
              {
                type: lowerFmt,
                [lowerFmt]:
                  lowerFmt === 'document'
                    ? { link: mediaLink, filename: params.mediaName || 'Document.pdf' }
                    : { link: mediaLink },
              },
            ],
          });
        } else if (fmt === 'TEXT' && headerComp.text) {
          const headerTokens = extractPlaceholderTokens(headerComp.text);
          if (headerTokens.count > 0) {
            const defaultHeaderSample =
              headerComp.example?.header_text?.[0] ||
              headerComp.example?.header_text_named_params?.[0]?.example ||
              'Update';
            const headerVal =
              (params.templateHeaderText || '').trim() || defaultHeaderSample;
            components.push({
              type: 'header',
              parameters: [
                headerTokens.isNamed || isNamedFormat
                  ? {
                      type: 'text',
                      parameter_name: headerTokens.names[0] || 'header_param',
                      text: headerVal,
                    }
                  : { type: 'text', text: headerVal },
              ],
            });
          }
        }
      }

      // 2. BODY component (positional or named variables, exact count expected by Meta)
      const bodyComp = schema.components.find((c) => c.type === 'BODY');
      if (bodyComp) {
        const bodyTokens = extractPlaceholderTokens(bodyComp.text || '');
        const namedSamples = bodyComp.example?.body_text_named_params || [];
        const positionalSamples = bodyComp.example?.body_text?.[0] || [];
        const expectedBodyCount =
          schema.category === 'AUTHENTICATION'
            ? Math.max(1, bodyTokens.count)
            : Math.max(bodyTokens.count, positionalSamples.length, namedSamples.length);

        if (expectedBodyCount > 0) {
          const bodyParameters = Array.from({ length: expectedBodyCount }, (_, idx) => {
            const provided = cleanedVars[idx];
            const fallbackSample =
              namedSamples[idx]?.example ||
              positionalSamples[idx] ||
              (schema!.category === 'AUTHENTICATION' ? '482910' : `Value ${idx + 1}`);
            const val = provided && provided.length > 0 ? provided : String(fallbackSample);

            if (bodyTokens.isNamed || isNamedFormat) {
              const pName =
                bodyTokens.names[idx] ||
                namedSamples[idx]?.param_name ||
                `param_${idx + 1}`;
              return { type: 'text', parameter_name: pName, text: val };
            }
            return { type: 'text', text: val };
          });

          components.push({
            type: 'body',
            parameters: bodyParameters,
          });
        }
      }

      // 3. BUTTONS component (AUTHENTICATION OTP, COPY_CODE coupon, or dynamic {{1}} URL buttons)
      const buttonsComp = schema.components.find((c) => c.type === 'BUTTONS');
      if (buttonsComp && Array.isArray(buttonsComp.buttons)) {
        buttonsComp.buttons.forEach((btn, idx) => {
          const bType = String(btn.type || '').toUpperCase();
          const btnExample = Array.isArray(btn.example) ? btn.example[0] : btn.example;

          if (schema!.category === 'AUTHENTICATION' && (bType === 'OTP' || bType === 'URL' || bType === 'COPY_CODE')) {
            const otpVal =
              (params.templateButtonParam || cleanedVars[0] || '').trim() || '482910';
            components.push({
              type: 'button',
              sub_type: 'url',
              index: String(idx),
              parameters: [{ type: 'text', text: otpVal }],
            });
          } else if (bType === 'COPY_CODE') {
            const codeVal =
              (params.templateButtonParam || '').trim() ||
              (btnExample ? String(btnExample).trim() : 'SAVE20');
            components.push({
              type: 'button',
              sub_type: 'copy_code',
              index: String(idx),
              parameters: [{ type: 'coupon_code', coupon_code: codeVal }],
            });
          } else if (bType === 'URL' && btn.url && /\{\{[^}]+\}\}/.test(btn.url)) {
            const urlSuffix =
              (params.templateButtonParam || '').trim() ||
              (btnExample ? String(btnExample).trim() : 'details');
            components.push({
              type: 'button',
              sub_type: 'url',
              index: String(idx),
              parameters: [{ type: 'text', text: urlSuffix }],
            });
          }
        });
      }
    } else {
      // Fallback when WABA schema lookup isn't available
      const nonEmptyVars =
        templateName === 'hello_world' ? [] : cleanedVars.filter((v) => v.length > 0);
      if (params.templateHeaderMediaUrl) {
        components.push({
          type: 'header',
          parameters: [{ type: 'image', image: { link: params.templateHeaderMediaUrl.trim() } }],
        });
      }
      if (nonEmptyVars.length > 0) {
        components.push({
          type: 'body',
          parameters: nonEmptyVars.map((v) => ({ type: 'text', text: v })),
        });
      }
    }

    payload = {
      ...payload,
      type: 'template',
      template: {
        name: templateName,
        language: { code: languageCode },
        ...(components.length > 0 ? { components } : {}),
      },
    };
  }

  try {
    const resp = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${effectiveAccessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });

    const data = (await resp.json()) as {
      messages?: { id: string }[];
      error?: {
        code?: number;
        message?: string;
        error_user_title?: string;
        error_user_msg?: string;
        error_data?: { details?: string };
      };
    };

    if (!resp.ok || !data.messages?.[0]?.id) {
      const err = data.error;
      const codePrefix = err?.code ? `#${err.code} ` : '';
      const details = err?.error_data?.details || err?.error_user_msg || '';
      const baseMsg =
        err?.message ||
        (params.type === 'call_permission'
          ? `Meta Call Permission API returned HTTP ${resp.status}`
          : `Meta WhatsApp API returned HTTP ${resp.status}`);
      const rawErr =
        details && !baseMsg.includes(details)
          ? `${codePrefix}${baseMsg} — ${details}`
          : `${codePrefix}${baseMsg}`;
      throw new Error(
        params.type === 'call_permission' ? formatCallingApiError(rawErr, err?.code) : rawErr
      );
    }

    return { waMessageId: data.messages[0].id, mode: 'live', rawResponse: data };
  } catch (err) {
    if (err instanceof Error) {
      throw err;
    }
    throw new Error('Failed to send WhatsApp message via Meta Cloud API');
  }
}

function normalizeSdpForMeta(rawSdp: string): string {
  const normalized = rawSdp
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => line.length > 0)
    .join('\r\n');
  return normalized ? `${normalized}\r\n` : rawSdp;
}

export function formatCallingApiError(rawMsg: string, code?: number): string {
  const lower = rawMsg.toLowerCase();
  if (code === 138015 || lower.includes('138015') || lower.includes('messaging limit')) {
    return `${rawMsg} | Meta Rule: WhatsApp Business Calling API requires a messaging limit of at least 2,000/day (complete Business Verification in Meta Business Manager to unlock Calling).`;
  }
  if (code === 138000 || lower.includes('138000') || lower.includes('calling is not enabled')) {
    return `${rawMsg} | Fix: Open Meta API Settings → click "Enable Meta Calling" (and ensure your phone number supports WhatsApp Calling API).`;
  }
  if (code === 138006 || lower.includes('138006') || lower.includes('call permission')) {
    return `${rawMsg} | Fix: Customer has not approved WhatsApp Call Permission yet. Send "Call Consent" from Shared Inbox (inside an active 24h chat) and ask the customer to tap Allow.`;
  }
  if (code === 138012 || lower.includes('138012')) {
    return `${rawMsg} | Meta Limit: Daily business-initiated call cap (100 connected calls / 24h) reached.`;
  }
  if (code === 131047 || lower.includes('131047') || lower.includes('24 hour') || lower.includes('re-engagement')) {
    return `${rawMsg} | Fix: 24-hour chat window is closed. Send an approved Template message first; once the customer replies, send Call Consent.`;
  }
  if (code === 141000 || lower.includes('141000')) {
    return `${rawMsg} | Fix: Phone Number ID is not active/registered on Cloud API or does not match your Access Token.`;
  }
  return rawMsg;
}

export async function sendWhatsAppCallSignal(params: {
  action: 'pre_accept' | 'accept' | 'reject' | 'terminate' | 'connect';
  callId?: string;
  to?: string;
  sdp?: string;
  sdpType?: 'offer' | 'answer';
}): Promise<{ ok: boolean; callId: string; mode: 'live' | 'simulator'; rawResponse?: unknown }> {
  if (!isLiveMetaConfigured()) {
    return {
      ok: true,
      callId: params.callId || `wacid.SIM_${Date.now()}`,
      mode: 'simulator',
    };
  }

  const endpoint = `https://graph.facebook.com/${config.graphApiVersion}/${encodeURIComponent(
    config.phoneNumberId
  )}/calls`;

  const payload: Record<string, unknown> = {
    messaging_product: 'whatsapp',
    action: params.action,
  };

  if (params.callId) {
    payload.call_id = params.callId;
  }
  if (params.to) {
    payload.to = normalizeWhatsAppDigits(params.to);
  }
  if (params.sdp && params.sdpType) {
    payload.session = {
      sdp_type: params.sdpType,
      sdp: normalizeSdpForMeta(params.sdp),
    };
  }

  const resp = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });

  const data = (await resp.json()) as {
    calls?: { id: string }[];
    success?: boolean;
    error?: {
      message?: string;
      code?: number;
      error_user_msg?: string;
      error_data?: { details?: string };
    };
  };

  if (!resp.ok) {
    const err = data.error;
    const codePrefix = err?.code ? `#${err.code} ` : '';
    const details = err?.error_data?.details || err?.error_user_msg || '';
    if (err?.error_data?.details) {
      console.warn('Meta Calling API Rejection Details:', err.error_data.details);
    }
    const baseMsg = err?.message || `Meta Calling API returned HTTP ${resp.status}`;
    const fullError =
      details && !baseMsg.includes(details)
        ? `${codePrefix}${baseMsg} — ${details}`
        : `${codePrefix}${baseMsg}`;
    throw new Error(formatCallingApiError(fullError, err?.code));
  }

  return {
    ok: true,
    callId: params.callId || data.calls?.[0]?.id || `wacid.${Date.now()}`,
    mode: 'live',
    rawResponse: data,
  };
}

const VALID_TEMPLATE_STATUSES = new Set<TemplateStatus>([
  'APPROVED',
  'PENDING',
  'REJECTED',
  'PAUSED',
  'DISABLED',
  'IN_APPEAL',
  'PENDING_DELETION',
  'FLAGGED',
]);

export function normalizeTemplateStatus(raw: unknown): TemplateStatus {
  const upper = String(raw || 'PENDING').trim().toUpperCase() as TemplateStatus;
  return VALID_TEMPLATE_STATUSES.has(upper) ? upper : 'PENDING';
}

export interface SyncedWabaTemplate {
  metaTemplateId?: string;
  name: string;
  category: 'MARKETING' | 'UTILITY' | 'AUTHENTICATION';
  language: string;
  status: TemplateStatus;
  rejectedReason?: string;
  qualityScore: 'GREEN' | 'YELLOW' | 'RED' | 'UNKNOWN';
  headerFormat: 'NONE' | 'TEXT' | 'IMAGE' | 'VIDEO' | 'DOCUMENT' | 'LOCATION';
  headerText?: string;
  bodyText: string;
  footerText?: string;
  buttons?: TemplateButton[];
  sampleValues?: string[];
  variableCount: number;
}

async function resolveMetaTemplateSchema(
  templateName: string,
  preferredLanguage?: string
): Promise<RawMetaTemplateRecord | null> {
  if (!isLiveMetaConfigured() || !config.wabaId) return null;

  const pickMatch = (list: RawMetaTemplateRecord[]): RawMetaTemplateRecord | null => {
    const byName = list.filter((t) => t.name === templateName);
    if (byName.length === 0) return null;
    if (preferredLanguage) {
      const exactApproved = byName.find(
        (t) =>
          t.language === preferredLanguage &&
          String(t.status || '').toUpperCase() === 'APPROVED'
      );
      if (exactApproved) return exactApproved;
    }
    const anyApproved = byName.find((t) => String(t.status || '').toUpperCase() === 'APPROVED');
    if (anyApproved) return anyApproved;
    if (preferredLanguage) {
      const exactAny = byName.find((t) => t.language === preferredLanguage);
      if (exactAny) return exactAny;
    }
    return byName[0];
  };

  // Check warm 2-minute cache first
  if (rawTemplateCache.length > 0 && Date.now() - rawTemplateCacheFetchedAt < 120_000) {
    const cached = pickMatch(rawTemplateCache);
    if (cached) return cached;
  }

  // Targeted Graph API lookup for this exact template name
  try {
    const endpoint = `https://graph.facebook.com/${config.graphApiVersion}/${encodeURIComponent(
      config.wabaId
    )}/message_templates?name=${encodeURIComponent(
      templateName
    )}&fields=id,name,status,category,language,parameter_format,components,rejected_reason,quality_score&limit=20`;
    const resp = await fetch(endpoint, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${config.accessToken}`,
        Accept: 'application/json',
      },
    });
    if (!resp.ok) return null;
    const data = (await resp.json()) as { data?: RawMetaTemplateRecord[] };
    const found = Array.isArray(data.data) ? data.data : [];
    if (found.length > 0) {
      // Merge into cache
      for (const rec of found) {
        const idx = rawTemplateCache.findIndex(
          (c) => c.name === rec.name && c.language === rec.language
        );
        if (idx >= 0) rawTemplateCache[idx] = rec;
        else rawTemplateCache.push(rec);
      }
      rawTemplateCacheFetchedAt = Date.now();
    }
    return pickMatch(found);
  } catch {
    return null;
  }
}

export async function fetchWabaTemplates(): Promise<{
  mode: 'live' | 'simulator';
  templates: SyncedWabaTemplate[];
}> {
  if (!isLiveMetaConfigured() || !config.wabaId) {
    return {
      mode: 'simulator',
      templates: [
        {
          metaTemplateId: 'sim_hello_world',
          name: 'hello_world',
          category: 'UTILITY',
          language: 'en_US',
          status: 'APPROVED',
          qualityScore: 'GREEN',
          headerFormat: 'TEXT',
          headerText: 'Hello World',
          bodyText:
            'Welcome and congratulations!! This message demonstrates your ability to send a WhatsApp message notification from the Cloud API, hosted by Meta.',
          footerText: 'WhatsApp Business Platform sample message',
          variableCount: 0,
        },
        {
          metaTemplateId: 'sim_order_confirm',
          name: 'order_confirmation_update',
          category: 'UTILITY',
          language: 'en_US',
          status: 'APPROVED',
          qualityScore: 'GREEN',
          headerFormat: 'TEXT',
          headerText: 'Order Confirmed',
          bodyText:
            'Hi {{1}}, your order #{{2}} has been confirmed and will be dispatched shortly.',
          footerText: 'Thank you for shopping with us',
          sampleValues: ['Rahul', 'ORD-4821'],
          variableCount: 2,
        },
      ],
    };
  }

  const endpoint = `https://graph.facebook.com/${config.graphApiVersion}/${encodeURIComponent(
    config.wabaId
  )}/message_templates?fields=id,name,status,category,language,parameter_format,components,rejected_reason,quality_score&limit=100`;

  const resp = await fetch(endpoint, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${config.accessToken}`,
      Accept: 'application/json',
    },
  });

  const data = (await resp.json()) as {
    data?: RawMetaTemplateRecord[];
    error?: { message?: string };
  };

  if (!resp.ok) {
    throw new Error(data.error?.message || `WABA template fetch failed with HTTP ${resp.status}`);
  }

  rawTemplateCache = Array.isArray(data.data) ? data.data : [];
  rawTemplateCacheFetchedAt = Date.now();

  const templates: SyncedWabaTemplate[] = rawTemplateCache.map((tpl) => {
    const headerComp = tpl.components?.find((c) => c.type === 'HEADER');
    const bodyComp = tpl.components?.find((c) => c.type === 'BODY');
    const footerComp = tpl.components?.find((c) => c.type === 'FOOTER');
    const buttonsComp = tpl.components?.find((c) => c.type === 'BUTTONS');

    const rawFmt = String(headerComp?.format || (headerComp?.text ? 'TEXT' : 'NONE')).toUpperCase();
    const headerFormat: SyncedWabaTemplate['headerFormat'] =
      rawFmt === 'TEXT' ||
      rawFmt === 'IMAGE' ||
      rawFmt === 'VIDEO' ||
      rawFmt === 'DOCUMENT' ||
      rawFmt === 'LOCATION'
        ? rawFmt
        : 'NONE';

    const header = headerComp?.text;
    const body = bodyComp?.text || 'Template message';
    const footer = footerComp?.text;
    const tokens = extractPlaceholderTokens(body);

    const cat: 'MARKETING' | 'UTILITY' | 'AUTHENTICATION' =
      tpl.category === 'MARKETING' ||
      tpl.category === 'UTILITY' ||
      tpl.category === 'AUTHENTICATION'
        ? tpl.category
        : 'UTILITY';

    const rawQuality = String(tpl.quality_score?.score || 'UNKNOWN').toUpperCase();
    const qualityScore: 'GREEN' | 'YELLOW' | 'RED' | 'UNKNOWN' =
      rawQuality === 'GREEN' || rawQuality === 'YELLOW' || rawQuality === 'RED'
        ? rawQuality
        : 'UNKNOWN';

    const buttons: TemplateButton[] = (buttonsComp?.buttons || [])
      .slice(0, 5)
      .map((b): TemplateButton => {
        const bType = String(b.type || 'QUICK_REPLY').toUpperCase();
        const safeType: TemplateButton['type'] =
          bType === 'URL' || bType === 'PHONE_NUMBER' || bType === 'COPY_CODE'
            ? bType
            : 'QUICK_REPLY';
        const ex = Array.isArray(b.example) ? b.example[0] : b.example;
        return {
          type: safeType,
          text: String(b.text || (safeType === 'COPY_CODE' ? 'Copy Code' : 'Button')).slice(0, 40),
          ...(b.url ? { url: String(b.url).slice(0, 300) } : {}),
          ...(b.phone_number ? { phone_number: String(b.phone_number).slice(0, 32) } : {}),
          ...(ex ? { example: String(ex).slice(0, 80) } : {}),
        };
      });

    const positionalSamples = Array.isArray(bodyComp?.example?.body_text?.[0])
      ? bodyComp!.example!.body_text![0].slice(0, 10).map((s) => String(s))
      : undefined;
    const namedSamples = Array.isArray(bodyComp?.example?.body_text_named_params)
      ? bodyComp!.example!.body_text_named_params!.slice(0, 10).map((p) => String(p.example || ''))
      : undefined;
    const sampleValues =
      positionalSamples && positionalSamples.length > 0
        ? positionalSamples
        : namedSamples && namedSamples.length > 0
        ? namedSamples
        : undefined;

    const rejectedReason =
      tpl.rejected_reason && tpl.rejected_reason !== 'NONE'
        ? String(tpl.rejected_reason).slice(0, 200)
        : undefined;

    const variableCount = Math.max(
      tokens.count,
      cat === 'AUTHENTICATION' ? 1 : 0,
      sampleValues ? sampleValues.length : 0
    );

    return {
      metaTemplateId: tpl.id ? String(tpl.id).slice(0, 64) : undefined,
      name: tpl.name,
      category: cat,
      language: tpl.language || 'en_US',
      status: normalizeTemplateStatus(tpl.status),
      rejectedReason,
      qualityScore,
      headerFormat,
      headerText: header,
      bodyText: body,
      footerText: footer,
      ...(buttons.length > 0 ? { buttons } : {}),
      ...(sampleValues && sampleValues.length > 0 ? { sampleValues } : {}),
      variableCount: Math.min(10, variableCount),
    };
  });

  return { mode: 'live', templates };
}

export interface MetaTemplateComponentParam {
  type?: string;
  text?: string;
  parameter_name?: string;
  payload?: string;
  currency?: { fallback_value?: string; code?: string; amount_1000?: number };
  date_time?: { fallback_value?: string };
  image?: { link?: string; id?: string };
  video?: { link?: string; id?: string };
  document?: { link?: string; id?: string; filename?: string };
}

export interface MetaTemplateComponentInput {
  type?: string;
  sub_type?: string;
  index?: string | number;
  parameters?: MetaTemplateComponentParam[];
}

export interface RenderedTemplateMessage {
  renderedBody: string;
  templateName: string;
  headerMediaUrl?: string;
  headerMediaType?: 'image' | 'video' | 'document';
  headerMediaName?: string;
  buttons?: Array<{ id: string; title: string }>;
  matchedWabaTemplate: boolean;
}

function extractParamDisplayText(p: MetaTemplateComponentParam): string {
  if (!p) return '';
  if (typeof p.text === 'string') return p.text;
  if (p.currency?.fallback_value) return p.currency.fallback_value;
  if (p.currency && typeof p.currency.amount_1000 === 'number') {
    const val = (p.currency.amount_1000 / 1000).toFixed(2);
    return p.currency.code ? `${p.currency.code} ${val}` : val;
  }
  if (p.date_time?.fallback_value) return p.date_time.fallback_value;
  if (typeof p.payload === 'string') return p.payload;
  return '';
}

function interpolateTemplateText(
  rawText: string,
  params: MetaTemplateComponentParam[],
  fallbackVars?: string[]
): string {
  if (!rawText) return '';
  const namedMap = new Map<string, string>();
  const positionalValues: string[] = [];

  for (const p of params) {
    const val = extractParamDisplayText(p);
    if (p.parameter_name) {
      namedMap.set(p.parameter_name.trim().toLowerCase(), val);
    }
    positionalValues.push(val);
  }
  if (positionalValues.length === 0 && Array.isArray(fallbackVars)) {
    for (const v of fallbackVars) positionalValues.push(String(v ?? ''));
  }

  let seqIdx = 0;
  return rawText.replace(/\{\{\s*([^}]+?)\s*\}\}/g, (match, token: string) => {
    const clean = token.trim();
    if (/^\d+$/.test(clean)) {
      const idx = Number.parseInt(clean, 10) - 1;
      return positionalValues[idx] !== undefined && positionalValues[idx] !== ''
        ? positionalValues[idx]
        : match;
    }
    const namedVal = namedMap.get(clean.toLowerCase());
    if (namedVal !== undefined && namedVal !== '') return namedVal;
    const nextPos = positionalValues[seqIdx++];
    return nextPos !== undefined && nextPos !== '' ? nextPos : match;
  });
}

export async function renderWabaTemplateFromPayload(params: {
  templateName: string;
  languageCode?: string;
  components?: MetaTemplateComponentInput[];
  templateVariables?: string[];
  fallbackTemplates?: Array<{
    name: string;
    language?: string;
    headerText?: string;
    bodyText?: string;
    footerText?: string;
    buttons?: Array<{ text?: string }>;
  }>;
}): Promise<RenderedTemplateMessage> {
  const cleanName = String(params.templateName || '').trim();
  const cleanLang = String(params.languageCode || '').trim().toLowerCase();
  const comps = Array.isArray(params.components) ? params.components : [];
  const headerCompIn = comps.find((c) => String(c.type || '').toLowerCase() === 'header');
  const bodyCompIn = comps.find((c) => String(c.type || '').toLowerCase() === 'body');

  const headerParams = Array.isArray(headerCompIn?.parameters) ? headerCompIn!.parameters! : [];
  const bodyParams = Array.isArray(bodyCompIn?.parameters) ? bodyCompIn!.parameters! : [];

  let headerMediaUrl: string | undefined;
  let headerMediaType: 'image' | 'video' | 'document' | undefined;
  let headerMediaName: string | undefined;
  for (const hp of headerParams) {
    const t = String(hp.type || '').toLowerCase();
    if (t === 'image' && hp.image?.link) {
      headerMediaUrl = hp.image.link;
      headerMediaType = 'image';
    } else if (t === 'video' && hp.video?.link) {
      headerMediaUrl = hp.video.link;
      headerMediaType = 'video';
    } else if (t === 'document' && hp.document?.link) {
      headerMediaUrl = hp.document.link;
      headerMediaType = 'document';
      headerMediaName = hp.document.filename;
    }
  }

  const findInRawCache = (): RawMetaTemplateRecord | undefined => {
    const lower = cleanName.toLowerCase();
    return (
      rawTemplateCache.find(
        (t) =>
          t.name.toLowerCase() === lower &&
          (!cleanLang || String(t.language || '').toLowerCase() === cleanLang)
      ) || rawTemplateCache.find((t) => t.name.toLowerCase() === lower)
    );
  };

  let matchedRaw = findInRawCache();
  const cacheStale = Date.now() - rawTemplateCacheFetchedAt > 5 * 60 * 1000;
  if ((!matchedRaw || cacheStale) && isLiveMetaConfigured() && config.wabaId) {
    try {
      await fetchWabaTemplates();
      matchedRaw = findInRawCache();
    } catch {
      // Best-effort template sync; fall back to local templates below
    }
  }

  if (matchedRaw) {
    const hComp = matchedRaw.components?.find((c) => c.type === 'HEADER');
    const bComp = matchedRaw.components?.find((c) => c.type === 'BODY');
    const fComp = matchedRaw.components?.find((c) => c.type === 'FOOTER');
    const btnsComp = matchedRaw.components?.find((c) => c.type === 'BUTTONS');

    const renderedHeader = hComp?.text
      ? interpolateTemplateText(hComp.text, headerParams)
      : '';
    const renderedBodyCore = bComp?.text
      ? interpolateTemplateText(bComp.text, bodyParams, params.templateVariables)
      : '';
    const footerText = fComp?.text ? String(fComp.text).trim() : '';

    const parts = [renderedHeader, renderedBodyCore, footerText].filter(Boolean);
    const buttons = (btnsComp?.buttons || [])
      .slice(0, 5)
      .map((b, idx) => ({
        id: `tpl_btn_${idx}`,
        title: String(b.text || 'Button').slice(0, 40),
      }));

    return {
      renderedBody: parts.join('\n\n') || `Template: ${cleanName}`,
      templateName: matchedRaw.name,
      headerMediaUrl,
      headerMediaType,
      headerMediaName,
      ...(buttons.length > 0 ? { buttons } : {}),
      matchedWabaTemplate: true,
    };
  }

  // Fallback to locally stored workspace templates if Meta WABA cache didn't match
  if (Array.isArray(params.fallbackTemplates) && params.fallbackTemplates.length > 0) {
    const lower = cleanName.toLowerCase();
    const localTpl =
      params.fallbackTemplates.find(
        (t) =>
          t.name.toLowerCase() === lower &&
          (!cleanLang || String(t.language || '').toLowerCase() === cleanLang)
      ) || params.fallbackTemplates.find((t) => t.name.toLowerCase() === lower);

    if (localTpl) {
      const renderedHeader = localTpl.headerText
        ? interpolateTemplateText(localTpl.headerText, headerParams)
        : '';
      const renderedBodyCore = localTpl.bodyText
        ? interpolateTemplateText(localTpl.bodyText, bodyParams, params.templateVariables)
        : '';
      const footerText = localTpl.footerText ? String(localTpl.footerText).trim() : '';
      const parts = [renderedHeader, renderedBodyCore, footerText].filter(Boolean);
      const buttons = (localTpl.buttons || []).slice(0, 5).map((b, idx) => ({
        id: `tpl_btn_${idx}`,
        title: String(b.text || 'Button').slice(0, 40),
      }));
      return {
        renderedBody: parts.join('\n\n') || `Template: ${cleanName}`,
        templateName: localTpl.name,
        headerMediaUrl,
        headerMediaType,
        headerMediaName,
        ...(buttons.length > 0 ? { buttons } : {}),
        matchedWabaTemplate: true,
      };
    }
  }

  const rawValues = [
    ...bodyParams.map(extractParamDisplayText).filter(Boolean),
    ...(bodyParams.length === 0 && Array.isArray(params.templateVariables)
      ? params.templateVariables.filter(Boolean)
      : []),
  ];

  return {
    renderedBody: `Template: ${cleanName}${rawValues.length > 0 ? ` — ${rawValues.join(' · ')}` : ''}`,
    templateName: cleanName,
    headerMediaUrl,
    headerMediaType,
    headerMediaName,
    matchedWabaTemplate: false,
  };
}

export interface CreateWabaTemplateInput {
  name: string;
  category: 'MARKETING' | 'UTILITY' | 'AUTHENTICATION';
  language: string;
  headerText?: string;
  bodyText: string;
  footerText?: string;
  sampleValues?: string[];
  headerSampleValue?: string;
  buttons?: TemplateButton[];
}

export async function createWabaTemplate(input: CreateWabaTemplateInput): Promise<{
  mode: 'live' | 'simulator';
  template: SyncedWabaTemplate;
}> {
  const cleanName = input.name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 120);

  if (!cleanName || !/^[a-z0-9_]+$/.test(cleanName)) {
    throw new Error('Template name must contain only lowercase letters, numbers, and underscores.');
  }

  const category: 'MARKETING' | 'UTILITY' | 'AUTHENTICATION' =
    input.category === 'MARKETING' ||
    input.category === 'UTILITY' ||
    input.category === 'AUTHENTICATION'
      ? input.category
      : 'UTILITY';

  const language = (input.language || 'en_US').trim();
  if (!/^[a-z]{2}(_[A-Z]{2})?$/.test(language)) {
    throw new Error('Invalid language code. Use formats like en_US, en, hi, gu, mr.');
  }

  const bodyText = (input.bodyText || '').trim().slice(0, 1024);
  if (!bodyText) {
    throw new Error('Template body text is required.');
  }

  const headerText = (input.headerText || '').trim().slice(0, 60);
  const footerText = (input.footerText || '').trim().slice(0, 60);

  const bodyMatches = Array.from(bodyText.matchAll(/\{\{(\d+)\}\}/g));
  const variableCount = bodyMatches.reduce((max, m) => Math.max(max, Number(m[1]) || 0), 0);
  const sampleValues = Array.from({ length: variableCount }, (_, idx) => {
    const raw = input.sampleValues?.[idx]?.trim();
    return raw && raw.length > 0 ? raw : `Sample${idx + 1}`;
  });

  const cleanButtons: TemplateButton[] = (input.buttons || [])
    .slice(0, 3)
    .map((btn): TemplateButton => {
      const t = btn.type;
      const text = (btn.text || '').trim().slice(0, 25);
      if (t === 'URL') {
        const url = (btn.url || '').trim();
        if (!/^https?:\/\//i.test(url)) {
          throw new Error(`URL button "${text || 'Link'}" must start with https:// or http://`);
        }
        return {
          type: 'URL',
          text: text || 'Visit Website',
          url: url.slice(0, 300),
          ...(btn.example ? { example: btn.example.trim().slice(0, 80) } : {}),
        };
      }
      if (t === 'PHONE_NUMBER') {
        const phone = (btn.phone_number || '').trim();
        if (!/^\+?\d{7,18}$/.test(phone.replace(/[\s\-()]/g, ''))) {
          throw new Error(`Phone button "${text || 'Call'}" requires a valid phone number with country code.`);
        }
        return {
          type: 'PHONE_NUMBER',
          text: text || 'Call Us',
          phone_number: phone.replace(/[\s\-()]/g, ''),
        };
      }
      if (t === 'COPY_CODE') {
        return {
          type: 'COPY_CODE',
          text: text || 'Copy Code',
          example: (btn.example || 'SAVE20').trim().slice(0, 20),
        };
      }
      return {
        type: 'QUICK_REPLY',
        text: text || 'Reply',
      };
    });

  if (!isLiveMetaConfigured() || !config.wabaId) {
    return {
      mode: 'simulator',
      template: {
        metaTemplateId: `sim_tpl_${Date.now()}`,
        name: cleanName,
        category,
        language,
        status: 'PENDING',
        qualityScore: 'UNKNOWN',
        headerFormat: headerText ? 'TEXT' : 'NONE',
        headerText: headerText || undefined,
        bodyText,
        footerText: footerText || undefined,
        ...(cleanButtons.length > 0 ? { buttons: cleanButtons } : {}),
        ...(sampleValues.length > 0 ? { sampleValues } : {}),
        variableCount,
      },
    };
  }

  const components: Array<Record<string, unknown>> = [];

  if (headerText && category !== 'AUTHENTICATION') {
    const headerHasVar = /\{\{1\}\}/.test(headerText);
    components.push({
      type: 'HEADER',
      format: 'TEXT',
      text: headerText,
      ...(headerHasVar
        ? { example: { header_text: [input.headerSampleValue?.trim() || 'Update'] } }
        : {}),
    });
  }

  if (category === 'AUTHENTICATION') {
    components.push({
      type: 'BODY',
      add_security_recommendation: true,
    });
    components.push({
      type: 'FOOTER',
      code_expiration_minutes: 10,
    });
    components.push({
      type: 'BUTTONS',
      buttons: [
        {
          type: 'OTP',
          otp_type: 'COPY_CODE',
          text: cleanButtons[0]?.text || 'Copy Code',
        },
      ],
    });
  } else {
    components.push({
      type: 'BODY',
      text: bodyText,
      ...(variableCount > 0 ? { example: { body_text: [sampleValues] } } : {}),
    });

    if (footerText) {
      components.push({
        type: 'FOOTER',
        text: footerText,
      });
    }

    if (cleanButtons.length > 0) {
      components.push({
        type: 'BUTTONS',
        buttons: cleanButtons.map((b) => {
          if (b.type === 'URL') {
            return {
              type: 'URL',
              text: b.text,
              url: b.url,
              ...(b.url?.includes('{{1}}') ? { example: [b.example || 'order-123'] } : {}),
            };
          }
          if (b.type === 'PHONE_NUMBER') {
            return {
              type: 'PHONE_NUMBER',
              text: b.text,
              phone_number: b.phone_number,
            };
          }
          if (b.type === 'COPY_CODE') {
            return {
              type: 'COPY_CODE',
              example: b.example || 'SAVE20',
            };
          }
          return {
            type: 'QUICK_REPLY',
            text: b.text,
          };
        }),
      });
    }
  }

  const endpoint = `https://graph.facebook.com/${config.graphApiVersion}/${encodeURIComponent(
    config.wabaId
  )}/message_templates`;

  const resp = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      name: cleanName,
      category,
      language,
      allow_category_change: true,
      components,
    }),
  });

  const data = (await resp.json()) as {
    id?: string;
    status?: string;
    category?: string;
    error?: {
      code?: number;
      message?: string;
      error_user_title?: string;
      error_user_msg?: string;
      error_data?: { details?: string };
    };
  };

  if (!resp.ok) {
    const err = data.error;
    const prefix = err?.code ? `#${err.code} ` : '';
    const title = err?.error_user_title ? `${err.error_user_title}: ` : '';
    const detail = err?.error_user_msg || err?.error_data?.details || err?.message || `HTTP ${resp.status}`;
    throw new Error(`${prefix}${title}${detail}`);
  }

  const returnedCategory: 'MARKETING' | 'UTILITY' | 'AUTHENTICATION' =
    data.category === 'MARKETING' ||
    data.category === 'UTILITY' ||
    data.category === 'AUTHENTICATION'
      ? data.category
      : category;

  return {
    mode: 'live',
    template: {
      metaTemplateId: data.id ? String(data.id).slice(0, 64) : undefined,
      name: cleanName,
      category: returnedCategory,
      language,
      status: normalizeTemplateStatus(data.status || 'PENDING'),
      qualityScore: 'UNKNOWN',
      headerFormat: headerText && category !== 'AUTHENTICATION' ? 'TEXT' : 'NONE',
      headerText: headerText && category !== 'AUTHENTICATION' ? headerText : undefined,
      bodyText:
        category === 'AUTHENTICATION'
          ? '{{1}} is your verification code. For your security, do not share this code.'
          : bodyText,
      footerText:
        category === 'AUTHENTICATION'
          ? 'This code expires in 10 minutes.'
          : footerText || undefined,
      ...(cleanButtons.length > 0 ? { buttons: cleanButtons } : {}),
      ...(sampleValues.length > 0 ? { sampleValues } : {}),
      variableCount: category === 'AUTHENTICATION' ? 1 : variableCount,
    },
  };
}

export async function deleteWabaTemplate(params: {
  name: string;
  hsmId?: string;
}): Promise<{ ok: boolean; mode: 'live' | 'simulator' }> {
  const cleanName = params.name.trim().toLowerCase();
  if (!cleanName || !/^[a-z0-9_]+$/.test(cleanName)) {
    throw new Error('Invalid template name.');
  }

  if (!isLiveMetaConfigured() || !config.wabaId) {
    return { ok: true, mode: 'simulator' };
  }

  const query = new URLSearchParams({ name: cleanName });
  if (params.hsmId && /^\d+$/.test(params.hsmId.trim())) {
    query.set('hsm_id', params.hsmId.trim());
  }

  const endpoint = `https://graph.facebook.com/${config.graphApiVersion}/${encodeURIComponent(
    config.wabaId
  )}/message_templates?${query.toString()}`;

  const resp = await fetch(endpoint, {
    method: 'DELETE',
    headers: {
      Authorization: `Bearer ${config.accessToken}`,
      Accept: 'application/json',
    },
  });

  const data = (await resp.json()) as {
    success?: boolean;
    error?: { message?: string; error_user_msg?: string };
  };

  if (!resp.ok) {
    throw new Error(
      data.error?.error_user_msg ||
        data.error?.message ||
        `Meta template deletion failed (HTTP ${resp.status})`
    );
  }

  return { ok: true, mode: 'live' };
}

export async function getWhatsAppBusinessProfile(): Promise<{
  mode: 'live' | 'simulator';
  profile: WhatsAppBusinessProfile;
}> {
  if (!isLiveMetaConfigured()) {
    return {
      mode: 'simulator',
      profile: {
        about: 'Official WhatsApp Business Support',
        address: '',
        description: 'Connect live Meta credentials to load and edit your real WhatsApp Business profile.',
        email: '',
        vertical: 'OTHER',
        websites: [],
      },
    };
  }

  const endpoint = `https://graph.facebook.com/${config.graphApiVersion}/${encodeURIComponent(
    config.phoneNumberId
  )}/whatsapp_business_profile?fields=about,address,description,email,profile_picture_url,websites,vertical`;

  const resp = await fetch(endpoint, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${config.accessToken}`,
      Accept: 'application/json',
    },
  });

  const data = (await resp.json()) as {
    data?: Array<{
      about?: string;
      address?: string;
      description?: string;
      email?: string;
      vertical?: string;
      websites?: string[];
      profile_picture_url?: string;
    }>;
    error?: { message?: string };
  };

  if (!resp.ok) {
    throw new Error(data.error?.message || `Failed to load WhatsApp Business profile (HTTP ${resp.status})`);
  }

  const raw = data.data?.[0] || {};
  return {
    mode: 'live',
    profile: {
      about: raw.about || '',
      address: raw.address || '',
      description: raw.description || '',
      email: raw.email || '',
      vertical: raw.vertical || 'OTHER',
      websites: Array.isArray(raw.websites) ? raw.websites.slice(0, 2) : [],
      profilePictureUrl: raw.profile_picture_url || undefined,
    },
  };
}

export async function updateWhatsAppBusinessProfile(
  input: Partial<WhatsAppBusinessProfile>
): Promise<{ ok: boolean; mode: 'live' | 'simulator' }> {
  const cleanWebsites = (input.websites || [])
    .map((w) => w.trim())
    .filter(Boolean)
    .slice(0, 2);

  for (const w of cleanWebsites) {
    if (!/^https?:\/\//i.test(w)) {
      throw new Error(`Website URL "${w}" must start with https:// or http://`);
    }
  }

  if (!isLiveMetaConfigured()) {
    return { ok: true, mode: 'simulator' };
  }

  const endpoint = `https://graph.facebook.com/${config.graphApiVersion}/${encodeURIComponent(
    config.phoneNumberId
  )}/whatsapp_business_profile`;

  const body: Record<string, unknown> = {
    messaging_product: 'whatsapp',
    ...(typeof input.about === 'string' ? { about: input.about.trim().slice(0, 139) } : {}),
    ...(typeof input.address === 'string' ? { address: input.address.trim().slice(0, 256) } : {}),
    ...(typeof input.description === 'string'
      ? { description: input.description.trim().slice(0, 512) }
      : {}),
    ...(typeof input.email === 'string' && input.email.trim()
      ? { email: input.email.trim().slice(0, 128) }
      : {}),
    ...(typeof input.vertical === 'string' && input.vertical.trim()
      ? { vertical: input.vertical.trim().toUpperCase() }
      : {}),
    ...(cleanWebsites.length > 0 ? { websites: cleanWebsites } : {}),
  };

  const resp = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });

  const data = (await resp.json()) as {
    success?: boolean;
    error?: { message?: string; error_user_msg?: string };
  };

  if (!resp.ok) {
    throw new Error(
      data.error?.error_user_msg ||
        data.error?.message ||
        `Failed to update WhatsApp Business profile (HTTP ${resp.status})`
    );
  }

  return { ok: true, mode: 'live' };
}

export async function getWhatsAppCallingSettings(): Promise<{
  ok: boolean;
  mode: 'live' | 'simulator';
  callingStatus: string;
  callIconVisibility: string;
  callbackPermissionStatus: string;
  message: string;
}> {
  if (!isLiveMetaConfigured()) {
    return {
      ok: true,
      mode: 'simulator',
      callingStatus: 'SIMULATOR',
      callIconVisibility: 'DEFAULT',
      callbackPermissionStatus: 'ENABLED',
      message: 'Live Meta credentials not configured yet. Save Phone Number ID and Access Token first.',
    };
  }

  const endpoint = `https://graph.facebook.com/${config.graphApiVersion}/${encodeURIComponent(
    config.phoneNumberId
  )}/settings`;

  const resp = await fetch(endpoint, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${config.accessToken}`,
      Accept: 'application/json',
    },
  });

  const data = (await resp.json()) as {
    calling?: {
      status?: string;
      call_icon_visibility?: string;
      callback_permission_status?: string;
    };
    error?: { message?: string };
  };

  if (!resp.ok) {
    return {
      ok: false,
      mode: 'live',
      callingStatus: 'UNKNOWN',
      callIconVisibility: 'UNKNOWN',
      callbackPermissionStatus: 'UNKNOWN',
      message: data.error?.message || `Meta Calling settings lookup failed (HTTP ${resp.status})`,
    };
  }

  return {
    ok: true,
    mode: 'live',
    callingStatus: data.calling?.status || 'DISABLED',
    callIconVisibility: data.calling?.call_icon_visibility || 'DEFAULT',
    callbackPermissionStatus: data.calling?.callback_permission_status || 'DISABLED',
    message:
      data.calling?.status === 'ENABLED'
        ? 'WhatsApp Business Calling is ENABLED on this phone number.'
        : 'WhatsApp Business Calling is currently DISABLED on Meta. Click Enable Calling to activate incoming calls.',
  };
}

export async function enableWhatsAppCallingSettings(enabled = true): Promise<{
  ok: boolean;
  mode: 'live' | 'simulator';
  callingStatus: string;
  message: string;
}> {
  if (!isLiveMetaConfigured()) {
    return {
      ok: true,
      mode: 'simulator',
      callingStatus: enabled ? 'SIMULATOR_ENABLED' : 'SIMULATOR_DISABLED',
      message: enabled
        ? 'WhatsApp Calling simulator mode active. Save live Meta credentials to push this setting to Meta Graph API v21.0.'
        : 'WhatsApp Calling disabled in simulator mode.',
    };
  }

  const endpoint = `https://graph.facebook.com/${config.graphApiVersion}/${encodeURIComponent(
    config.phoneNumberId
  )}/settings`;

  const desiredStatus = enabled ? 'ENABLED' : 'DISABLED';

  const resp = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      calling: {
        status: desiredStatus,
        call_icon_visibility: 'DEFAULT',
        callback_permission_status: desiredStatus,
      },
    }),
  });

  const data = (await resp.json()) as {
    success?: boolean;
    error?: {
      code?: number;
      message?: string;
      error_user_msg?: string;
      error_data?: { details?: string };
    };
  };

  if (!resp.ok) {
    const err = data.error;
    const codePrefix = err?.code ? `#${err.code} ` : '';
    const details = err?.error_data?.details || err?.error_user_msg || '';
    const baseMsg =
      err?.message || `Failed to ${enabled ? 'enable' : 'disable'} Meta Calling (HTTP ${resp.status})`;
    const combined =
      details && !baseMsg.includes(details) ? `${codePrefix}${baseMsg} — ${details}` : `${codePrefix}${baseMsg}`;
    return {
      ok: false,
      mode: 'live',
      callingStatus: 'ERROR',
      message: formatCallingApiError(combined, err?.code),
    };
  }

  return {
    ok: true,
    mode: 'live',
    callingStatus: desiredStatus,
    message: `WhatsApp Business Calling ${enabled ? 'enabled' : 'disabled'} via Meta Graph API v21.0.`,
  };
}

export function isWithinBusinessHours(flow: IvrFlow): boolean {
  if (!flow.businessHours?.enabled) return true;
  const tz = flow.businessHours.timezone || 'Asia/Kolkata';
  const now = new Date();
  let currentDay = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][now.getDay()];
  let nowMin = now.getHours() * 60 + now.getMinutes();

  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(now);
    const weekday = parts.find((p) => p.type === 'weekday')?.value;
    const hourVal = Number(parts.find((p) => p.type === 'hour')?.value);
    const minVal = Number(parts.find((p) => p.type === 'minute')?.value);
    if (weekday) currentDay = weekday.slice(0, 3);
    if (Number.isFinite(hourVal) && Number.isFinite(minVal)) {
      nowMin = (hourVal % 24) * 60 + minVal;
    }
  } catch {
    // Fallback to system clock if timezone string is invalid
  }

  if (
    Array.isArray(flow.businessHours.days) &&
    flow.businessHours.days.length > 0 &&
    !flow.businessHours.days.includes(currentDay)
  ) {
    return false;
  }
  const [startH, startM] = (flow.businessHours.startHour || '09:00').split(':').map(Number);
  const [endH, endM] = (flow.businessHours.endHour || '18:00').split(':').map(Number);
  const startMin = (startH || 0) * 60 + (startM || 0);
  const endMin = (endH || 23) * 60 + (endM || 59);
  return nowMin >= startMin && nowMin <= endMin;
}
