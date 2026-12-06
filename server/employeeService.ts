import crypto from 'crypto';
import fs from 'fs';
import type {
  ActivityLog,
  ActivityLogType,
  AgentProfile,
  AgentStatus,
  AgentTeam,
  CallLog,
  Contact,
  Conversation,
  EmployeeRecord,
  IvrFlow,
  Message,
  MessageTemplate,
  UserRole,
} from '../src/types.ts';
import { getActivePhoneNumberId, getActiveWhatsAppAccountId } from './metaService.ts';
import { getVoxCloudDataPath } from './storagePaths.ts';

const DEFAULT_RTDB_URL =
  'https://perestier-default-rtdb.asia-southeast1.firebasedatabase.app';
const EMPLOYEES_LOCAL_CACHE = getVoxCloudDataPath('voxcloud_employees.json');
const WORKSPACE_LOCAL_CACHE = getVoxCloudDataPath('voxcloud_shared_workspace.json');

// Signing key for Employee session tokens: read from env or generate ephemeral cryptographically random key
const SESSION_SIGNING_SECRET =
  (process.env.EMPLOYEE_SESSION_SECRET || '').trim() ||
  crypto.randomBytes(32).toString('hex');

export interface StoredEmployee {
  uid: string;
  displayName: string;
  phone: string;
  normalizedPhone: string;
  role: UserRole;
  team: AgentTeam;
  status: AgentStatus;
  active: boolean;
  passwordSalt: string;
  passwordHash: string;
  lastLoginAt?: number;
  createdAt: number;
  updatedAt: number;
}

export interface VerifiedEmployeePayload {
  uid: string;
  phone: string;
  name: string;
  role: UserRole;
  team: AgentTeam;
  exp: number;
}

export interface SharedWorkspaceData {
  adminProfile?: {
    uid: string;
    displayName: string;
    email: string;
    avatarUrl?: string;
    team: AgentTeam;
    status: AgentStatus;
  };
  contacts: Record<string, Contact>;
  conversations: Record<string, Conversation>;
  messages: Record<string, Message>;
  callLogs: Record<string, CallLog>;
  templates: Record<string, MessageTemplate>;
  flows: Record<string, IvrFlow>;
  activityLogs: ActivityLog[];
  greetedPhones: Record<string, number>;
  deletedContactIds: Record<string, number>;
  deletedContactPhones: Record<string, number>;
  deletedConversationIds: Record<string, number>;
  deletedConversationPhones: Record<string, number>;
  updatedAt: number;
}

let employeesMap: Record<string, StoredEmployee> = {};
let employeesHydrated = false;
let employeesUpdatedAt = 0;
let lastEmployeesPulseCheckAt = 0;

let sharedWorkspace: SharedWorkspaceData = {
  contacts: {},
  conversations: {},
  messages: {},
  callLogs: {},
  templates: {},
  flows: {},
  activityLogs: [],
  greetedPhones: {},
  deletedContactIds: {},
  deletedContactPhones: {},
  deletedConversationIds: {},
  deletedConversationPhones: {},
  updatedAt: 0,
};
let workspaceHydrated = false;
let workspacePersistTimer: ReturnType<typeof setTimeout> | null = null;
let lastPulseCheckAt = 0;
let inboundRoundRobinCursor = 0;

// Simple sliding-window rate limiter for auth endpoints
const authRateMap = new Map<string, number[]>();

export function checkAuthRateLimit(key: string, maxAttempts = 12, windowMs = 5 * 60 * 1000): boolean {
  const now = Date.now();
  const history = (authRateMap.get(key) || []).filter((ts) => now - ts < windowMs);
  if (history.length >= maxAttempts) {
    authRateMap.set(key, history);
    return false;
  }
  history.push(now);
  authRateMap.set(key, history);
  return true;
}

function getRtdbBaseUrl(): string {
  const raw =
    process.env.FIREBASE_DATABASE_URL ||
    process.env.RTDB_DATABASE_URL ||
    process.env.VITE_RTDB_DATABASE_URL ||
    DEFAULT_RTDB_URL;
  return raw.trim().replace(/^["']|["']$/g, '').replace(/\/$/, '');
}

export function normalizePhoneDigits(raw: string): string {
  let digits = String(raw || '').replace(/[^\d]/g, '');
  if (digits.length === 11 && digits.startsWith('0')) {
    digits = digits.slice(1);
  }
  if (digits.length === 10 && /^[6-9]/.test(digits)) {
    digits = `91${digits}`;
  }
  return digits;
}

export function formatPhoneDisplay(raw: string): string {
  const digits = normalizePhoneDigits(raw);
  return digits ? `+${digits}` : '';
}

export function hashPassword(password: string): { salt: string; hash: string } {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return { salt, hash: derived };
}

export function verifyPassword(password: string, salt: string, expectedHash: string): boolean {
  if (!password || !salt || !expectedHash) return false;
  try {
    const derived = crypto.scryptSync(password, salt, 64);
    const expected = Buffer.from(expectedHash, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

export function signEmployeeSessionToken(emp: StoredEmployee): string {
  const payload: VerifiedEmployeePayload = {
    uid: emp.uid,
    phone: emp.phone,
    name: emp.displayName,
    role: emp.role,
    team: emp.team,
    exp: Math.floor(Date.now() / 1000) + 24 * 60 * 60, // 24 hours
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf-8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', SESSION_SIGNING_SECRET)
    .update(payloadB64)
    .digest('base64url');
  return `vox_emp.${payloadB64}.${sig}`;
}

export function verifyEmployeeSessionToken(token: string): VerifiedEmployeePayload | null {
  const parts = String(token || '').split('.');
  if (parts.length !== 3 || parts[0] !== 'vox_emp') return null;
  const [, payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64) return null;

  try {
    const expectedSig = crypto
      .createHmac('sha256', SESSION_SIGNING_SECRET)
      .update(payloadB64)
      .digest('base64url');
    const actualBuf = Buffer.from(sigB64, 'utf-8');
    const expectedBuf = Buffer.from(expectedSig, 'utf-8');
    if (actualBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(actualBuf, expectedBuf)) {
      return null;
    }
    const payload = JSON.parse(
      Buffer.from(payloadB64, 'base64url').toString('utf-8')
    ) as VerifiedEmployeePayload;

    if (!payload.uid || !payload.exp || payload.exp <= Math.floor(Date.now() / 1000)) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

async function rtdbGet<T>(subPath: string): Promise<T | null> {
  const baseUrl = getRtdbBaseUrl();
  if (!baseUrl) return null;
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3000);
    const resp = await fetch(`${baseUrl}/${subPath}.json`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    clearTimeout(timeout);
    if (!resp.ok) return null;
    return (await resp.json()) as T | null;
  } catch {
    return null;
  }
}

async function rtdbPut(subPath: string, data: unknown): Promise<void> {
  const baseUrl = getRtdbBaseUrl();
  if (!baseUrl) return;
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3500);
    await fetch(`${baseUrl}/${subPath}.json`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
      signal: controller.signal,
    });
    clearTimeout(timeout);
  } catch {
    // Best-effort persistence
  }
}

export async function ensureEmployeesHydrated(forceCheck = false): Promise<void> {
  if (!employeesHydrated) {
    employeesHydrated = true;

    try {
      if (fs.existsSync(EMPLOYEES_LOCAL_CACHE)) {
        const raw = fs.readFileSync(EMPLOYEES_LOCAL_CACHE, 'utf-8');
        const parsed = JSON.parse(raw) as Record<string, StoredEmployee>;
        if (parsed && typeof parsed === 'object') {
          employeesMap = { ...parsed, ...employeesMap };
        }
      }
    } catch {
      // Ignore local cache read error
    }

    const [remote, pulse] = await Promise.all([
      rtdbGet<Record<string, StoredEmployee>>('voxcloud/serverPrivate/employees'),
      rtdbGet<{ updatedAt?: number }>('voxcloud/serverPrivate/employeesPulse'),
    ]);
    if (remote && typeof remote === 'object') {
      employeesMap = { ...remote };
      persistEmployeesLocal();
    }
    if (pulse?.updatedAt) {
      employeesUpdatedAt = Math.max(employeesUpdatedAt, pulse.updatedAt);
    }
    lastEmployeesPulseCheckAt = Date.now();
    return;
  }

  if (forceCheck && Date.now() - lastEmployeesPulseCheckAt > 400) {
    lastEmployeesPulseCheckAt = Date.now();
    const pulse = await rtdbGet<{ updatedAt?: number }>('voxcloud/serverPrivate/employeesPulse');
    if (pulse?.updatedAt && pulse.updatedAt > employeesUpdatedAt) {
      const remote = await rtdbGet<Record<string, StoredEmployee>>('voxcloud/serverPrivate/employees');
      if (remote !== null && typeof remote === 'object') {
        employeesMap = { ...remote };
        employeesUpdatedAt = pulse.updatedAt;
        persistEmployeesLocal();
      } else if (remote === null) {
        employeesMap = {};
        employeesUpdatedAt = pulse.updatedAt;
        persistEmployeesLocal();
      }
    }
  }
}

function persistEmployeesLocal(): void {
  try {
    fs.writeFileSync(EMPLOYEES_LOCAL_CACHE, JSON.stringify(employeesMap), 'utf-8');
  } catch {
    // Ignore local fs write failure
  }
}

async function saveEmployees(): Promise<void> {
  const now = Date.now();
  employeesUpdatedAt = now;
  lastEmployeesPulseCheckAt = now;
  persistEmployeesLocal();
  await Promise.all([
    rtdbPut('voxcloud/serverPrivate/employees', employeesMap),
    rtdbPut('voxcloud/serverPrivate/employeesPulse', { updatedAt: now }),
    rtdbPut('voxcloud/sharedWorkspacePulse', { updatedAt: Math.max(now, sharedWorkspace.updatedAt || 0) }),
  ]);
}

function extractTimestampMs(val: unknown): number {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string') {
    const parsed = Date.parse(val);
    if (Number.isFinite(parsed)) return parsed;
  }
  if (val && typeof val === 'object') {
    const obj = val as {
      toMillis?: () => number;
      seconds?: number;
      _seconds?: number;
      nanoseconds?: number;
      _nanoseconds?: number;
    };
    if (typeof obj.toMillis === 'function') {
      try {
        return obj.toMillis();
      } catch {
        return 0;
      }
    }
    const secs = typeof obj.seconds === 'number' ? obj.seconds : obj._seconds;
    if (typeof secs === 'number' && Number.isFinite(secs)) {
      const nanos = typeof obj.nanoseconds === 'number' ? obj.nanoseconds : obj._nanoseconds || 0;
      return secs * 1000 + Math.floor(nanos / 1_000_000);
    }
  }
  return 0;
}

function mergeTombstoneMaps(
  localMap?: Record<string, number>,
  remoteMap?: Record<string, number>
): Record<string, number> {
  const merged: Record<string, number> = { ...(localMap || {}) };
  for (const [k, v] of Object.entries(remoteMap || {})) {
    const num = Number(v || 0);
    if (num > (merged[k] || 0)) {
      merged[k] = num;
    }
  }
  return merged;
}

function getContactDeletedAt(contactId: string, phone?: string): number {
  const byId = sharedWorkspace.deletedContactIds[contactId] || 0;
  const digits = phone ? normalizePhoneDigits(phone) : '';
  const byPhone = digits ? sharedWorkspace.deletedContactPhones[digits] || 0 : 0;
  return Math.max(byId, byPhone);
}

function getConversationDeletedAt(convId: string, phone?: string): number {
  const byId = sharedWorkspace.deletedConversationIds[convId] || 0;
  const digits = phone ? normalizePhoneDigits(phone) : '';
  const byPhone = digits ? sharedWorkspace.deletedConversationPhones[digits] || 0 : 0;
  return Math.max(byId, byPhone);
}

function getRecordAccountScopeKey(rec: {
  phoneNumberId?: string;
  whatsappAccountId?: string;
}): string {
  const pn = String(rec.phoneNumberId || '').trim();
  if (pn) return `pn_${pn}`;
  const wa = String(rec.whatsappAccountId || '').trim();
  if (wa && wa !== 'default' && wa !== 'acct_env_default') return `wa_${wa}`;
  return 'default';
}

function doesRecordMatchScope(
  rec: { phoneNumberId?: string; whatsappAccountId?: string },
  targetWaId: string,
  targetPhoneNumberId: string
): boolean {
  const recPn = String(rec.phoneNumberId || '').trim();
  const cleanTargetPn = String(targetPhoneNumberId || '').trim();
  if (recPn && cleanTargetPn) {
    return recPn === cleanTargetPn;
  }
  if (recPn && !cleanTargetPn) {
    return false;
  }
  const recWa = String(rec.whatsappAccountId || '').trim();
  if (!targetWaId || targetWaId === 'default' || targetWaId === 'acct_env_default') {
    return !recWa || recWa === 'default' || recWa === 'acct_env_default' || recWa === targetWaId;
  }
  return recWa === targetWaId;
}

function deduplicateWorkspaceByPhone(): void {
  // 1. Deduplicate contacts per normalized phone digits so every user has one unified profile
  const contactsByScopeDigits = new Map<string, Contact[]>();
  for (const c of Object.values(sharedWorkspace.contacts)) {
    if (!c?.id) continue;
    const digits = normalizePhoneDigits(c.phone);
    if (!digits) continue;
    const key = `all::${digits}`;
    const list = contactsByScopeDigits.get(key) || [];
    list.push(c);
    contactsByScopeDigits.set(key, list);
  }

  const contactAliasToCanonical = new Map<string, string>();
  const scopeDigitsToCanonicalContactId = new Map<string, string>();

  for (const [scopeKey, list] of contactsByScopeDigits.entries()) {
    const digits = scopeKey.split('::')[1] || '';
    const canonicalId = `ct_${digits}`;
    list.sort((a, b) => {
      if (a.id === canonicalId) return -1;
      if (b.id === canonicalId) return 1;
      const aTs = Math.max(extractTimestampMs(a.updatedAt), extractTimestampMs(a.createdAt));
      const bTs = Math.max(extractTimestampMs(b.updatedAt), extractTimestampMs(b.createdAt));
      return bTs - aTs;
    });

    const primary = { ...list[0] };
    for (let i = 1; i < list.length; i += 1) {
      const dup = list[i];
      if ((!primary.name || primary.name === primary.phone) && dup.name && dup.name !== dup.phone) {
        primary.name = dup.name;
      }
      if (!primary.company && dup.company) primary.company = dup.company;
      if (!primary.avatarUrl && dup.avatarUrl) primary.avatarUrl = dup.avatarUrl;
      if (primary.callPermissionStatus === 'none' && dup.callPermissionStatus !== 'none') {
        primary.callPermissionStatus = dup.callPermissionStatus;
      }
      if (!primary.phoneNumberId && dup.phoneNumberId) primary.phoneNumberId = dup.phoneNumberId;
      const mergedTags = Array.from(new Set([...(primary.tags || []), ...(dup.tags || [])])).slice(0, 15);
      primary.tags = mergedTags;
      contactAliasToCanonical.set(dup.id, primary.id);
      delete sharedWorkspace.contacts[dup.id];
    }
    sharedWorkspace.contacts[primary.id] = primary;
    scopeDigitsToCanonicalContactId.set(scopeKey, primary.id);
  }

  // 2. Deduplicate conversations per normalized phone digits so all messages for a user stay in one thread
  const convsByScopeDigits = new Map<string, Conversation[]>();
  for (const conv of Object.values(sharedWorkspace.conversations)) {
    if (!conv?.id) continue;
    const digits = normalizePhoneDigits(conv.contactPhone);
    if (!digits) continue;
    const key = `all::${digits}`;
    const list = convsByScopeDigits.get(key) || [];
    list.push(conv);
    convsByScopeDigits.set(key, list);
  }

  const convAliasToCanonical = new Map<string, string>();

  for (const [scopeKey, list] of convsByScopeDigits.entries()) {
    const digits = scopeKey.split('::')[1] || '';
    const canonicalConvId = `conv_${digits}`;
    list.sort((a, b) => {
      if (a.id === canonicalConvId) return -1;
      if (b.id === canonicalConvId) return 1;
      return (b.lastMessageAt || 0) - (a.lastMessageAt || 0);
    });

    const primary = { ...list[0] };
    const canonicalContactId =
      scopeDigitsToCanonicalContactId.get(scopeKey) ||
      contactAliasToCanonical.get(primary.contactId) ||
      primary.contactId;
    primary.contactId = canonicalContactId;

    for (let i = 1; i < list.length; i += 1) {
      const dup = list[i];
      const dupIsNewer = (dup.lastMessageAt || 0) > (primary.lastMessageAt || 0);
      if (dupIsNewer) {
        primary.lastMessagePreview = dup.lastMessagePreview || primary.lastMessagePreview;
        primary.lastMessageAt = dup.lastMessageAt;
        primary.status = dup.status || primary.status;
      }
      primary.lastInboundAt = Math.max(primary.lastInboundAt || 0, dup.lastInboundAt || 0);
      primary.unreadCount = Math.max(primary.unreadCount || 0, dup.unreadCount || 0);
      if (!primary.assignedAgentId && dup.assignedAgentId) {
        primary.assignedAgentId = dup.assignedAgentId;
        primary.assignedAgentName = dup.assignedAgentName;
        primary.assignedTeam = dup.assignedTeam || primary.assignedTeam;
      }
      if ((!primary.contactName || primary.contactName === primary.contactPhone) && dup.contactName) {
        primary.contactName = dup.contactName;
      }
      if (!primary.phoneNumberId && dup.phoneNumberId) primary.phoneNumberId = dup.phoneNumberId;
      convAliasToCanonical.set(dup.id, primary.id);
      delete sharedWorkspace.conversations[dup.id];
    }
    sharedWorkspace.conversations[primary.id] = primary;
  }

  // 3. Remap messages pointing to deduplicated conversation IDs
  if (convAliasToCanonical.size > 0) {
    for (const [mid, m] of Object.entries(sharedWorkspace.messages)) {
      const mapped = convAliasToCanonical.get(m.conversationId);
      if (mapped && mapped !== m.conversationId) {
        sharedWorkspace.messages[mid] = { ...m, conversationId: mapped };
      }
    }
  }
}

function applyWorkspaceTombstones(): void {
  const activePhones = new Set<string>();
  const removedConvIds = new Set<string>();

  for (const [convId, conv] of Object.entries(sharedWorkspace.conversations)) {
    const deletedAt = getConversationDeletedAt(convId, conv?.contactPhone);
    const lastActivity = Math.max(conv?.lastMessageAt || 0, conv?.lastInboundAt || 0);
    if (deletedAt > 0 && lastActivity <= deletedAt + 2000) {
      delete sharedWorkspace.conversations[convId];
      removedConvIds.add(convId);
    } else {
      if (deletedAt > 0 && lastActivity > deletedAt + 2000) {
        clearTombstonesForPhone({
          phone: conv?.contactPhone,
          conversationId: convId,
          clearContact: true,
          clearConversation: true,
        });
      }
      const digits = normalizePhoneDigits(conv?.contactPhone || '');
      if (digits) activePhones.add(digits);
    }
  }

  for (const [cid, c] of Object.entries(sharedWorkspace.contacts)) {
    const digits = normalizePhoneDigits(c?.phone || '');
    if (digits && activePhones.has(digits)) continue;
    const deletedAt = getContactDeletedAt(cid, c?.phone);
    const updatedAt = Math.max(extractTimestampMs(c?.updatedAt), extractTimestampMs(c?.createdAt));
    if (deletedAt > 0 && updatedAt <= deletedAt + 2000) {
      delete sharedWorkspace.contacts[cid];
    }
  }

  for (const [mid, m] of Object.entries(sharedWorkspace.messages)) {
    const convDeletedAt = sharedWorkspace.deletedConversationIds[m.conversationId] || 0;
    const convDigitsMatch = m.conversationId.match(/^conv_(\d{6,16})/);
    const phoneDeletedAt = convDigitsMatch
      ? sharedWorkspace.deletedConversationPhones[convDigitsMatch[1]] || 0
      : 0;
    const effectiveDeletedAt = Math.max(convDeletedAt, phoneDeletedAt);
    const msgTs = Number(m.timestamp || 0);
    if (
      removedConvIds.has(m.conversationId) ||
      (effectiveDeletedAt > 0 && msgTs <= effectiveDeletedAt + 2000)
    ) {
      delete sharedWorkspace.messages[mid];
    }
  }

  deduplicateWorkspaceByPhone();
}

export function clearTombstonesForPhone(params: {
  phone?: string;
  contactId?: string;
  conversationId?: string;
  clearContact?: boolean;
  clearConversation?: boolean;
}): void {
  const digits = params.phone ? normalizePhoneDigits(params.phone) : '';
  const shouldClearContact = params.clearContact !== false;
  const shouldClearConversation = params.clearConversation !== false;

  if (shouldClearContact) {
    if (params.contactId) delete sharedWorkspace.deletedContactIds[params.contactId];
    if (digits) {
      delete sharedWorkspace.deletedContactPhones[digits];
      for (const id of Object.keys(sharedWorkspace.deletedContactIds)) {
        if (id.includes(digits)) {
          delete sharedWorkspace.deletedContactIds[id];
        }
      }
    }
  }

  if (shouldClearConversation) {
    if (params.conversationId) delete sharedWorkspace.deletedConversationIds[params.conversationId];
    if (digits) {
      delete sharedWorkspace.deletedConversationPhones[digits];
      for (const id of Object.keys(sharedWorkspace.deletedConversationIds)) {
        if (id.includes(digits)) {
          delete sharedWorkspace.deletedConversationIds[id];
        }
      }
    }
  }
}

function mergeRemoteWorkspace(remote: Partial<SharedWorkspaceData>): void {
  const remoteIsNewer = (remote.updatedAt || 0) > (sharedWorkspace.updatedAt || 0);
  const mergedDeletedContactIds = mergeTombstoneMaps(
    sharedWorkspace.deletedContactIds,
    remote.deletedContactIds
  );
  const mergedDeletedContactPhones = mergeTombstoneMaps(
    sharedWorkspace.deletedContactPhones,
    remote.deletedContactPhones
  );
  const mergedDeletedConversationIds = mergeTombstoneMaps(
    sharedWorkspace.deletedConversationIds,
    remote.deletedConversationIds
  );
  const mergedDeletedConversationPhones = mergeTombstoneMaps(
    sharedWorkspace.deletedConversationPhones,
    remote.deletedConversationPhones
  );

  const mergedContacts: Record<string, Contact> = {
    ...sharedWorkspace.contacts,
    ...(remote.contacts || {}),
  };
  const mergedConversations: Record<string, Conversation> = { ...sharedWorkspace.conversations };
  for (const [cid, rConv] of Object.entries(remote.conversations || {})) {
    const localConv = mergedConversations[cid];
    if (!localConv || (rConv.lastMessageAt || 0) >= (localConv.lastMessageAt || 0)) {
      mergedConversations[cid] = rConv;
    }
  }
  const mergedMessages: Record<string, Message> = {
    ...sharedWorkspace.messages,
    ...(remote.messages || {}),
  };

  sharedWorkspace = {
    ...sharedWorkspace,
    adminProfile: remote.adminProfile || sharedWorkspace.adminProfile,
    contacts: mergedContacts,
    conversations: mergedConversations,
    messages: mergedMessages,
    callLogs: { ...sharedWorkspace.callLogs, ...(remote.callLogs || {}) },
    templates: { ...sharedWorkspace.templates, ...(remote.templates || {}) },
    flows: { ...sharedWorkspace.flows, ...(remote.flows || {}) },
    activityLogs:
      Array.isArray(remote.activityLogs) && remote.activityLogs.length > sharedWorkspace.activityLogs.length
        ? remote.activityLogs
        : sharedWorkspace.activityLogs,
    greetedPhones: { ...sharedWorkspace.greetedPhones, ...(remote.greetedPhones || {}) },
    deletedContactIds: mergedDeletedContactIds,
    deletedContactPhones: mergedDeletedContactPhones,
    deletedConversationIds: mergedDeletedConversationIds,
    deletedConversationPhones: mergedDeletedConversationPhones,
    updatedAt: Math.max(remote.updatedAt || 0, sharedWorkspace.updatedAt || 0),
  };

  applyWorkspaceTombstones();
}

export async function ensureWorkspaceHydrated(forceCheckRemote = false): Promise<void> {
  if (!workspaceHydrated) {
    workspaceHydrated = true;
    try {
      if (fs.existsSync(WORKSPACE_LOCAL_CACHE)) {
        const raw = fs.readFileSync(WORKSPACE_LOCAL_CACHE, 'utf-8');
        const parsed = JSON.parse(raw) as Partial<SharedWorkspaceData>;
        if (parsed && typeof parsed === 'object') {
          sharedWorkspace = {
            ...sharedWorkspace,
            ...parsed,
            contacts: { ...(parsed.contacts || {}), ...sharedWorkspace.contacts },
            conversations: { ...(parsed.conversations || {}), ...sharedWorkspace.conversations },
            messages: { ...(parsed.messages || {}), ...sharedWorkspace.messages },
            callLogs: { ...(parsed.callLogs || {}), ...sharedWorkspace.callLogs },
            templates: { ...(parsed.templates || {}), ...sharedWorkspace.templates },
            flows: { ...(parsed.flows || {}), ...sharedWorkspace.flows },
            activityLogs: Array.isArray(parsed.activityLogs)
              ? parsed.activityLogs
              : sharedWorkspace.activityLogs,
            greetedPhones: { ...(parsed.greetedPhones || {}), ...sharedWorkspace.greetedPhones },
            deletedContactIds: mergeTombstoneMaps(
              parsed.deletedContactIds,
              sharedWorkspace.deletedContactIds
            ),
            deletedContactPhones: mergeTombstoneMaps(
              parsed.deletedContactPhones,
              sharedWorkspace.deletedContactPhones
            ),
            deletedConversationIds: mergeTombstoneMaps(
              parsed.deletedConversationIds,
              sharedWorkspace.deletedConversationIds
            ),
            deletedConversationPhones: mergeTombstoneMaps(
              parsed.deletedConversationPhones,
              sharedWorkspace.deletedConversationPhones
            ),
          };
          applyWorkspaceTombstones();
        }
      }
    } catch {
      // Ignore local cache read error
    }

    const remote = await rtdbGet<Partial<SharedWorkspaceData>>('voxcloud/sharedWorkspace');
    if (remote && typeof remote === 'object') {
      mergeRemoteWorkspace(remote);
      persistWorkspaceLocal();
    }
    lastPulseCheckAt = Date.now();
    return;
  }

  if (forceCheckRemote && Date.now() - lastPulseCheckAt > 250) {
    lastPulseCheckAt = Date.now();
    const pulse = await rtdbGet<{ updatedAt?: number }>('voxcloud/sharedWorkspacePulse');
    if (pulse?.updatedAt && pulse.updatedAt > (sharedWorkspace.updatedAt || 0)) {
      const remote = await rtdbGet<Partial<SharedWorkspaceData>>('voxcloud/sharedWorkspace');
      if (remote && typeof remote === 'object') {
        mergeRemoteWorkspace(remote);
        persistWorkspaceLocal();
      }
    }
  }
}

export async function getWorkspacePulseTimestamp(): Promise<number> {
  await ensureWorkspaceHydrated(true);
  return sharedWorkspace.updatedAt || 0;
}

function persistWorkspaceLocal(): void {
  try {
    fs.writeFileSync(WORKSPACE_LOCAL_CACHE, JSON.stringify(sharedWorkspace), 'utf-8');
  } catch {
    // Ignore local cache write error
  }
}

export async function persistWorkspaceNow(): Promise<void> {
  sharedWorkspace.updatedAt = Date.now();
  persistWorkspaceLocal();
  if (workspacePersistTimer) {
    clearTimeout(workspacePersistTimer);
    workspacePersistTimer = null;
  }
  await Promise.all([
    rtdbPut('voxcloud/sharedWorkspace', sharedWorkspace),
    rtdbPut('voxcloud/sharedWorkspacePulse', { updatedAt: sharedWorkspace.updatedAt }),
  ]);
}

export function scheduleWorkspaceSave(immediate = false): void {
  sharedWorkspace.updatedAt = Date.now();
  persistWorkspaceLocal();
  if (immediate) {
    if (workspacePersistTimer) {
      clearTimeout(workspacePersistTimer);
      workspacePersistTimer = null;
    }
    void rtdbPut('voxcloud/sharedWorkspace', sharedWorkspace);
    void rtdbPut('voxcloud/sharedWorkspacePulse', { updatedAt: sharedWorkspace.updatedAt });
    return;
  }
  if (workspacePersistTimer) return;
  workspacePersistTimer = setTimeout(() => {
    workspacePersistTimer = null;
    void rtdbPut('voxcloud/sharedWorkspace', sharedWorkspace);
    void rtdbPut('voxcloud/sharedWorkspacePulse', { updatedAt: sharedWorkspace.updatedAt });
  }, 350);
}

// ---------------------------------------------------------------------------
// Employee Management & Authentication
// ---------------------------------------------------------------------------
export function computeEmployeeStats(): Record<
  string,
  {
    activeChatCount: number;
    resolvedCount: number;
    callsHandled: number;
    messagesSent: number;
    transfersMade: number;
  }
> {
  const stats: Record<
    string,
    {
      activeChatCount: number;
      resolvedCount: number;
      callsHandled: number;
      messagesSent: number;
      transfersMade: number;
    }
  > = {};

  const ensure = (uid: string) => {
    if (!stats[uid]) {
      stats[uid] = {
        activeChatCount: 0,
        resolvedCount: 0,
        callsHandled: 0,
        messagesSent: 0,
        transfersMade: 0,
      };
    }
    return stats[uid];
  };

  for (const conv of Object.values(sharedWorkspace.conversations)) {
    if (!conv.assignedAgentId) continue;
    const s = ensure(conv.assignedAgentId);
    if (conv.status === 'resolved') {
      s.resolvedCount += 1;
    } else {
      s.activeChatCount += 1;
    }
  }

  for (const msg of Object.values(sharedWorkspace.messages)) {
    if (msg.direction === 'outbound' && msg.senderId && msg.senderId !== 'ivr_bot') {
      ensure(msg.senderId).messagesSent += 1;
    }
  }

  for (const call of Object.values(sharedWorkspace.callLogs)) {
    if (call.agentId && (call.status === 'ended' || call.status === 'answered')) {
      ensure(call.agentId).callsHandled += 1;
    }
  }

  for (const log of sharedWorkspace.activityLogs) {
    if (log.type === 'chat_transferred' && log.actorId) {
      ensure(log.actorId).transfersMade += 1;
    }
  }

  return stats;
}

export function toPublicEmployee(
  emp: StoredEmployee,
  statsMap?: ReturnType<typeof computeEmployeeStats>
): EmployeeRecord {
  const s = statsMap?.[emp.uid];
  return {
    uid: emp.uid,
    displayName: emp.displayName,
    phone: emp.phone,
    role: emp.role,
    team: emp.team,
    status: emp.status,
    active: emp.active,
    hasPassword: Boolean(emp.passwordHash && emp.passwordSalt),
    lastLoginAt: emp.lastLoginAt,
    createdAt: emp.createdAt,
    updatedAt: emp.updatedAt,
    activeChatCount: s?.activeChatCount ?? 0,
    resolvedCount: s?.resolvedCount ?? 0,
    callsHandled: s?.callsHandled ?? 0,
    messagesSent: s?.messagesSent ?? 0,
    transfersMade: s?.transfersMade ?? 0,
  };
}

export async function listEmployees(includePhone: boolean): Promise<EmployeeRecord[]> {
  await ensureEmployeesHydrated(true);
  await ensureWorkspaceHydrated(true);
  const stats = computeEmployeeStats();
  return Object.values(employeesMap)
    .sort((a, b) => b.createdAt - a.createdAt)
    .map((emp) => {
      const pub = toPublicEmployee(emp, stats);
      if (!includePhone) {
        return { ...pub, phone: '' };
      }
      return pub;
    });
}

export async function getEmployeeByUid(uid: string): Promise<StoredEmployee | null> {
  await ensureEmployeesHydrated();
  return employeesMap[uid] || null;
}

export async function findEmployeeByPhone(rawPhone: string): Promise<StoredEmployee | null> {
  await ensureEmployeesHydrated();
  const digits = normalizePhoneDigits(rawPhone);
  if (digits.length < 8) return null;
  const last10 = digits.slice(-10);

  for (const emp of Object.values(employeesMap)) {
    if (emp.normalizedPhone === digits) return emp;
    if (last10.length === 10 && emp.normalizedPhone.slice(-10) === last10) return emp;
  }
  return null;
}

export async function createEmployee(params: {
  displayName: string;
  phone: string;
  role?: UserRole;
  team?: AgentTeam;
  actor: { uid: string; name: string; role: UserRole };
}): Promise<EmployeeRecord> {
  await ensureEmployeesHydrated();
  await ensureWorkspaceHydrated();

  const cleanName = String(params.displayName || '').trim().slice(0, 100);
  const normalized = normalizePhoneDigits(params.phone);
  if (!cleanName) {
    throw new Error('Employee name is required.');
  }
  if (normalized.length < 8 || normalized.length > 16) {
    throw new Error('Enter a valid employee phone number (e.g., +919876543210).');
  }

  const existing = await findEmployeeByPhone(normalized);
  if (existing) {
    throw new Error(`An employee with phone +${normalized} (${existing.displayName}) already exists.`);
  }

  const role: UserRole =
    params.role === 'team_lead' || params.role === 'super_admin' ? params.role : 'agent';
  const team: AgentTeam =
    params.team === 'Sales' || params.team === 'Support' ? params.team : 'General';

  const uid = `emp_${normalized.slice(-6)}_${crypto.randomBytes(3).toString('hex')}`;
  const now = Date.now();
  const emp: StoredEmployee = {
    uid,
    displayName: cleanName,
    phone: `+${normalized}`,
    normalizedPhone: normalized,
    role,
    team,
    status: 'offline',
    active: true,
    passwordSalt: '',
    passwordHash: '',
    createdAt: now,
    updatedAt: now,
  };

  employeesMap[uid] = emp;
  await saveEmployees();

  await logActivity({
    type: 'employee_created',
    actorId: params.actor.uid,
    actorName: params.actor.name,
    actorRole: params.actor.role,
    targetId: uid,
    targetName: cleanName,
    details: `Added employee ${cleanName} (${emp.phone}, ${team} · ${role.replace('_', ' ')}). Waiting for first-time password setup.`,
  });

  return toPublicEmployee(emp, computeEmployeeStats());
}

export async function updateEmployee(params: {
  uid: string;
  displayName?: string;
  phone?: string;
  role?: UserRole;
  team?: AgentTeam;
  status?: AgentStatus;
  active?: boolean;
  resetPassword?: boolean;
  actor: { uid: string; name: string; role: UserRole };
}): Promise<EmployeeRecord> {
  await ensureEmployeesHydrated();
  await ensureWorkspaceHydrated();

  const emp = employeesMap[params.uid];
  if (!emp) {
    throw new Error('Employee not found.');
  }

  const changes: string[] = [];

  if (typeof params.displayName === 'string' && params.displayName.trim()) {
    emp.displayName = params.displayName.trim().slice(0, 100);
    changes.push(`name="${emp.displayName}"`);
  }
  if (typeof params.phone === 'string' && params.phone.trim()) {
    const normalized = normalizePhoneDigits(params.phone);
    if (normalized.length < 8 || normalized.length > 16) {
      throw new Error('Invalid phone number.');
    }
    const conflict = await findEmployeeByPhone(normalized);
    if (conflict && conflict.uid !== emp.uid) {
      throw new Error(`Phone +${normalized} is already assigned to ${conflict.displayName}.`);
    }
    emp.phone = `+${normalized}`;
    emp.normalizedPhone = normalized;
    changes.push(`phone=${emp.phone}`);
  }
  if (params.role === 'agent' || params.role === 'team_lead' || params.role === 'super_admin') {
    emp.role = params.role;
    changes.push(`role=${params.role}`);
  }
  if (params.team === 'Sales' || params.team === 'Support' || params.team === 'General') {
    emp.team = params.team;
    changes.push(`team=${params.team}`);
  }
  if (params.status === 'online' || params.status === 'busy' || params.status === 'offline') {
    emp.status = params.status;
  }
  if (typeof params.active === 'boolean') {
    emp.active = params.active;
    changes.push(params.active ? 'activated' : 'disabled');
  }
  if (params.resetPassword === true) {
    emp.passwordSalt = '';
    emp.passwordHash = '';
    changes.push('password reset');
  }

  emp.updatedAt = Date.now();
  employeesMap[emp.uid] = emp;
  await saveEmployees();

  if (changes.length > 0) {
    await logActivity({
      type: 'employee_updated',
      actorId: params.actor.uid,
      actorName: params.actor.name,
      actorRole: params.actor.role,
      targetId: emp.uid,
      targetName: emp.displayName,
      details: `Updated employee ${emp.displayName}: ${changes.join(', ')}.`,
    });
  }

  return toPublicEmployee(emp, computeEmployeeStats());
}

export async function deleteEmployee(
  uid: string,
  actor: { uid: string; name: string; role: UserRole }
): Promise<void> {
  await ensureEmployeesHydrated();
  await ensureWorkspaceHydrated();

  const emp = employeesMap[uid];
  if (!emp) {
    throw new Error('Employee not found.');
  }

  delete employeesMap[uid];
  await saveEmployees();

  // Unassign any conversations currently pointing to this deleted employee so Admin can reassign
  let unassignedCount = 0;
  for (const conv of Object.values(sharedWorkspace.conversations)) {
    if (conv.assignedAgentId === uid) {
      conv.assignedAgentId = '';
      conv.assignedAgentName = '';
      unassignedCount += 1;
    }
  }
  if (unassignedCount > 0) {
    scheduleWorkspaceSave();
  }

  await logActivity({
    type: 'employee_updated',
    actorId: actor.uid,
    actorName: actor.name,
    actorRole: actor.role,
    targetId: uid,
    targetName: emp.displayName,
    details: `Removed employee ${emp.displayName} (${emp.phone})${
      unassignedCount > 0 ? ` and moved ${unassignedCount} chat(s) back to unassigned queue` : ''
    }.`,
  });
}

export async function setupEmployeePassword(params: {
  phone: string;
  password: string;
}): Promise<{ employee: EmployeeRecord; token: string }> {
  await ensureEmployeesHydrated();
  await ensureWorkspaceHydrated();

  const emp = await findEmployeeByPhone(params.phone);
  if (!emp || !emp.active) {
    throw new Error('Phone number is not registered as an active employee. Ask your Admin to add you first.');
  }
  if (emp.passwordHash && emp.passwordSalt) {
    throw new Error('Password is already set for this account. Please sign in with your password.');
  }
  const cleanPwd = String(params.password || '');
  if (cleanPwd.length < 6 || cleanPwd.length > 128) {
    throw new Error('Password must be between 6 and 128 characters.');
  }

  const { salt, hash } = hashPassword(cleanPwd);
  const now = Date.now();
  emp.passwordSalt = salt;
  emp.passwordHash = hash;
  emp.status = 'online';
  emp.lastLoginAt = now;
  emp.updatedAt = now;
  employeesMap[emp.uid] = emp;
  await saveEmployees();

  await logActivity({
    type: 'employee_password_set',
    actorId: emp.uid,
    actorName: emp.displayName,
    actorRole: emp.role,
    details: `${emp.displayName} (${emp.phone}) verified their phone number, created their password, and signed in.`,
  });

  const token = signEmployeeSessionToken(emp);
  return {
    employee: toPublicEmployee(emp, computeEmployeeStats()),
    token,
  };
}

export async function loginEmployeeWithPassword(params: {
  phone: string;
  password: string;
}): Promise<{ employee: EmployeeRecord; token: string }> {
  await ensureEmployeesHydrated();
  await ensureWorkspaceHydrated();

  const emp = await findEmployeeByPhone(params.phone);
  if (!emp || !emp.active) {
    throw new Error('Invalid phone number or account disabled.');
  }
  if (!emp.passwordHash || !emp.passwordSalt) {
    throw new Error('Password not created yet. Please create your password first.');
  }
  if (!verifyPassword(params.password, emp.passwordSalt, emp.passwordHash)) {
    throw new Error('Incorrect password. Please try again or ask your Admin to reset it.');
  }

  const now = Date.now();
  emp.status = 'online';
  emp.lastLoginAt = now;
  emp.updatedAt = now;
  employeesMap[emp.uid] = emp;
  await saveEmployees();

  await logActivity({
    type: 'employee_login',
    actorId: emp.uid,
    actorName: emp.displayName,
    actorRole: emp.role,
    details: `${emp.displayName} (${emp.phone}) signed in using Phone & Password.`,
  });

  const token = signEmployeeSessionToken(emp);
  return {
    employee: toPublicEmployee(emp, computeEmployeeStats()),
    token,
  };
}

// ---------------------------------------------------------------------------
// Activity Audit Log & Greeting Tracker
// ---------------------------------------------------------------------------
export async function logActivity(params: {
  type: ActivityLogType;
  actorId: string;
  actorName: string;
  actorRole: UserRole;
  targetId?: string;
  targetName?: string;
  conversationId?: string;
  contactName?: string;
  contactPhone?: string;
  details: string;
}): Promise<ActivityLog> {
  await ensureWorkspaceHydrated();
  const entry: ActivityLog = {
    id: `act_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
    ...params,
    timestamp: Date.now(),
  };
  sharedWorkspace.activityLogs.unshift(entry);
  if (sharedWorkspace.activityLogs.length > 500) {
    sharedWorkspace.activityLogs.length = 500;
  }
  scheduleWorkspaceSave();
  return entry;
}

export async function shouldSendGreetingToPhone(
  phone: string,
  cooldownHours: number
): Promise<boolean> {
  await ensureWorkspaceHydrated();
  const digits = normalizePhoneDigits(phone);
  if (!digits) return false;
  const lastGreetedAt = sharedWorkspace.greetedPhones[digits] || 0;
  if (!lastGreetedAt) return true;
  if (cooldownHours < 0) {
    // -1 = First time ever only
    return false;
  }
  if (cooldownHours === 0) {
    // Every new chat / if last inbound was > 10 minutes ago
    return Date.now() - lastGreetedAt >= 10 * 60 * 1000;
  }
  return Date.now() - lastGreetedAt >= cooldownHours * 60 * 60 * 1000;
}

export async function markPhoneGreeted(phone: string): Promise<void> {
  await ensureWorkspaceHydrated();
  const digits = normalizePhoneDigits(phone);
  if (!digits) return;
  sharedWorkspace.greetedPhones[digits] = Date.now();
  scheduleWorkspaceSave();
}

// ---------------------------------------------------------------------------
// Shared Workspace Store (Strict Server-Side RBAC for Admin vs Employee)
// ---------------------------------------------------------------------------
export async function registerAdminProfile(profile: {
  uid: string;
  displayName: string;
  email: string;
  avatarUrl?: string;
  team?: AgentTeam;
  status?: AgentStatus;
}): Promise<void> {
  await ensureWorkspaceHydrated();
  sharedWorkspace.adminProfile = {
    uid: profile.uid,
    displayName: profile.displayName || 'Workspace Admin',
    email: profile.email,
    avatarUrl: profile.avatarUrl,
    team: profile.team || 'Sales',
    status: profile.status || 'online',
  };
  scheduleWorkspaceSave();
}

export async function getAllAgentsForDropdown(): Promise<AgentProfile[]> {
  await ensureEmployeesHydrated();
  await ensureWorkspaceHydrated();
  const stats = computeEmployeeStats();
  const result: AgentProfile[] = [];

  if (sharedWorkspace.adminProfile) {
    const ap = sharedWorkspace.adminProfile;
    const s = stats[ap.uid];
    result.push({
      uid: ap.uid,
      displayName: ap.displayName,
      avatarUrl: ap.avatarUrl,
      role: 'super_admin',
      team: ap.team || 'Sales',
      status: ap.status || 'online',
      activeChatCount: s?.activeChatCount ?? 0,
      resolvedCount: s?.resolvedCount ?? 0,
      callsHandled: s?.callsHandled ?? 0,
      memberIds: [ap.uid],
    });
  }

  for (const emp of Object.values(employeesMap)) {
    if (!emp.active) continue;
    const s = stats[emp.uid];
    result.push({
      uid: emp.uid,
      displayName: emp.displayName,
      role: emp.role,
      team: emp.team,
      status: emp.status,
      activeChatCount: s?.activeChatCount ?? 0,
      resolvedCount: s?.resolvedCount ?? 0,
      callsHandled: s?.callsHandled ?? 0,
      memberIds: [emp.uid],
    });
  }

  return result;
}

export async function mergeAdminWorkspaceSnapshot(snapshot: {
  adminProfile?: {
    uid: string;
    displayName: string;
    email: string;
    avatarUrl?: string;
    team?: AgentTeam;
    status?: AgentStatus;
  };
  contacts?: Contact[];
  conversations?: Conversation[];
  messages?: Message[];
  callLogs?: CallLog[];
  templates?: MessageTemplate[];
  flows?: IvrFlow[];
}): Promise<void> {
  await ensureWorkspaceHydrated();

  if (snapshot.adminProfile) {
    sharedWorkspace.adminProfile = {
      uid: snapshot.adminProfile.uid,
      displayName: snapshot.adminProfile.displayName || 'Workspace Admin',
      email: snapshot.adminProfile.email,
      avatarUrl: snapshot.adminProfile.avatarUrl,
      team: snapshot.adminProfile.team || 'Sales',
      status: snapshot.adminProfile.status || 'online',
    };
  }

  const contactIdAliasMap = new Map<string, string>();
  if (Array.isArray(snapshot.contacts)) {
    for (const c of snapshot.contacts) {
      if (!c?.id) continue;
      // Never auto-clear tombstones during passive workspace snapshot sync;
      // tombstones are only cleared by explicit create/reopen/new-message actions.
      if (getContactDeletedAt(c.id, c.phone) > 0) {
        continue;
      }
      const digits = normalizePhoneDigits(c.phone);
      const existingByPhone = digits
        ? Object.values(sharedWorkspace.contacts).find(
            (ex) => ex.id === c.id || normalizePhoneDigits(ex.phone) === digits
          )
        : sharedWorkspace.contacts[c.id];
      const targetId = existingByPhone ? existingByPhone.id : c.id;
      if (targetId !== c.id) {
        contactIdAliasMap.set(c.id, targetId);
      }
      sharedWorkspace.contacts[targetId] = {
        ...(existingByPhone || {}),
        ...c,
        id: targetId,
      };
    }
  }

  const skippedConvIds = new Set<string>();
  const convIdAliasMap = new Map<string, string>();
  if (Array.isArray(snapshot.conversations)) {
    for (const conv of snapshot.conversations) {
      if (!conv?.id) continue;
      if (getConversationDeletedAt(conv.id, conv.contactPhone) > 0) {
        skippedConvIds.add(conv.id);
        continue;
      }
      const digits = normalizePhoneDigits(conv.contactPhone);
      const existing =
        sharedWorkspace.conversations[conv.id] ||
        (digits
          ? Object.values(sharedWorkspace.conversations).find(
              (ex) => normalizePhoneDigits(ex.contactPhone) === digits
            )
          : undefined);
      const targetConvId = existing ? existing.id : conv.id;
      if (targetConvId !== conv.id) {
        convIdAliasMap.set(conv.id, targetConvId);
      }
      const resolvedContactId = contactIdAliasMap.get(conv.contactId) || existing?.contactId || conv.contactId;
      if (!existing || (conv.lastMessageAt || 0) >= (existing.lastMessageAt || 0)) {
        sharedWorkspace.conversations[targetConvId] = {
          ...(existing || {}),
          ...conv,
          id: targetConvId,
          contactId: resolvedContactId,
          // Preserve employee assignment if already assigned in shared store and incoming is blank
          assignedAgentId: conv.assignedAgentId || existing?.assignedAgentId || '',
          assignedAgentName: conv.assignedAgentName || existing?.assignedAgentName || '',
        };
      }
    }
  }

  if (Array.isArray(snapshot.messages)) {
    for (const m of snapshot.messages) {
      if (!m?.id) continue;
      const mappedConvId = convIdAliasMap.get(m.conversationId) || m.conversationId;
      const convDigitsMatch = mappedConvId.match(/^conv_(\d{6,16})/);
      const phoneDeletedAt = convDigitsMatch
        ? sharedWorkspace.deletedConversationPhones[convDigitsMatch[1]] || 0
        : 0;
      if (
        skippedConvIds.has(m.conversationId) ||
        (sharedWorkspace.deletedConversationIds[m.conversationId] || 0) > 0 ||
        (sharedWorkspace.deletedConversationIds[mappedConvId] || 0) > 0 ||
        phoneDeletedAt > 0
      ) {
        continue;
      }
      sharedWorkspace.messages[m.id] = {
        ...(sharedWorkspace.messages[m.id] || {}),
        ...m,
        conversationId: mappedConvId,
      };
    }
  }

  if (Array.isArray(snapshot.callLogs)) {
    for (const call of snapshot.callLogs) {
      if (call?.id) {
        sharedWorkspace.callLogs[call.id] = { ...(sharedWorkspace.callLogs[call.id] || {}), ...call };
      }
    }
  }

  if (Array.isArray(snapshot.templates)) {
    for (const t of snapshot.templates) {
      if (t?.id) {
        sharedWorkspace.templates[t.id] = t;
      }
    }
  }

  if (Array.isArray(snapshot.flows)) {
    for (const f of snapshot.flows) {
      if (f?.id) {
        sharedWorkspace.flows[f.id] = f;
      }
    }
  }

  applyWorkspaceTombstones();
  scheduleWorkspaceSave();
}

export async function recordInboundWebhookMessageInWorkspace(params: {
  waMessageId: string;
  fromPhone: string;
  contactName: string;
  type: Message['type'];
  body: string;
  mediaUrl?: string;
  mediaName?: string;
  timestamp: number;
  selectedOptionId?: string;
  selectedOptionTitle?: string;
  replyToMessageId?: string;
  replyToBody?: string;
  replyToSender?: string;
  whatsappAccountId?: string;
  phoneNumberId?: string;
}): Promise<{ conversation: Conversation; message: Message }> {
  await ensureWorkspaceHydrated();
  await ensureEmployeesHydrated();
  const digits = normalizePhoneDigits(params.fromPhone);
  const formattedPhone = `+${digits}`;
  const now = params.timestamp || Date.now();
  const ownerId = sharedWorkspace.adminProfile?.uid || 'workspace_admin';

  const activeWaId = (params.whatsappAccountId || getActiveWhatsAppAccountId() || 'default').trim();
  const targetPhoneNumberId = (params.phoneNumberId || getActivePhoneNumberId() || '').trim();
  const scopeSuffix = (targetPhoneNumberId || activeWaId)
    .replace(/[^a-zA-Z0-9]/g, '')
    .slice(-8) || 'def';

  // A brand-new inbound message legitimately starts/resumes a conversation for this phone
  clearTombstonesForPhone({ phone: formattedPhone, clearContact: true, clearConversation: true });

  // Find or create contact by normalized phone digits so every user has a single unified chat
  let contact = Object.values(sharedWorkspace.contacts).find(
    (c) => normalizePhoneDigits(c.phone) === digits
  );
  if (!contact) {
    const contactId = `ct_${digits}`;
    contact = {
      id: contactId,
      ownerId,
      memberIds: [ownerId],
      phone: formattedPhone,
      name: (params.contactName || formattedPhone).slice(0, 120),
      tags: ['Inbound WhatsApp'],
      leadStage: 'New',
      callPermissionStatus: 'none',
      whatsappAccountId: activeWaId,
      ...(targetPhoneNumberId ? { phoneNumberId: targetPhoneNumberId } : {}),
    };
    sharedWorkspace.contacts[contactId] = contact;
  }

  // Find or create conversation by normalized phone digits
  let conv = Object.values(sharedWorkspace.conversations).find(
    (c) => c.contactId === contact!.id || normalizePhoneDigits(c.contactPhone) === digits
  );

  let detectedTeam: AgentTeam = conv?.assignedTeam || 'General';
  const lowBody = (params.body || '').toLowerCase();
  const optId = (params.selectedOptionId || '').toLowerCase();
  if (optId.includes('sales') || lowBody.includes('sales') || lowBody.includes('1') || lowBody.includes('pricing') || lowBody.includes('catalog')) {
    detectedTeam = 'Sales';
  } else if (optId.includes('support') || lowBody.includes('support') || lowBody.includes('2') || lowBody.includes('help') || lowBody.includes('issue')) {
    detectedTeam = 'Support';
  }

  let assignedAgentId = conv?.assignedAgentId || '';
  let assignedAgentName = conv?.assignedAgentName || '';
  if (!assignedAgentId || (conv && detectedTeam !== conv.assignedTeam && (optId.includes('sales') || optId.includes('support')))) {
    const agents = await getAllAgentsForDropdown();
    const onlineInTeam = agents.filter(a => a.status === 'online' && a.team === detectedTeam);
    const onlineAny = agents.filter(a => a.status === 'online');
    const pool = onlineInTeam.length > 0 ? onlineInTeam : onlineAny.length > 0 ? onlineAny : agents;
    if (pool.length > 0) {
      const chosen = pool[inboundRoundRobinCursor % pool.length];
      inboundRoundRobinCursor += 1;
      assignedAgentId = chosen.uid;
      assignedAgentName = chosen.displayName;
    }
  }

  if (!conv) {
    const convId = targetPhoneNumberId || activeWaId !== 'default'
      ? `conv_${digits}_${scopeSuffix}`
      : `conv_${digits}`;
    conv = {
      id: convId,
      ownerId,
      memberIds: [ownerId],
      contactId: contact.id,
      contactPhone: formattedPhone,
      contactName: contact.name,
      assignedAgentId,
      assignedAgentName,
      assignedTeam: detectedTeam,
      status: 'open',
      unreadCount: 1,
      lastMessagePreview: params.body.slice(0, 480),
      lastMessageAt: now,
      lastInboundAt: now,
      whatsappAccountId: activeWaId,
      ...(targetPhoneNumberId ? { phoneNumberId: targetPhoneNumberId } : {}),
    };
  } else {
    conv = {
      ...conv,
      assignedTeam: detectedTeam,
      assignedAgentId: assignedAgentId || conv.assignedAgentId,
      assignedAgentName: assignedAgentName || conv.assignedAgentName,
      status: 'open',
      unreadCount: (conv.unreadCount || 0) + 1,
      lastMessagePreview: params.body.slice(0, 480),
      lastMessageAt: now,
      lastInboundAt: now,
      whatsappAccountId: activeWaId,
      ...(targetPhoneNumberId ? { phoneNumberId: targetPhoneNumberId } : {}),
    };
  }
  sharedWorkspace.conversations[conv.id] = conv;

  const msgId = `msg_${(params.waMessageId || `in_${now}`).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 80)}`;
  const interactiveContext =
    params.selectedOptionId || params.selectedOptionTitle || params.replyToBody || params.replyToMessageId
      ? {
          kind: 'button' as const,
          ...(params.selectedOptionId ? { selectedOptionId: params.selectedOptionId } : {}),
          ...(params.selectedOptionTitle ? { selectedOptionTitle: params.selectedOptionTitle } : {}),
          ...(params.replyToMessageId ? { replyToMessageId: params.replyToMessageId } : {}),
          ...(params.replyToBody ? { replyToBody: params.replyToBody.slice(0, 300) } : {}),
          ...(params.replyToSender ? { replyToSender: params.replyToSender.slice(0, 100) } : {}),
        }
      : undefined;
  const msg: Message = {
    id: msgId,
    ownerId,
    memberIds: [ownerId],
    conversationId: conv.id,
    direction: 'inbound',
    type: params.type || 'text',
    body: params.body.slice(0, 4000),
    mediaUrl: params.mediaUrl,
    mediaName: params.mediaName,
    ...(interactiveContext ? { interactiveData: interactiveContext } : {}),
    waMessageId: params.waMessageId,
    status: 'received',
    senderId: contact.id,
    senderName: contact.name,
    timestamp: now,
    whatsappAccountId: activeWaId,
    ...(targetPhoneNumberId ? { phoneNumberId: targetPhoneNumberId } : {}),
  };
  conv.whatsappAccountId = activeWaId;
  contact.whatsappAccountId = activeWaId;
  if (targetPhoneNumberId) {
    conv.phoneNumberId = targetPhoneNumberId;
    contact.phoneNumberId = targetPhoneNumberId;
  }
  sharedWorkspace.messages[msg.id] = msg;
  scheduleWorkspaceSave(true);

  return { conversation: conv, message: msg };
}

export async function recordOutboundMessageInWorkspace(params: {
  toPhone: string;
  contactName?: string;
  type: Message['type'];
  body: string;
  mediaUrl?: string;
  mediaName?: string;
  interactiveData?: Message['interactiveData'];
  waMessageId?: string;
  status: Message['status'];
  errorMessage?: string;
  senderId: string;
  senderName: string;
  direction?: Message['direction'];
  routeToTeam?: AgentTeam;
  conversationId?: string;
  whatsappAccountId?: string;
  phoneNumberId?: string;
}): Promise<{ conversation: Conversation; message: Message }> {
  await ensureWorkspaceHydrated();
  const digits = normalizePhoneDigits(params.toPhone);
  const formattedPhone = `+${digits}`;
  const now = Date.now();
  const ownerId = sharedWorkspace.adminProfile?.uid || params.senderId || 'workspace_admin';

  const activeWaId = (params.whatsappAccountId || getActiveWhatsAppAccountId() || 'default').trim();
  const targetPhoneNumberId = (params.phoneNumberId || getActivePhoneNumberId() || '').trim();
  const scopeSuffix = (targetPhoneNumberId || activeWaId)
    .replace(/[^a-zA-Z0-9]/g, '')
    .slice(-8) || 'def';

  // A new outbound message legitimately creates/resumes the contact & conversation
  clearTombstonesForPhone({
    phone: formattedPhone,
    conversationId: params.conversationId,
    clearContact: true,
    clearConversation: true,
  });

  let contact = Object.values(sharedWorkspace.contacts).find(
    (c) => normalizePhoneDigits(c.phone) === digits
  );
  if (!contact) {
    const contactId = `ct_${digits}`;
    contact = {
      id: contactId,
      ownerId,
      memberIds: [ownerId],
      phone: formattedPhone,
      name: (params.contactName || formattedPhone).slice(0, 120),
      tags: ['Outbound Initiated'],
      leadStage: 'New',
      callPermissionStatus: 'none',
      whatsappAccountId: activeWaId,
      ...(targetPhoneNumberId ? { phoneNumberId: targetPhoneNumberId } : {}),
    };
    sharedWorkspace.contacts[contactId] = contact;
  }

  const requestedConv =
    params.conversationId && sharedWorkspace.conversations[params.conversationId]
      ? sharedWorkspace.conversations[params.conversationId]
      : undefined;
  let conv =
    requestedConv ||
    Object.values(sharedWorkspace.conversations).find(
      (c) => c.contactId === contact!.id || normalizePhoneDigits(c.contactPhone) === digits
    );

  if (!conv) {
    const convId =
      params.conversationId ||
      (targetPhoneNumberId || activeWaId !== 'default'
        ? `conv_${digits}_${scopeSuffix}`
        : `conv_${digits}`);
    conv = {
      id: convId,
      ownerId,
      memberIds: [ownerId],
      contactId: contact.id,
      contactPhone: formattedPhone,
      contactName: contact.name,
      assignedAgentId: params.senderId !== 'ivr_bot' ? params.senderId : '',
      assignedAgentName: params.senderId !== 'ivr_bot' ? params.senderName : '',
      assignedTeam: params.routeToTeam || 'General',
      status: 'open',
      unreadCount: 0,
      lastMessagePreview: params.body.slice(0, 480),
      lastMessageAt: now,
      lastInboundAt: 0,
      whatsappAccountId: activeWaId,
      ...(targetPhoneNumberId ? { phoneNumberId: targetPhoneNumberId } : {}),
    };
  } else if (params.direction !== 'internal_note') {
    conv = {
      ...conv,
      assignedTeam: params.routeToTeam || conv.assignedTeam,
      lastMessagePreview: params.body.slice(0, 480),
      lastMessageAt: now,
    };
  }
  sharedWorkspace.conversations[conv.id] = conv;

  const msgId = `msg_${(params.waMessageId || `out_${now}_${crypto.randomBytes(2).toString('hex')}`)
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 80)}`;
  const existingMsg =
    sharedWorkspace.messages[msgId] ||
    (params.waMessageId
      ? Object.values(sharedWorkspace.messages).find((m) => m.waMessageId === params.waMessageId)
      : undefined);

  const statusRank: Record<string, number> = {
    note: 0,
    received: 1,
    sent: 2,
    delivered: 3,
    read: 4,
    failed: 5,
  };
  const resolvedStatus =
    existingMsg && (statusRank[existingMsg.status] || 0) > (statusRank[params.status] || 0)
      ? existingMsg.status
      : params.status;

  const finalMsgId = existingMsg?.id || msgId;
  const msg: Message = {
    id: finalMsgId,
    ownerId,
    memberIds: [ownerId],
    conversationId: conv.id,
    direction: params.direction || 'outbound',
    type: params.type,
    body: params.body.slice(0, 4000),
    mediaUrl: params.mediaUrl || existingMsg?.mediaUrl,
    mediaName: params.mediaName || existingMsg?.mediaName,
    interactiveData: params.interactiveData || existingMsg?.interactiveData,
    waMessageId: params.waMessageId || existingMsg?.waMessageId,
    status: resolvedStatus,
    errorMessage: params.errorMessage || existingMsg?.errorMessage,
    senderId: params.senderId,
    senderName: params.senderName.slice(0, 120),
    timestamp: existingMsg?.timestamp || now,
    whatsappAccountId: activeWaId,
    ...(targetPhoneNumberId ? { phoneNumberId: targetPhoneNumberId } : {}),
  };
  conv.whatsappAccountId = activeWaId;
  contact.whatsappAccountId = activeWaId;
  if (targetPhoneNumberId) {
    conv.phoneNumberId = targetPhoneNumberId;
    contact.phoneNumberId = targetPhoneNumberId;
  }
  sharedWorkspace.messages[msg.id] = msg;
  scheduleWorkspaceSave(true);
  return { conversation: conv, message: msg };
}

export async function findMessageByWaMessageId(waMessageId?: string): Promise<Message | null> {
  if (!waMessageId) return null;
  await ensureWorkspaceHydrated();
  return Object.values(sharedWorkspace.messages).find((m) => m.waMessageId === waMessageId) || null;
}

export async function findLastOutboundMessageForPhone(phone: string): Promise<Message | null> {
  const digits = normalizePhoneDigits(phone);
  if (!digits) return null;
  await ensureWorkspaceHydrated();
  const convIds = new Set(
    Object.values(sharedWorkspace.conversations)
      .filter((c) => normalizePhoneDigits(c.contactPhone) === digits)
      .map((c) => c.id)
  );
  const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
  let latest: Message | null = null;
  for (const m of Object.values(sharedWorkspace.messages)) {
    if (m.direction !== 'outbound') continue;
    if ((m.timestamp || 0) < cutoff) continue;
    const mDigitsMatch = m.conversationId.match(/^conv_(\d{6,16})/);
    if (!convIds.has(m.conversationId) && mDigitsMatch?.[1] !== digits) continue;
    if (!latest || (m.timestamp || 0) > (latest.timestamp || 0)) {
      latest = m;
    }
  }
  return latest;
}

export async function updateMessageStatusInWorkspace(
  waMessageId: string,
  status: Message['status'],
  errorMessage?: string,
  meta?: {
    recipientId?: string;
    pricingCategory?: string;
    originType?: string;
    bizOpaqueData?: string;
    connectedAppNames?: string[];
    whatsappAccountId?: string;
    phoneNumberId?: string;
  }
): Promise<{ created: boolean; message: Message; conversation?: Conversation } | null> {
  await ensureWorkspaceHydrated();
  const target = Object.values(sharedWorkspace.messages).find(
    (m) => m.waMessageId === waMessageId
  );
  if (target) {
    target.status = status;
    if (errorMessage) target.errorMessage = errorMessage.slice(0, 500);
    scheduleWorkspaceSave(status === 'failed' || status === 'read');
    return {
      created: false,
      message: target,
      conversation: sharedWorkspace.conversations[target.conversationId],
    };
  }

  // If this status webhook belongs to an outbound message or template sent from ANOTHER device,
  // wait briefly (1.5s) first in case smb_message_echoes or /api/whatsapp/send is arriving in parallel
  // with the exact message text — preventing premature placeholder bubbles.
  const recipientDigits = normalizePhoneDigits(meta?.recipientId || '');
  if (!recipientDigits) return null;

  await new Promise((r) => setTimeout(r, 1500));
  const lateTarget = Object.values(sharedWorkspace.messages).find(
    (m) => m.waMessageId === waMessageId
  );
  if (lateTarget) {
    const rank: Record<string, number> = {
      note: 0,
      received: 1,
      sent: 2,
      delivered: 3,
      read: 4,
      failed: 5,
    };
    if ((rank[status] || 0) >= (rank[lateTarget.status] || 0)) {
      lateTarget.status = status;
    }
    if (errorMessage) lateTarget.errorMessage = errorMessage.slice(0, 500);
    scheduleWorkspaceSave(status === 'failed' || status === 'read');
    return {
      created: false,
      message: lateTarget,
      conversation: sharedWorkspace.conversations[lateTarget.conversationId],
    };
  }

  const category = String(meta?.pricingCategory || meta?.originType || '').toLowerCase();
  const isTemplateCategory =
    category === 'marketing' ||
    category === 'utility' ||
    category === 'authentication' ||
    category === 'authentication_international';

  let customLabel = '';
  let opaqueAppName = '';
  const rawOpaque = String(meta?.bizOpaqueData || '').trim();
  if (rawOpaque) {
    try {
      const parsed = JSON.parse(rawOpaque) as Record<string, unknown>;
      const tpl = String(parsed.template || parsed.templateName || '').trim();
      const text = String(parsed.body || parsed.text || parsed.message || '').trim();
      const vars = Array.isArray(parsed.vars)
        ? parsed.vars.map((v) => String(v ?? ''))
        : Array.isArray(parsed.templateVariables)
        ? parsed.templateVariables.map((v) => String(v ?? ''))
        : [];
      opaqueAppName = String(
        parsed.app || parsed.appName || parsed.source || parsed.senderName || ''
      ).trim();
      if (text) {
        customLabel = tpl ? `[Template: ${tpl}]\n${text}` : text;
      } else if (tpl) {
        const matchedTpl = Object.values(sharedWorkspace.templates).find(
          (t) => t?.name?.toLowerCase() === tpl.toLowerCase()
        );
        if (matchedTpl?.bodyText) {
          let seqIdx = 0;
          const rendered = matchedTpl.bodyText.replace(/\{\{\s*([^}]+?)\s*\}\}/g, (m, tok: string) => {
            const clean = tok.trim();
            if (/^\d+$/.test(clean)) {
              const i = Number.parseInt(clean, 10) - 1;
              return vars[i] !== undefined && vars[i] !== '' ? vars[i] : m;
            }
            const nextV = vars[seqIdx++];
            return nextV !== undefined && nextV !== '' ? nextV : m;
          });
          const parts = [matchedTpl.headerText, rendered, matchedTpl.footerText].filter(Boolean);
          customLabel = `[Template: ${matchedTpl.name}]\n${parts.join('\n\n')}`;
        } else {
          customLabel = `Template sent: ${tpl}${vars.length > 0 ? ` (${vars.join(', ')})` : ''}`;
        }
      }
    } catch {
      customLabel = rawOpaque.slice(0, 200);
    }
  }

  const activeNames = Array.isArray(meta?.connectedAppNames)
    ? meta!.connectedAppNames.map((n) => String(n || '').trim()).filter(Boolean)
    : [];
  const resolvedAppLabel =
    opaqueAppName ||
    (activeNames.length === 1
      ? activeNames[0]
      : activeNames.length > 1
      ? activeNames.join(' / ')
      : '');

  const categoryBadge = category
    ? category.charAt(0).toUpperCase() + category.slice(1).replace(/_/g, ' ')
    : '';
  const fallbackBody = resolvedAppLabel
    ? isTemplateCategory
      ? `Template sent by ${resolvedAppLabel}${categoryBadge ? ` (${categoryBadge})` : ''} — Meta status webhook does not include message text`
      : `Message sent by ${resolvedAppLabel} — Meta status webhook does not include message text`
    : isTemplateCategory
    ? `External API Template (${categoryBadge}) — Meta status webhook does not include message text`
    : 'External API Message — Meta status webhook does not include message text';

  const senderName = resolvedAppLabel
    ? `${resolvedAppLabel} (Connected App)`
    : isTemplateCategory
    ? 'External App / Template'
    : 'External App / Device';

  const saved = await recordOutboundMessageInWorkspace({
    toPhone: `+${recipientDigits}`,
    type: isTemplateCategory ? 'template' : 'text',
    body: customLabel || fallbackBody,
    waMessageId,
    status,
    errorMessage,
    senderId: customLabel ? 'external_app' : 'external_device',
    senderName,
    whatsappAccountId: meta?.whatsappAccountId,
    phoneNumberId: meta?.phoneNumberId,
  });

  return {
    created: true,
    message: saved.message,
    conversation: saved.conversation,
  };
}

export function listWorkspaceTemplates(): MessageTemplate[] {
  return Object.values(sharedWorkspace.templates).filter((t) => Boolean(t?.name));
}

export async function updateMessageTemplateTextInWorkspace(params: {
  messageId: string;
  body: string;
  type?: Message['type'];
  mediaUrl?: string;
  mediaName?: string;
  interactiveData?: Message['interactiveData'];
}): Promise<{ message: Message; conversation?: Conversation } | null> {
  await ensureWorkspaceHydrated();
  const target =
    sharedWorkspace.messages[params.messageId] ||
    Object.values(sharedWorkspace.messages).find(
      (m) => m.id === params.messageId || m.waMessageId === params.messageId
    );
  if (!target) return null;

  target.body = params.body.slice(0, 4000);
  if (params.type) target.type = params.type;
  if (params.mediaUrl) target.mediaUrl = params.mediaUrl;
  if (params.mediaName) target.mediaName = params.mediaName;
  if (params.interactiveData) target.interactiveData = params.interactiveData;
  if (target.senderId === 'external_device') {
    target.senderId = 'external_app';
  }

  const conv = sharedWorkspace.conversations[target.conversationId];
  if (conv && Math.abs((conv.lastMessageAt || 0) - (target.timestamp || 0)) < 5000) {
    conv.lastMessagePreview = target.body.slice(0, 480);
  }

  scheduleWorkspaceSave(true);
  return { message: target, conversation: conv };
}

export async function getAssignedAgentForPhone(
  phone: string,
  scope?: { whatsappAccountId?: string; phoneNumberId?: string }
): Promise<string | null> {
  await ensureWorkspaceHydrated();
  const digits = normalizePhoneDigits(phone);
  if (!digits) return null;
  const waId = (scope?.whatsappAccountId || getActiveWhatsAppAccountId() || 'default').trim();
  const pnId = (scope?.phoneNumberId || getActivePhoneNumberId() || '').trim();
  const conv =
    Object.values(sharedWorkspace.conversations).find(
      (c) =>
        normalizePhoneDigits(c.contactPhone) === digits &&
        doesRecordMatchScope(c, waId, pnId)
    ) ||
    Object.values(sharedWorkspace.conversations).find(
      (c) => normalizePhoneDigits(c.contactPhone) === digits
    );
  return conv?.assignedAgentId || null;
}

export async function canUserAccessPhone(params: {
  uid: string;
  isAdmin: boolean;
  phone: string;
}): Promise<boolean> {
  if (params.isAdmin) return true;
  return Boolean(params.uid && normalizePhoneDigits(params.phone));
}

export async function canUserAccessConversation(params: {
  uid: string;
  isAdmin: boolean;
  conversationId: string;
  phone?: string;
}): Promise<boolean> {
  if (params.isAdmin) return true;
  return Boolean(params.uid && (params.conversationId || params.phone));
}

function findConversationByIdOrDigits(conversationId: string, phone?: string): Conversation | undefined {
  if (conversationId && sharedWorkspace.conversations[conversationId]) {
    return sharedWorkspace.conversations[conversationId];
  }
  const phoneDigits = phone ? normalizePhoneDigits(phone) : '';
  const idDigitsMatch = conversationId.match(/(\d{7,16})/);
  const targetDigits = phoneDigits || (idDigitsMatch ? idDigitsMatch[1] : '');
  if (!targetDigits) return undefined;
  return Object.values(sharedWorkspace.conversations).find(
    (c) => normalizePhoneDigits(c.contactPhone) === targetDigits
  );
}

function findContactByIdOrDigits(contactId: string, phone?: string): Contact | undefined {
  if (contactId && sharedWorkspace.contacts[contactId]) {
    return sharedWorkspace.contacts[contactId];
  }
  const phoneDigits = phone ? normalizePhoneDigits(phone) : '';
  const idDigitsMatch = contactId.match(/(\d{7,16})/);
  const targetDigits = phoneDigits || (idDigitsMatch ? idDigitsMatch[1] : '');
  if (!targetDigits) return undefined;
  return Object.values(sharedWorkspace.contacts).find(
    (c) => normalizePhoneDigits(c.phone) === targetDigits
  );
}

export async function transferConversationInWorkspace(params: {
  conversationId: string;
  targetAgentId: string;
  note?: string;
  actor: { uid: string; name: string; role: UserRole; isAdmin: boolean };
}): Promise<{ conversation: Conversation; previousAgentId: string; newAgentId: string }> {
  await ensureEmployeesHydrated();
  await ensureWorkspaceHydrated();

  const conv = findConversationByIdOrDigits(params.conversationId);
  if (!conv) {
    throw new Error('Conversation not found.');
  }

  // Strict RBAC: Only Admin OR currently assigned Employee can transfer/reassign
  if (!params.actor.isAdmin && conv.assignedAgentId !== params.actor.uid) {
    throw new Error('You can only transfer chats currently assigned to you.');
  }

  const prevAgentId = conv.assignedAgentId || '';
  const prevAgentName = conv.assignedAgentName || 'Unassigned';

  let targetName = '';
  let targetTeam: AgentTeam = conv.assignedTeam || 'General';

  if (params.targetAgentId) {
    const emp = employeesMap[params.targetAgentId];
    if (emp && emp.active) {
      targetName = emp.displayName;
      targetTeam = emp.team;
    } else if (
      sharedWorkspace.adminProfile &&
      sharedWorkspace.adminProfile.uid === params.targetAgentId
    ) {
      targetName = sharedWorkspace.adminProfile.displayName;
      targetTeam = sharedWorkspace.adminProfile.team || 'Sales';
    } else {
      throw new Error('Selected employee or admin was not found.');
    }
  } else if (!params.actor.isAdmin) {
    throw new Error('Please choose an employee or admin to transfer this chat to.');
  }

  conv.assignedAgentId = params.targetAgentId || '';
  conv.assignedAgentName = targetName;
  conv.assignedTeam = targetTeam;
  sharedWorkspace.conversations[conv.id] = conv;

  // Record a private internal note in the thread so Admin & receiving agent see full handoff context
  const cleanNote = String(params.note || '').trim().slice(0, 400);
  const transferLabel = targetName
    ? `Chat transferred from ${prevAgentName} to ${targetName} by ${params.actor.name}${
        cleanNote ? ` — Note: "${cleanNote}"` : ''
      }`
    : `Chat returned to Unassigned Queue by ${params.actor.name}`;

  const noteId = `note_xfer_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`;
  sharedWorkspace.messages[noteId] = {
    id: noteId,
    ownerId: conv.ownerId,
    memberIds: conv.memberIds,
    conversationId: conv.id,
    direction: 'internal_note',
    type: 'text',
    body: transferLabel,
    status: 'note',
    senderId: params.actor.uid,
    senderName: params.actor.name,
    timestamp: Date.now(),
  };

  scheduleWorkspaceSave();

  await logActivity({
    type: prevAgentId ? 'chat_transferred' : 'chat_assigned',
    actorId: params.actor.uid,
    actorName: params.actor.name,
    actorRole: params.actor.role,
    targetId: params.targetAgentId || undefined,
    targetName: targetName || 'Unassigned',
    conversationId: conv.id,
    contactName: conv.contactName,
    contactPhone: conv.contactPhone,
    details: `${transferLabel} (${conv.contactName} · ${conv.contactPhone})`,
  });

  return {
    conversation: conv,
    previousAgentId: prevAgentId,
    newAgentId: params.targetAgentId || '',
  };
}

export async function toggleResolveConversationInWorkspace(params: {
  conversationId: string;
  actor: { uid: string; name: string; role: UserRole; isAdmin: boolean };
}): Promise<Conversation> {
  await ensureWorkspaceHydrated();
  const conv = findConversationByIdOrDigits(params.conversationId);
  if (!conv) throw new Error('Conversation not found.');
  if (!params.actor.isAdmin && conv.assignedAgentId !== params.actor.uid) {
    throw new Error('Access denied for this conversation.');
  }

  conv.status = conv.status === 'resolved' ? 'open' : 'resolved';
  sharedWorkspace.conversations[conv.id] = conv;
  scheduleWorkspaceSave();

  await logActivity({
    type: conv.status === 'resolved' ? 'chat_resolved' : 'chat_reopened',
    actorId: params.actor.uid,
    actorName: params.actor.name,
    actorRole: params.actor.role,
    conversationId: conv.id,
    contactName: conv.contactName,
    contactPhone: conv.contactPhone,
    details: `${params.actor.name} marked chat with ${conv.contactName} (${conv.contactPhone}) as ${conv.status}.`,
  });

  return conv;
}

export async function markConversationReadInWorkspace(params: {
  conversationId: string;
  actor: { uid: string; isAdmin: boolean };
}): Promise<void> {
  await ensureWorkspaceHydrated();
  const conv = findConversationByIdOrDigits(params.conversationId);
  if (!conv) return;
  if (!params.actor.isAdmin && conv.assignedAgentId !== params.actor.uid) return;
  conv.unreadCount = 0;
  scheduleWorkspaceSave();
}

export async function deleteConversationInWorkspace(
  conversationIdOrParams:
    | string
    | {
        conversationId: string;
        phone?: string;
        contactId?: string;
        deleteOrphanContact?: boolean;
      }
): Promise<void> {
  await ensureWorkspaceHydrated(true);
  const params =
    typeof conversationIdOrParams === 'string'
      ? { conversationId: conversationIdOrParams, deleteOrphanContact: true }
      : conversationIdOrParams;

  const targetConvId = String(params.conversationId || '').trim();
  const existingConv = findConversationByIdOrDigits(targetConvId, params.phone);
  const idDigitsMatch = targetConvId.match(/(\d{7,16})/);
  const digits = normalizePhoneDigits(
    params.phone || existingConv?.contactPhone || (idDigitsMatch ? idDigitsMatch[1] : '')
  );
  const targetContactId = String(params.contactId || existingConv?.contactId || '').trim();
  const now = Date.now();

  const deletedConvIds = new Set<string>();
  if (targetConvId) deletedConvIds.add(targetConvId);
  if (existingConv?.id) deletedConvIds.add(existingConv.id);
  if (digits) deletedConvIds.add(`conv_${digits}`);

  for (const [cid, conv] of Object.entries(sharedWorkspace.conversations)) {
    const convDigits = normalizePhoneDigits(conv.contactPhone);
    if (
      cid === targetConvId ||
      (targetContactId && conv.contactId === targetContactId) ||
      (digits && convDigits === digits)
    ) {
      deletedConvIds.add(cid);
      delete sharedWorkspace.conversations[cid];
    }
  }

  for (const cid of deletedConvIds) {
    sharedWorkspace.deletedConversationIds[cid] = now;
  }
  if (digits) {
    sharedWorkspace.deletedConversationPhones[digits] = now;
  }

  for (const [mid, m] of Object.entries(sharedWorkspace.messages)) {
    const mDigitsMatch = m.conversationId.match(/^conv_(\d{6,16})/);
    if (deletedConvIds.has(m.conversationId) || (digits && mDigitsMatch?.[1] === digits)) {
      delete sharedWorkspace.messages[mid];
    }
  }

  if (params.deleteOrphanContact !== false) {
    const deletedCtIds = new Set<string>();
    if (targetContactId) deletedCtIds.add(targetContactId);
    if (digits) deletedCtIds.add(`ct_${digits}`);
    for (const [ctId, ct] of Object.entries(sharedWorkspace.contacts)) {
      const ctDigits = normalizePhoneDigits(ct.phone);
      if (ctId === targetContactId || (digits && ctDigits === digits)) {
        deletedCtIds.add(ctId);
        delete sharedWorkspace.contacts[ctId];
      }
    }
    for (const ctId of deletedCtIds) {
      sharedWorkspace.deletedContactIds[ctId] = now;
    }
    if (digits) {
      sharedWorkspace.deletedContactPhones[digits] = now;
    }
  }

  applyWorkspaceTombstones();
  await persistWorkspaceNow();
}

export async function updateContactInWorkspace(params: {
  contactId: string;
  patch: Partial<Contact>;
  actor: { uid: string; isAdmin: boolean };
}): Promise<Contact> {
  await ensureWorkspaceHydrated();
  const existing = findContactByIdOrDigits(params.contactId, params.patch.phone);
  if (!existing) throw new Error('Contact not found.');
  const existingDigits = normalizePhoneDigits(existing.phone);

  if (!params.actor.isAdmin) {
    const hasAssignedConv = Object.values(sharedWorkspace.conversations).some(
      (c) =>
        (c.contactId === existing.id ||
          c.contactId === params.contactId ||
          (existingDigits && normalizePhoneDigits(c.contactPhone) === existingDigits)) &&
        c.assignedAgentId === params.actor.uid
    );
    if (!hasAssignedConv) {
      throw new Error('Access denied for this contact.');
    }
  }

  const updated: Contact = {
    ...existing,
    name: params.patch.name ? String(params.patch.name).slice(0, 120) : existing.name,
    company: params.patch.company !== undefined ? String(params.patch.company).slice(0, 120) : existing.company,
    tags: Array.isArray(params.patch.tags) ? params.patch.tags.slice(0, 15) : existing.tags,
    leadStage: params.patch.leadStage || existing.leadStage,
    customFields: params.patch.customFields ?? existing.customFields,
    orderHistory: params.patch.orderHistory ?? existing.orderHistory,
    callPermissionStatus: params.patch.callPermissionStatus || existing.callPermissionStatus,
    callPermissionExpiresAt: params.patch.callPermissionExpiresAt ?? existing.callPermissionExpiresAt,
  };
  sharedWorkspace.contacts[existing.id] = updated;

  if (params.patch.name) {
    for (const conv of Object.values(sharedWorkspace.conversations)) {
      if (
        conv.contactId === existing.id ||
        conv.contactId === params.contactId ||
        (existingDigits && normalizePhoneDigits(conv.contactPhone) === existingDigits)
      ) {
        conv.contactName = updated.name;
      }
    }
  }

  scheduleWorkspaceSave();
  return updated;
}

export async function deleteContactInWorkspace(
  contactIdOrParams: string | { contactId: string; phone?: string }
): Promise<void> {
  await ensureWorkspaceHydrated(true);
  const params =
    typeof contactIdOrParams === 'string' ? { contactId: contactIdOrParams } : contactIdOrParams;

  const targetContactId = String(params.contactId || '').trim();
  const existing = findContactByIdOrDigits(targetContactId, params.phone);
  const idDigitsMatch = targetContactId.match(/(\d{7,16})/);
  const digits = normalizePhoneDigits(
    params.phone || existing?.phone || (idDigitsMatch ? idDigitsMatch[1] : '')
  );
  const now = Date.now();

  const deletedCtIds = new Set<string>();
  if (targetContactId) deletedCtIds.add(targetContactId);
  if (existing?.id) deletedCtIds.add(existing.id);
  if (digits) deletedCtIds.add(`ct_${digits}`);

  for (const [ctId, ct] of Object.entries(sharedWorkspace.contacts)) {
    const ctDigits = normalizePhoneDigits(ct.phone);
    if (ctId === targetContactId || (digits && ctDigits === digits)) {
      deletedCtIds.add(ctId);
      delete sharedWorkspace.contacts[ctId];
    }
  }

  for (const ctId of deletedCtIds) {
    sharedWorkspace.deletedContactIds[ctId] = now;
  }
  if (digits) {
    sharedWorkspace.deletedContactPhones[digits] = now;
  }

  applyWorkspaceTombstones();
  await persistWorkspaceNow();
}

export async function recordCallLogInWorkspace(params: {
  callId: string;
  contactId?: string;
  contactPhone: string;
  contactName: string;
  direction: 'inbound' | 'outbound';
  status: 'ended' | 'missed' | 'rejected' | 'answered' | 'ringing';
  durationSec: number;
  startedAt: number;
  endedAt?: number;
  notes?: string;
  recordingUrl?: string;
  actor: { uid: string; name: string; role: UserRole };
}): Promise<CallLog> {
  await ensureWorkspaceHydrated();
  const ownerId = sharedWorkspace.adminProfile?.uid || params.actor.uid;
  const id = `call_${params.callId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 80)}`;
  const entry: CallLog = {
    id,
    ownerId,
    memberIds: [ownerId],
    callId: params.callId,
    contactId: params.contactId,
    contactPhone: params.contactPhone,
    contactName: params.contactName.slice(0, 120),
    agentId: params.actor.uid,
    agentName: params.actor.name.slice(0, 120),
    direction: params.direction,
    status: params.status,
    durationSec: Math.max(0, Number(params.durationSec) || 0),
    startedAt: params.startedAt || Date.now(),
    endedAt: params.endedAt || Date.now(),
    notes: params.notes,
    recordingUrl: params.recordingUrl,
    whatsappAccountId: getActiveWhatsAppAccountId() || 'default',
    ...(getActivePhoneNumberId() ? { phoneNumberId: getActivePhoneNumberId() } : {}),
  };
  sharedWorkspace.callLogs[id] = entry;

  // Also log a call_event timeline pill in the matching conversation for the active account
  const digits = normalizePhoneDigits(params.contactPhone);
  const activeWaId = getActiveWhatsAppAccountId() || 'default';
  const activePnId = getActivePhoneNumberId();
  const matchedConv = Object.values(sharedWorkspace.conversations).find(
    (c) =>
      (c.contactId === params.contactId || normalizePhoneDigits(c.contactPhone) === digits) &&
      doesRecordMatchScope(c, activeWaId, activePnId)
  );
  if (matchedConv) {
    const mins = Math.floor(entry.durationSec / 60);
    const secs = entry.durationSec % 60;
    const durLabel = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
    const label =
      entry.status === 'ended'
        ? `${entry.direction === 'inbound' ? 'Inbound' : 'Outbound'} WhatsApp voice call · ${durLabel} (${params.actor.name})`
        : `${entry.status === 'rejected' ? 'Rejected' : 'Missed'} WhatsApp voice call (${params.actor.name})`;
    const msgId = `callevt_${params.callId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 70)}`;
    sharedWorkspace.messages[msgId] = {
      id: msgId,
      ownerId,
      memberIds: [ownerId],
      conversationId: matchedConv.id,
      direction: 'call_event',
      type: 'call_log',
      body: label,
      status: 'received',
      senderId: params.actor.uid,
      senderName: params.actor.name,
      timestamp: Date.now(),
      whatsappAccountId: activeWaId,
      ...(activePnId ? { phoneNumberId: activePnId } : {}),
    };
  }

  scheduleWorkspaceSave();

  await logActivity({
    type: 'call_logged',
    actorId: params.actor.uid,
    actorName: params.actor.name,
    actorRole: params.actor.role,
    conversationId: matchedConv?.id,
    contactName: entry.contactName,
    contactPhone: entry.contactPhone,
    details: `${entry.direction === 'inbound' ? 'Inbound' : 'Outbound'} call with ${entry.contactName} (${entry.contactPhone}) — ${entry.status}, duration ${entry.durationSec}s.`,
  });

  return entry;
}

export async function updateCallLogInWorkspace(params: {
  callLogId: string;
  patch: { notes?: string; recordingUrl?: string };
  actor: { uid: string; isAdmin: boolean };
}): Promise<CallLog> {
  await ensureWorkspaceHydrated();
  const existing = sharedWorkspace.callLogs[params.callLogId];
  if (!existing) throw new Error('Call log not found.');
  if (!params.actor.isAdmin && existing.agentId !== params.actor.uid) {
    throw new Error('Access denied for this call log.');
  }
  if (params.patch.notes !== undefined) {
    existing.notes = String(params.patch.notes).slice(0, 500);
  }
  if (params.patch.recordingUrl !== undefined) {
    existing.recordingUrl = String(params.patch.recordingUrl).slice(0, 1024);
  }
  sharedWorkspace.callLogs[params.callLogId] = existing;
  scheduleWorkspaceSave();
  return existing;
}

export async function saveFlowInWorkspace(flow: IvrFlow): Promise<void> {
  await ensureWorkspaceHydrated();
  if (flow?.id) {
    sharedWorkspace.flows[flow.id] = flow;
    scheduleWorkspaceSave();
  }
}

export async function clearTombstonesInWorkspace(params: {
  phone?: string;
  contactId?: string;
  conversationId?: string;
  clearContact?: boolean;
  clearConversation?: boolean;
}): Promise<void> {
  await ensureWorkspaceHydrated();
  clearTombstonesForPhone(params);
  await persistWorkspaceNow();
}

export async function getFilteredWorkspaceForUser(params: {
  uid: string;
  isAdmin: boolean;
}): Promise<{
  agents: AgentProfile[];
  contacts: Contact[];
  conversations: Conversation[];
  messages: Message[];
  callLogs: CallLog[];
  templates: MessageTemplate[];
  flows: IvrFlow[];
  activityLogs: ActivityLog[];
  tombstones: {
    contactIds: Record<string, number>;
    contactPhones: Record<string, number>;
    conversationIds: Record<string, number>;
    conversationPhones: Record<string, number>;
  };
  updatedAt: number;
}> {
  await ensureEmployeesHydrated(true);
  await ensureWorkspaceHydrated(true);
  applyWorkspaceTombstones();

  const agents = await getAllAgentsForDropdown();
  const convMap = new Map<string, Conversation>();
  for (const c of Object.values(sharedWorkspace.conversations)) {
    if (c?.id) convMap.set(c.id, c);
  }
  const allContacts = Object.values(sharedWorkspace.contacts).filter((c) => Boolean(c?.id));
  const allMsgs = Object.values(sharedWorkspace.messages).filter((m) => Boolean(m?.id));

  // Auto-synthesize a conversation card for any orphaned messages so NO user or message is ever hidden
  for (const m of allMsgs) {
    if (!m.conversationId || convMap.has(m.conversationId)) continue;
    const digitsMatch = m.conversationId.match(/(\d{7,16})/);
    const digits = digitsMatch ? normalizePhoneDigits(digitsMatch[1]) : '';
    const formattedPhone = digits ? `+${digits}` : m.conversationId;
    const matchedContact = digits
      ? allContacts.find((ct) => normalizePhoneDigits(ct.phone) === digits)
      : undefined;
    convMap.set(m.conversationId, {
      id: m.conversationId,
      ownerId: m.ownerId || sharedWorkspace.adminProfile?.uid || 'workspace_admin',
      memberIds: Array.isArray(m.memberIds) && m.memberIds.length > 0 ? m.memberIds : ['workspace_admin'],
      contactId: matchedContact?.id || (digits ? `ct_${digits}` : m.senderId || m.conversationId),
      contactPhone: matchedContact?.phone || formattedPhone,
      contactName: matchedContact?.name || m.senderName || formattedPhone,
      assignedTeam: 'General',
      status: 'open',
      unreadCount: m.direction === 'inbound' ? 1 : 0,
      lastMessagePreview: (m.body || '').slice(0, 480),
      lastMessageAt: m.timestamp || Date.now(),
      lastInboundAt: m.direction === 'inbound' ? m.timestamp || Date.now() : 0,
    });
  }

  const allConvs = Array.from(convMap.values()).sort(
    (a, b) => (b.lastMessageAt || 0) - (a.lastMessageAt || 0)
  );
  const allCalls = Object.values(sharedWorkspace.callLogs).filter((call) => Boolean(call?.id));
  const allTemplates = Object.values(sharedWorkspace.templates).filter((t) => Boolean(t?.id));
  const allFlows = Object.values(sharedWorkspace.flows).filter((f) => Boolean(f?.id));
  const tombstones = {
    contactIds: { ...sharedWorkspace.deletedContactIds },
    contactPhones: { ...sharedWorkspace.deletedContactPhones },
    conversationIds: { ...sharedWorkspace.deletedConversationIds },
    conversationPhones: { ...sharedWorkspace.deletedConversationPhones },
  };

  if (params.isAdmin) {
    return {
      agents,
      contacts: allContacts,
      conversations: allConvs,
      messages: allMsgs,
      callLogs: allCalls,
      templates: allTemplates,
      flows: allFlows,
      activityLogs: sharedWorkspace.activityLogs.slice(0, 200),
      tombstones,
      updatedAt: sharedWorkspace.updatedAt || 0,
    };
  }

  // Show every single chat, contact, and message in real-time to all workspace team members
  return {
    agents,
    contacts: allContacts,
    conversations: allConvs,
    messages: allMsgs,
    callLogs: allCalls,
    templates: allTemplates.filter((t) => t.status === 'APPROVED'),
    flows: [],
    activityLogs: sharedWorkspace.activityLogs.slice(0, 100),
    tombstones,
    updatedAt: sharedWorkspace.updatedAt || 0,
  };
}
