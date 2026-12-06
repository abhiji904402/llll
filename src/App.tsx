import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, signOut, type User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import {
  Inbox,
  LayoutTemplate,
  Users,
  UserCog,
  PhoneCall,
  GitBranch,
  Megaphone,
  BarChart3,
  Settings,
  FlaskConical,
  LogOut,
  Video,
  Menu,
  X,
  PanelLeftClose,
  PanelLeftOpen,
  LayoutGrid,
  Webhook,
  Sun,
  Moon,
} from 'lucide-react';
import {
  auth,
  BOOTSTRAPPED_ADMIN_EMAIL,
  isAllowedAdminEmail,
  db,
  handleFirestoreError,
  OperationType,
  stripUndefined,
} from './lib/firebase';
import {
  acknowledgeRtdbWebhookItem,
  bindRtdbPresence,
  getWorkspaceRtdbKey,
  mirrorCollectionToRtdb,
  mirrorMetaStatusToRtdb,
  subscribeRtdbWebhookQueue,
  subscribeRtdbWorkspace,
  acknowledgeRtdbCallSignal,
  subscribeRtdbCallSignals,
  subscribeRtdbEmployeesPulse,
  subscribeRtdbWorkspacePulse,
  type RtdbPresenceRecord,
  type RtdbSyncState,
} from './lib/realtimeDb';
import {
  apiFetch,
  clearEmployeeSessionToken,
  getEmployeeSessionToken,
  pingBackendHealth,
  setEmployeeSessionToken,
} from './lib/api';
import { ensureWorkspaceBootstrapped } from './lib/seedWorkspace';
import { AuthGate } from './components/AuthGate';
import { SharedInbox } from './components/SharedInbox';
import { TemplateStudio, type CreateTemplatePayload } from './components/TemplateStudio';
import { ContactsManager } from './components/ContactsManager';
import { CallLogsView } from './components/CallLogsView';
import { IvrFlowBuilder } from './components/IvrFlowBuilder';
import { CampaignsManager } from './components/CampaignsManager';
import { TeamManagementPanel } from './components/TeamManagementPanel';
import { AnalyticsDashboard } from './components/AnalyticsDashboard';
import { MetaSettingsView } from './components/MetaSettingsView';
import { MeetingsManager } from './components/MeetingsManager';
import { SoftphoneWidget } from './components/SoftphoneWidget';
import { SimulatorDrawer } from './components/SimulatorDrawer';
import { WhatsAppAccountSwitcher } from './components/WhatsAppAccountSwitcher';
import { WebhookHubManager } from './components/WebhookHubManager';
import type {
  ActiveTab,
  ActivityLog,
  AgentProfile,
  AgentStatus,
  AgentTeam,
  BroadcastCampaign,
  CallLog,
  Contact,
  Conversation,
  EmployeeRecord,
  IncomingCallOffer,
  IvrFlow,
  LeadStage,
  Message,
  MessageTemplate,
  MetaServerStatus,
  TemplateButton,
  TemplateStatus,
  UserRole,
  WorkspaceSessionUser,
  WorkspaceSettings,
  WhatsAppAccountSummary,
} from './types';

function safeId(prefix: string, raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 80);
  return `${prefix}_${cleaned || Date.now()}`;
}

function normalizePhoneDigitsClient(raw: string): string {
  let digits = String(raw || '').replace(/[^\d]/g, '');
  if (digits.length === 11 && digits.startsWith('0')) {
    digits = digits.slice(1);
  }
  if (digits.length === 10 && /^[6-9]/.test(digits)) {
    digits = `91${digits}`;
  }
  return digits;
}

function playNotificationSound(): void {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => undefined);
    }
    const now = ctx.currentTime;

    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const gain = ctx.createGain();

    osc1.type = 'sine';
    osc2.type = 'triangle';
    osc1.frequency.setValueAtTime(659.25, now); // E5
    osc2.frequency.setValueAtTime(880, now); // A5

    gain.gain.setValueAtTime(0.12, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.45);

    osc1.connect(gain);
    osc2.connect(gain);
    gain.connect(ctx.destination);

    osc1.start(now);
    osc2.start(now);
    osc1.stop(now + 0.45);
    osc2.stop(now + 0.45);

    window.setTimeout(() => {
      void ctx.close().catch(() => undefined);
    }, 600);
  } catch {
    // Ignore browser autoplay restrictions
  }
}

const VALID_MESSAGE_TYPES = new Set([
  'text',
  'image',
  'video',
  'document',
  'audio',
  'interactive',
  'template',
  'call_permission',
  'call_log',
]);

function normalizeFirestoreMessageType(
  rawType: unknown
):
  | 'text'
  | 'image'
  | 'video'
  | 'document'
  | 'audio'
  | 'interactive'
  | 'template'
  | 'call_permission'
  | 'call_log' {
  const t = String(rawType || 'text').toLowerCase().trim();
  if (VALID_MESSAGE_TYPES.has(t)) {
    return t as
      | 'text'
      | 'image'
      | 'video'
      | 'document'
      | 'audio'
      | 'interactive'
      | 'template'
      | 'call_permission'
      | 'call_log';
  }
  if (t === 'button' || t === 'list') return 'interactive';
  return 'text';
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

function normalizeTemplateStatusClient(raw: unknown): TemplateStatus {
  const up = String(raw || 'PENDING').toUpperCase().trim();
  if (VALID_TEMPLATE_STATUSES.has(up as TemplateStatus)) return up as TemplateStatus;
  if (up === 'ACTIVE') return 'APPROVED';
  if (up === 'REJECTED') return 'REJECTED';
  return 'PENDING';
}

function normalizeQualityScoreClient(raw: unknown): 'GREEN' | 'YELLOW' | 'RED' | 'UNKNOWN' {
  const up = String(raw || 'UNKNOWN').toUpperCase().trim();
  if (up === 'GREEN' || up === 'YELLOW' || up === 'RED') return up;
  return 'UNKNOWN';
}

function normalizeHeaderFormatClient(
  raw: unknown
): 'NONE' | 'TEXT' | 'IMAGE' | 'VIDEO' | 'DOCUMENT' | 'LOCATION' {
  const up = String(raw || 'NONE').toUpperCase().trim();
  if (
    up === 'NONE' ||
    up === 'TEXT' ||
    up === 'IMAGE' ||
    up === 'VIDEO' ||
    up === 'DOCUMENT' ||
    up === 'LOCATION'
  ) {
    return up;
  }
  return 'NONE';
}

interface ClientTombstones {
  contactIds: Record<string, number>;
  contactPhones: Record<string, number>;
  conversationIds: Record<string, number>;
  conversationPhones: Record<string, number>;
}

const EMPTY_TOMBSTONES: ClientTombstones = {
  contactIds: {},
  contactPhones: {},
  conversationIds: {},
  conversationPhones: {},
};

const TOMBSTONES_STORAGE_KEY = 'voxcloud_tombstones_v1';
const TOMBSTONE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

function pruneTombstoneMap(map?: Record<string, number>): Record<string, number> {
  const cutoff = Date.now() - TOMBSTONE_MAX_AGE_MS;
  const out: Record<string, number> = {};
  if (!map) return out;
  for (const [k, v] of Object.entries(map)) {
    if (typeof v === 'number' && Number.isFinite(v) && v > cutoff) {
      out[k] = v;
    }
  }
  return out;
}

function loadPersistedTombstones(): ClientTombstones {
  try {
    const raw = window.localStorage.getItem(TOMBSTONES_STORAGE_KEY);
    if (!raw) return EMPTY_TOMBSTONES;
    const parsed = JSON.parse(raw) as Partial<ClientTombstones>;
    if (!parsed || typeof parsed !== 'object') return EMPTY_TOMBSTONES;
    return {
      contactIds: pruneTombstoneMap(parsed.contactIds),
      contactPhones: pruneTombstoneMap(parsed.contactPhones),
      conversationIds: pruneTombstoneMap(parsed.conversationIds),
      conversationPhones: pruneTombstoneMap(parsed.conversationPhones),
    };
  } catch {
    return EMPTY_TOMBSTONES;
  }
}

function savePersistedTombstones(ts: ClientTombstones): void {
  try {
    window.localStorage.setItem(
      TOMBSTONES_STORAGE_KEY,
      JSON.stringify({
        contactIds: pruneTombstoneMap(ts.contactIds),
        contactPhones: pruneTombstoneMap(ts.contactPhones),
        conversationIds: pruneTombstoneMap(ts.conversationIds),
        conversationPhones: pruneTombstoneMap(ts.conversationPhones),
      })
    );
  } catch {
    // Ignore storage quota errors
  }
}

function mergeClientTombstoneMap(
  a?: Record<string, number>,
  b?: Record<string, number>
): Record<string, number> {
  const out: Record<string, number> = {};
  if (a) {
    for (const [k, v] of Object.entries(a)) {
      if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
        out[k] = v;
      }
    }
  }
  if (b) {
    for (const [k, v] of Object.entries(b)) {
      if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
        out[k] = Math.max(out[k] || 0, v);
      }
    }
  }
  return out;
}

function extractClientTimestampMs(val: unknown): number {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string') {
    const parsed = Date.parse(val);
    if (Number.isFinite(parsed)) return parsed;
  }
  if (val && typeof val === 'object') {
    const obj = val as { toMillis?: () => number; seconds?: number; _seconds?: number };
    if (typeof obj.toMillis === 'function') {
      try {
        return obj.toMillis();
      } catch {
        return 0;
      }
    }
    if (typeof obj.seconds === 'number') return obj.seconds * 1000;
    if (typeof obj._seconds === 'number') return obj._seconds * 1000;
  }
  return 0;
}

function isContactTombstoned(contact: Contact, ts: ClientTombstones): boolean {
  const digits = normalizePhoneDigitsClient(contact.phone);
  const deletedAt = Math.max(
    ts.contactIds[contact.id] || 0,
    digits ? ts.contactPhones[digits] || 0 : 0
  );
  if (deletedAt <= 0) return false;
  const updatedAt = Math.max(
    extractClientTimestampMs(contact.updatedAt),
    extractClientTimestampMs(contact.createdAt)
  );
  // If contact was updated or recreated after deletion, never hide it
  if (updatedAt > deletedAt + 2000) return false;
  return true;
}

function isConversationTombstoned(conv: Conversation, ts: ClientTombstones): boolean {
  const digits = normalizePhoneDigitsClient(conv.contactPhone);
  const deletedAt = Math.max(
    ts.conversationIds[conv.id] || 0,
    digits ? ts.conversationPhones[digits] || 0 : 0
  );
  if (deletedAt <= 0) return false;
  const lastActivity = Math.max(conv.lastMessageAt || 0, conv.lastInboundAt || 0);
  // If a newer message arrived after deletion, NEVER hide this conversation
  if (lastActivity > deletedAt + 2000) return false;
  return true;
}

function isMessageTombstoned(msg: Message, canonicalConvId: string, ts: ClientTombstones): boolean {
  const convDigitsMatch =
    msg.conversationId.match(/^conv_(\d{6,16})/) || canonicalConvId.match(/^conv_(\d{6,16})/);
  const phoneDeletedAt = convDigitsMatch ? ts.conversationPhones[convDigitsMatch[1]] || 0 : 0;
  const deletedAt = Math.max(
    ts.conversationIds[msg.conversationId] || 0,
    ts.conversationIds[canonicalConvId] || 0,
    phoneDeletedAt
  );
  if (deletedAt <= 0) return false;
  const msgTs = Number(msg.timestamp || 0);
  if (msgTs > deletedAt + 2000) return false;
  return true;
}

function normalizeTeam(raw: unknown): 'Sales' | 'Support' | 'General' | undefined {
  if (raw === 'Sales' || raw === 'Support' || raw === 'General') return raw;
  return undefined;
}

function normalizeCampaignStatus(
  raw: unknown
): 'scheduled' | 'running' | 'completed' | 'failed' {
  if (raw === 'scheduled' || raw === 'running' || raw === 'completed' || raw === 'failed') {
    return raw;
  }
  return 'running';
}

async function safeGetExistingDoc(docRef: ReturnType<typeof doc>) {
  try {
    const snap = await getDoc(docRef);
    return snap.exists() ? snap : null;
  } catch {
    // Firestore rules evaluate resource.data on `get`, which denies when a doc does not yet exist.
    return null;
  }
}

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [employeeUser, setEmployeeUser] = useState<WorkspaceSessionUser | null>(null);
  const [serverIsAdmin, setServerIsAdmin] = useState<boolean | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [bootstrapping, setBootstrapping] = useState(false);
  const [unauthorizedLoginEmail, setUnauthorizedLoginEmail] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<ActiveTab>('inbox');
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [simulatorOpen, setSimulatorOpen] = useState(false);

  const [agents, setAgents] = useState<AgentProfile[]>([]);
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [messages, setMessages] = useState<Message[]>([]);
  const [callLogs, setCallLogs] = useState<CallLog[]>([]);
  const [templates, setTemplates] = useState<MessageTemplate[]>([]);
  const [campaigns, setCampaigns] = useState<BroadcastCampaign[]>([]);
  const [flows, setFlows] = useState<IvrFlow[]>([]);
  const [settingsList, setSettingsList] = useState<WorkspaceSettings[]>([]);
  const [metaServerStatus, setMetaServerStatus] = useState<MetaServerStatus | null>(null);
  const [whatsappAccounts, setWhatsappAccounts] = useState<WhatsAppAccountSummary[]>([]);
  const [activeWhatsAppAccountId, setActiveWhatsAppAccountId] = useState<string | null>(null);
  const activePhoneNumberIdRef = useRef<string>('');
  const activeWhatsAppAccountIdRef = useRef<string>('');

  useEffect(() => {
    activePhoneNumberIdRef.current = (metaServerStatus?.phoneNumberId || '').trim();
  }, [metaServerStatus?.phoneNumberId]);

  useEffect(() => {
    activeWhatsAppAccountIdRef.current = (activeWhatsAppAccountId || '').trim();
  }, [activeWhatsAppAccountId]);

  const doesEventMatchActivePhone = useCallback((_payload: Record<string, unknown>): boolean => {
    // Show every single incoming WhatsApp chat, message, and event in real-time without hiding any number
    return true;
  }, []);

  const refreshMetaAccounts = useCallback(async () => {
    try {
      const res = await apiFetch<{
        ok: boolean;
        accounts: WhatsAppAccountSummary[];
        activeAccountId: string | null;
        status: MetaServerStatus;
      }>('/api/meta/accounts');
      if (res.ok) {
        setWhatsappAccounts(res.accounts || []);
        const nextAccId = res.activeAccountId || null;
        setActiveWhatsAppAccountId(nextAccId);
        activeWhatsAppAccountIdRef.current = nextAccId || '';
        if (res.status) {
          setMetaServerStatus(res.status);
          activePhoneNumberIdRef.current = (res.status.phoneNumberId || '').trim();
        }
      }
    } catch {
      // Non-fatal
    }
  }, []);
  const [rtdbSyncState, setRtdbSyncState] = useState<RtdbSyncState>('connecting');
  const [rtdbSyncError, setRtdbSyncError] = useState<string>('');
  const [rtdbPresenceMap, setRtdbPresenceMap] = useState<Record<string, RtdbPresenceRecord>>({});
  const [rtdbContacts, setRtdbContacts] = useState<Contact[]>([]);
  const [rtdbConversations, setRtdbConversations] = useState<Conversation[]>([]);
  const [rtdbMessages, setRtdbMessages] = useState<Message[]>([]);
  const [rtdbCallLogs, setRtdbCallLogs] = useState<CallLog[]>([]);

  // Shared RBAC Workspace & Team Management State (Express backend)
  const [employees, setEmployees] = useState<EmployeeRecord[]>([]);
  const [connectedAppNames, setConnectedAppNames] = useState<string[]>([]);
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    try {
      return localStorage.getItem('voxcloud_theme') === 'light' ? 'light' : 'dark';
    } catch {
      return 'dark';
    }
  });

  useEffect(() => {
    const isDark = theme === 'dark';
    document.documentElement.classList.toggle('dark', isDark);
    try {
      localStorage.setItem('voxcloud_theme', theme);
    } catch {
      // Ignore storage errors
    }
  }, [theme]);
  const [employeesLoading, setEmployeesLoading] = useState(false);
  const [activityLogs, setActivityLogs] = useState<ActivityLog[]>([]);
  const [serverAgents, setServerAgents] = useState<AgentProfile[]>([]);
  const [serverContacts, setServerContacts] = useState<Contact[]>([]);
  const [serverConversations, setServerConversations] = useState<Conversation[]>([]);
  const [serverMessages, setServerMessages] = useState<Message[]>([]);
  const [serverCallLogs, setServerCallLogs] = useState<CallLog[]>([]);
  const [serverTemplates, setServerTemplates] = useState<MessageTemplate[]>([]);
  const [serverTombstones, setServerTombstones] = useState<ClientTombstones>(EMPTY_TOMBSTONES);
  const [localTombstones, setLocalTombstones] = useState<ClientTombstones>(() =>
    loadPersistedTombstones()
  );
  const [serverStateHydrated, setServerStateHydrated] = useState(false);

  const [selectedConversationId, setSelectedConversationId] = useState<string | null>(null);
  const [incomingCallOffer, setIncomingCallOffer] = useState<IncomingCallOffer | null>(null);
  const [incomingCallAnswer, setIncomingCallAnswer] = useState<{
    callId: string;
    sdpAnswer: string;
  } | null>(null);
  const [terminatedCallId, setTerminatedCallId] = useState<string | null>(null);
  const [callStatusEvent, setCallStatusEvent] = useState<{
    callId: string;
    status: string;
    errorMessage?: string;
  } | null>(null);
  const [outboundCallRequest, setOutboundCallRequest] = useState<{
    phone: string;
    name: string;
    contactId?: string;
  } | null>(null);
  const processedCallSignalsRef = useRef<Set<string>>(new Set());
  const [toast, setToast] = useState<{
    message: string;
    tone: 'info' | 'success' | 'error';
  } | null>(null);

  const contactsRef = useRef<Contact[]>([]);
  const conversationsRef = useRef<Conversation[]>([]);
  const messagesRef = useRef<Message[]>([]);
  const rawContactsRef = useRef<Contact[]>([]);
  const rawConversationsRef = useRef<Conversation[]>([]);
  const rawMessagesRef = useRef<Message[]>([]);
  const templatesRef = useRef<MessageTemplate[]>([]);
  const agentsRef = useRef<AgentProfile[]>([]);
  const settingsRef = useRef<WorkspaceSettings | null>(null);
  const activeFlowRef = useRef<IvrFlow | null>(null);
  const roundRobinCursorRef = useRef<number>(0);
  const autoTemplateSyncedRef = useRef<boolean>(false);
  const processedWaMessageIdsRef = useRef<Set<string>>(new Set());
  const processedRtdbQueueIdsRef = useRef<Set<string>>(new Set());
  const webhookEventChainRef = useRef<Promise<void>>(Promise.resolve());
  const lastKnownServerUpdatedAtRef = useRef<number>(0);
  const refreshSeqRef = useRef<number>(0);
  const pulsePollInFlightRef = useRef<boolean>(false);
  const tombstonesRef = useRef<ClientTombstones>(loadPersistedTombstones());
  const sweptFirestoreIdsRef = useRef<Set<string>>(new Set());

  const effectiveTombstones = useMemo<ClientTombstones>(
    () => ({
      contactIds: mergeClientTombstoneMap(serverTombstones.contactIds, localTombstones.contactIds),
      contactPhones: mergeClientTombstoneMap(
        serverTombstones.contactPhones,
        localTombstones.contactPhones
      ),
      conversationIds: mergeClientTombstoneMap(
        serverTombstones.conversationIds,
        localTombstones.conversationIds
      ),
      conversationPhones: mergeClientTombstoneMap(
        serverTombstones.conversationPhones,
        localTombstones.conversationPhones
      ),
    }),
    [serverTombstones, localTombstones]
  );

  useEffect(() => {
    tombstonesRef.current = effectiveTombstones;
  }, [effectiveTombstones]);

  const recordLocalTombstones = useCallback(
    (params: {
      contactIds?: string[];
      contactPhones?: string[];
      conversationIds?: string[];
      conversationPhones?: string[];
      deletedAt?: number;
    }) => {
      const ts = params.deletedAt || Date.now();
      setLocalTombstones((prev) => {
        const next: ClientTombstones = {
          contactIds: { ...prev.contactIds },
          contactPhones: { ...prev.contactPhones },
          conversationIds: { ...prev.conversationIds },
          conversationPhones: { ...prev.conversationPhones },
        };
        for (const id of params.contactIds || []) {
          if (id) next.contactIds[id] = Math.max(next.contactIds[id] || 0, ts);
        }
        for (const phone of params.contactPhones || []) {
          const digits = normalizePhoneDigitsClient(phone);
          if (digits) next.contactPhones[digits] = Math.max(next.contactPhones[digits] || 0, ts);
        }
        for (const id of params.conversationIds || []) {
          if (id) next.conversationIds[id] = Math.max(next.conversationIds[id] || 0, ts);
        }
        for (const phone of params.conversationPhones || []) {
          const digits = normalizePhoneDigitsClient(phone);
          if (digits) {
            next.conversationPhones[digits] = Math.max(next.conversationPhones[digits] || 0, ts);
          }
        }
        savePersistedTombstones(next);
        tombstonesRef.current = {
          contactIds: mergeClientTombstoneMap(serverTombstones.contactIds, next.contactIds),
          contactPhones: mergeClientTombstoneMap(serverTombstones.contactPhones, next.contactPhones),
          conversationIds: mergeClientTombstoneMap(
            serverTombstones.conversationIds,
            next.conversationIds
          ),
          conversationPhones: mergeClientTombstoneMap(
            serverTombstones.conversationPhones,
            next.conversationPhones
          ),
        };
        return next;
      });
    },
    [serverTombstones]
  );

  const clearClientTombstones = useCallback(
    (params: {
      phone?: string;
      contactId?: string;
      conversationId?: string;
      clearContact?: boolean;
      clearConversation?: boolean;
      syncServer?: boolean;
    }) => {
      const digits = params.phone ? normalizePhoneDigitsClient(params.phone) : '';
      const clearContact = params.clearContact !== false;
      const clearConversation = params.clearConversation !== false;

      const stripFrom = (prev: ClientTombstones): ClientTombstones => {
        const next: ClientTombstones = {
          contactIds: { ...prev.contactIds },
          contactPhones: { ...prev.contactPhones },
          conversationIds: { ...prev.conversationIds },
          conversationPhones: { ...prev.conversationPhones },
        };
        if (clearContact) {
          if (params.contactId) delete next.contactIds[params.contactId];
          if (digits) {
            delete next.contactPhones[digits];
            for (const key of Object.keys(next.contactIds)) {
              if (key.includes(digits)) delete next.contactIds[key];
            }
          }
        }
        if (clearConversation) {
          if (params.conversationId) delete next.conversationIds[params.conversationId];
          if (digits) {
            delete next.conversationPhones[digits];
            for (const key of Object.keys(next.conversationIds)) {
              if (key.includes(digits)) delete next.conversationIds[key];
            }
          }
        }
        return next;
      };

      setLocalTombstones((prev) => {
        const next = stripFrom(prev);
        savePersistedTombstones(next);
        return next;
      });
      setServerTombstones(stripFrom);
      tombstonesRef.current = stripFrom(tombstonesRef.current);

      // Allow future deletions of recreated items to be swept again
      if (digits || params.contactId || params.conversationId) {
        for (const sweptKey of Array.from(sweptFirestoreIdsRef.current)) {
          if (
            (digits && sweptKey.includes(digits)) ||
            (params.contactId && sweptKey === `ct:${params.contactId}`) ||
            (params.conversationId && sweptKey === `conv:${params.conversationId}`)
          ) {
            sweptFirestoreIdsRef.current.delete(sweptKey);
          }
        }
      }

      if (params.syncServer) {
        void apiFetch('/api/workspace/tombstones/clear', {
          method: 'POST',
          body: JSON.stringify({
            phone: params.phone,
            contactId: params.contactId,
            conversationId: params.conversationId,
            clearContact,
            clearConversation,
          }),
        }).catch(() => undefined);
      }
    },
    []
  );

  const isAuthenticated = Boolean(user || employeeUser);
  const activeUserId = user?.uid || employeeUser?.uid || '';

  const wsRef = useRef<WebSocket | null>(null);
  const [wsConnected, setWsConnected] = useState(false);
  const meetingEventListenersRef = useRef<
    Set<(event: string, payload: Record<string, unknown>) => void>
  >(new Set());

  const sendWsMessage = useCallback((msg: Record<string, unknown>): boolean => {
    const sock = wsRef.current;
    if (!sock || sock.readyState !== WebSocket.OPEN) return false;
    try {
      sock.send(JSON.stringify(msg));
      return true;
    } catch {
      return false;
    }
  }, []);

  const subscribeMeetingEvents = useCallback(
    (handler: (event: string, payload: Record<string, unknown>) => void): (() => void) => {
      meetingEventListenersRef.current.add(handler);
      return () => {
        meetingEventListenersRef.current.delete(handler);
      };
    },
    []
  );

  const workspaceRtdbKey = useMemo(
    () => (user ? getWorkspaceRtdbKey(user.email, user.uid) : ''),
    [user]
  );

  const handleRtdbSyncState = useCallback((state: RtdbSyncState, errMsg?: string) => {
    setRtdbSyncState(state);
    setRtdbSyncError(errMsg || '');
  }, []);

  const settings = settingsList[0] || null;
  const activeFlow = flows[0] || null;

  useEffect(() => {
    activeFlowRef.current = activeFlow;
  }, [activeFlow]);

  const agentsWithLivePresence = useMemo(() => {
    const presenceByUid = new Map<string, RtdbPresenceRecord>();
    Object.values(rtdbPresenceMap).forEach((rec) => {
      if (rec && rec.uid) {
        presenceByUid.set(rec.uid, rec);
      }
    });
    return agents.map((agent) => {
      const live = presenceByUid.get(agent.uid);
      if (!live || !live.status) return agent;
      return { ...agent, status: live.status };
    });
  }, [agents, rtdbPresenceMap]);

  const isAdmin = useMemo(() => {
    if (employeeUser) return employeeUser.isAdmin;
    if (!user) return false;
    if (serverIsAdmin !== null) return serverIsAdmin;
    const localAgent = agents.find((a) => a.uid === user.uid);
    if (localAgent?.role === 'super_admin') return true;
    return (user.email || '').trim().toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase();
  }, [employeeUser, user, serverIsAdmin, agents]);

  const mergedAgents = useMemo(() => {
    if (!user && employeeUser) {
      return serverAgents;
    }
    const map = new Map<string, AgentProfile>();
    for (const a of agentsWithLivePresence) {
      map.set(a.uid, a);
    }
    for (const sa of serverAgents) {
      const existing = map.get(sa.uid);
      if (existing) {
        map.set(sa.uid, {
          ...existing,
          role: sa.role || existing.role,
          team: sa.team || existing.team,
          activeChatCount: Math.max(existing.activeChatCount || 0, sa.activeChatCount || 0),
          resolvedCount: Math.max(existing.resolvedCount || 0, sa.resolvedCount || 0),
          callsHandled: Math.max(existing.callsHandled || 0, sa.callsHandled || 0),
        });
      } else {
        map.set(sa.uid, sa);
      }
    }
    for (const emp of employees) {
      if (!emp.active) continue;
      if (!map.has(emp.uid)) {
        map.set(emp.uid, {
          uid: emp.uid,
          displayName: emp.displayName,
          role: emp.role,
          team: emp.team,
          status: emp.status,
          activeChatCount: emp.activeChatCount || 0,
          resolvedCount: emp.resolvedCount || 0,
          callsHandled: emp.callsHandled || 0,
          memberIds: [emp.uid],
        });
      }
    }
    return Array.from(map.values());
  }, [user, employeeUser, serverAgents, agentsWithLivePresence, employees]);

  const activePhoneNumberId = (metaServerStatus?.phoneNumberId || '').trim();
  const isPrimaryWhatsAppAccount = useMemo(() => {
    if (!activeWhatsAppAccountId || whatsappAccounts.length <= 1) return true;
    return whatsappAccounts[0]?.id === activeWhatsAppAccountId;
  }, [activeWhatsAppAccountId, whatsappAccounts]);

  const doesRecordMatchActiveAccount = useCallback(
    (_rec: { phoneNumberId?: string; whatsappAccountId?: string }): boolean => {
      // Never hide any chat, contact, message, or call log across phone numbers or restarts
      return true;
    },
    []
  );

  const mergedContacts = useMemo(() => {
    const map = new Map<string, Contact>();
    const phoneToId = new Map<string, string>();
    const upsertContact = (c: Contact) => {
      if (!c?.id) return;
      if (isContactTombstoned(c, effectiveTombstones)) return;
      const digits = normalizePhoneDigitsClient(c.phone);
      const existingId = map.has(c.id) ? c.id : digits ? phoneToId.get(digits) : undefined;
      if (!existingId) {
        map.set(c.id, { ...c, tags: Array.isArray(c.tags) ? c.tags : [] });
        if (digits) phoneToId.set(digits, c.id);
      } else {
        const existing = map.get(existingId)!;
        const mergedTags = Array.from(
          new Set([...(existing.tags || []), ...(Array.isArray(c.tags) ? c.tags : [])])
        ).slice(0, 15);
        map.set(existingId, {
          ...existing,
          name:
            existing.name && existing.name !== existing.phone
              ? existing.name
              : c.name || existing.name,
          company: existing.company || c.company,
          avatarUrl: existing.avatarUrl || c.avatarUrl,
          tags: mergedTags,
        });
      }
    };

    if (user) {
      for (const c of contacts) upsertContact(c);
      for (const rc of rtdbContacts) upsertContact(rc);
    }
    for (const sc of serverContacts) upsertContact(sc);
    return Array.from(map.values());
  }, [user, contacts, rtdbContacts, serverContacts, effectiveTombstones]);

  const mergedConversationBundle = useMemo(() => {
    const aliasMap = new Map<string, string>();
    const map = new Map<string, Conversation>();
    const phoneToCanonicalId = new Map<string, string>();

    const upsertConv = (conv: Conversation) => {
      if (!conv?.id) return;
      if (isConversationTombstoned(conv, effectiveTombstones)) return;
      const digits = normalizePhoneDigitsClient(conv.contactPhone);
      const canonicalId = map.has(conv.id)
        ? conv.id
        : digits
        ? phoneToCanonicalId.get(digits)
        : undefined;

      if (!canonicalId) {
        map.set(conv.id, conv);
        if (digits) phoneToCanonicalId.set(digits, conv.id);
      } else {
        if (conv.id !== canonicalId) {
          aliasMap.set(conv.id, canonicalId);
        }
        const existing = map.get(canonicalId)!;
        const useIncomingPreview = (conv.lastMessageAt || 0) >= (existing.lastMessageAt || 0);
        map.set(canonicalId, {
          ...existing,
          contactName:
            existing.contactName && existing.contactName !== existing.contactPhone
              ? existing.contactName
              : conv.contactName || existing.contactName,
          assignedAgentId: conv.assignedAgentId || existing.assignedAgentId,
          assignedAgentName: conv.assignedAgentName || existing.assignedAgentName,
          assignedTeam:
            (useIncomingPreview ? conv.assignedTeam : existing.assignedTeam) || existing.assignedTeam,
          status: (useIncomingPreview ? conv.status : existing.status) || existing.status,
          unreadCount: useIncomingPreview
            ? Math.max(existing.unreadCount || 0, conv.unreadCount || 0)
            : existing.unreadCount,
          lastMessagePreview: useIncomingPreview
            ? conv.lastMessagePreview
            : existing.lastMessagePreview,
          lastMessageAt: Math.max(existing.lastMessageAt || 0, conv.lastMessageAt || 0),
          lastInboundAt: Math.max(existing.lastInboundAt || 0, conv.lastInboundAt || 0),
        });
      }
    };

    if (user) {
      for (const c of conversations) upsertConv(c);
      for (const rc of rtdbConversations) upsertConv(rc);
    }
    for (const sc of serverConversations) upsertConv(sc);

    // Ensure any message whose conversationId doesn't have a conversation doc yet still creates a visible chat
    const allRawMessages = [...(user ? messages : []), ...(user ? rtdbMessages : []), ...serverMessages];
    for (const m of allRawMessages) {
      if (!m?.conversationId) continue;
      if (map.has(m.conversationId) || aliasMap.has(m.conversationId)) continue;
      const digitsMatch = m.conversationId.match(/(\d{7,16})/);
      const digits = digitsMatch ? normalizePhoneDigitsClient(digitsMatch[1]) : '';
      if (digits && phoneToCanonicalId.has(digits)) {
        aliasMap.set(m.conversationId, phoneToCanonicalId.get(digits)!);
        continue;
      }
      if (isMessageTombstoned(m, m.conversationId, effectiveTombstones)) continue;
      const formattedPhone = digits ? `+${digits}` : m.conversationId;
      const matchedContact = digits
        ? mergedContacts.find((ct) => normalizePhoneDigitsClient(ct.phone) === digits)
        : undefined;
      upsertConv({
        id: m.conversationId,
        ownerId: m.ownerId || user?.uid || employeeUser?.uid || 'workspace_admin',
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

    return {
      conversations: Array.from(map.values()),
      aliasMap,
      phoneToCanonicalId,
      validIds: new Set(map.keys()),
    };
  }, [
    user,
    employeeUser?.uid,
    conversations,
    rtdbConversations,
    serverConversations,
    messages,
    rtdbMessages,
    serverMessages,
    mergedContacts,
    effectiveTombstones,
  ]);

  const mergedConversations = mergedConversationBundle.conversations;

  const mergedMessages = useMemo(() => {
    const aliasMap = mergedConversationBundle.aliasMap;
    const phoneToCanonicalId = mergedConversationBundle.phoneToCanonicalId;

    const map = new Map<string, Message>();
    const waIdToKey = new Map<string, string>();
    const statusRank: Record<string, number> = {
      note: 0,
      received: 1,
      sent: 2,
      delivered: 3,
      read: 4,
      failed: 5,
    };

    const resolveCanonicalConvId = (rawConvId: string): string => {
      if (aliasMap.has(rawConvId)) return aliasMap.get(rawConvId)!;
      const digitsMatch = rawConvId.match(/(\d{7,16})/);
      if (digitsMatch) {
        const digits = normalizePhoneDigitsClient(digitsMatch[1]);
        const mapped = phoneToCanonicalId.get(digits);
        if (mapped) return mapped;
      }
      return rawConvId;
    };

    const upsertMessage = (m: Message) => {
      if (!m?.id || !m.conversationId) return;
      const canonicalConvId = resolveCanonicalConvId(m.conversationId);
      if (isMessageTombstoned(m, canonicalConvId, effectiveTombstones)) return;
      const normalized = canonicalConvId !== m.conversationId ? { ...m, conversationId: canonicalConvId } : m;
      const existingKey = map.has(normalized.id)
        ? normalized.id
        : normalized.waMessageId
        ? waIdToKey.get(normalized.waMessageId)
        : undefined;

      if (existingKey) {
        const existing = map.get(existingKey)!;
        const isPlaceholderText = (text: string) =>
          text.startsWith('Message sent from connected app') ||
          text.startsWith('External API ') ||
          text.includes('Meta status webhook does not include message text');
        const isExistingPlaceholder =
          existing.senderId === 'external_device' || isPlaceholderText(existing.body);
        const isIncomingPlaceholder =
          normalized.senderId === 'external_device' || isPlaceholderText(normalized.body);

        const bestStatus =
          (statusRank[normalized.status] || 0) > (statusRank[existing.status] || 0)
            ? normalized.status
            : existing.status;

        if (isExistingPlaceholder && !isIncomingPlaceholder) {
          map.set(existingKey, {
            ...existing,
            ...normalized,
            id: existing.id,
            status: bestStatus,
            errorMessage: normalized.errorMessage || existing.errorMessage,
          });
        } else {
          map.set(existingKey, {
            ...existing,
            status: bestStatus,
            errorMessage: normalized.errorMessage || existing.errorMessage,
            ...(!existing.interactiveData && normalized.interactiveData
              ? { interactiveData: normalized.interactiveData }
              : {}),
            ...(!existing.mediaUrl && normalized.mediaUrl
              ? { mediaUrl: normalized.mediaUrl, mediaName: normalized.mediaName }
              : {}),
          });
        }
        return;
      }

      map.set(normalized.id, normalized);
      if (normalized.waMessageId) waIdToKey.set(normalized.waMessageId, normalized.id);
    };

    if (user) {
      for (const m of messages) upsertMessage(m);
      for (const rm of rtdbMessages) upsertMessage(rm);
    }
    for (const sm of serverMessages) upsertMessage(sm);

    return Array.from(map.values());
  }, [
    user,
    messages,
    rtdbMessages,
    serverMessages,
    mergedConversationBundle.aliasMap,
    mergedConversationBundle.phoneToCanonicalId,
    effectiveTombstones,
  ]);

  const mergedCallLogs = useMemo(() => {
    if (!user && employeeUser) return serverCallLogs;
    const map = new Map<string, CallLog>();
    for (const cl of callLogs) {
      if (cl?.id) map.set(cl.id, cl);
    }
    for (const rcl of rtdbCallLogs) {
      if (rcl?.id && !map.has(rcl.id)) map.set(rcl.id, rcl);
    }
    for (const scl of serverCallLogs) {
      if (scl?.id && !map.has(scl.id)) {
        map.set(scl.id, scl);
      }
    }
    return Array.from(map.values());
  }, [user, employeeUser, callLogs, rtdbCallLogs, serverCallLogs]);

  const mergedTemplates = useMemo(() => {
    if (!user && employeeUser) return serverTemplates;
    return templates;
  }, [user, employeeUser, templates, serverTemplates]);

  useEffect(() => {
    contactsRef.current = mergedContacts;
  }, [mergedContacts]);

  useEffect(() => {
    conversationsRef.current = mergedConversations;
  }, [mergedConversations]);

  useEffect(() => {
    messagesRef.current = mergedMessages;
  }, [mergedMessages]);

  useEffect(() => {
    rawContactsRef.current = contacts;
  }, [contacts]);

  useEffect(() => {
    rawConversationsRef.current = conversations;
  }, [conversations]);

  useEffect(() => {
    rawMessagesRef.current = messages;
  }, [messages]);

  useEffect(() => {
    templatesRef.current = mergedTemplates;
  }, [mergedTemplates]);

  useEffect(() => {
    agentsRef.current = mergedAgents;
  }, [mergedAgents]);

  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  const showToast = useCallback(
    (message: string, tone: 'info' | 'success' | 'error' = 'info') => {
      setToast({ message, tone });
      window.setTimeout(() => {
        setToast((prev) => (prev?.message === message ? null : prev));
      }, 4200);
    },
    []
  );

  // 1. Firebase Auth state & Workspace Bootstrapping
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (nextUser) => {
      if (nextUser) {
        if (!isAllowedAdminEmail(nextUser.email)) {
          const blockedEmail = (nextUser.email || '').trim() || 'Unknown Google account';
          setUser(null);
          setUnauthorizedLoginEmail(blockedEmail);
          setBootstrapping(false);
          setAuthReady(true);
          try {
            await signOut(auth);
          } catch {
            // Ignore sign-out cleanup errors
          }
          return;
        }

        setUnauthorizedLoginEmail(null);
        setUser(nextUser);
        setBootstrapping(true);
        try {
          await ensureWorkspaceBootstrapped(nextUser);
        } catch (err) {
          console.error('Bootstrap error:', err);
        } finally {
          setBootstrapping(false);
          setAuthReady(true);
        }
      } else {
        setUser(null);
        setBootstrapping(false);
        setAuthReady(true);
      }
    });
    return () => unsubscribe();
  }, []);

  // 2. Real-time Firestore Subscriptions (only when authenticated)
  useEffect(() => {
    if (!user || bootstrapping) return;
    const uid = user.uid;

    const unsubs: Array<() => void> = [];

    const isBootstrappedGoogleAdmin = isAllowedAdminEmail(user.email);
    const bindCollection = <T,>(
      colName: string,
      setter: React.Dispatch<React.SetStateAction<T[]>>
    ) => {
      // Bootstrapped admin reads the full collection so no chat/contact/message is hidden by mismatched memberIds
      const q = isBootstrappedGoogleAdmin
        ? query(collection(db, colName))
        : query(collection(db, colName), where('memberIds', 'array-contains', uid));
      const unsub = onSnapshot(
        q,
        (snap) => {
          const rows = snap.docs.map((d) => ({ ...(d.data() as T) }));
          setter(rows);
        },
        (err) => {
          handleFirestoreError(err, OperationType.LIST, colName);
        }
      );
      unsubs.push(unsub);
    };

    bindCollection<AgentProfile>('users', setAgents);
    bindCollection<Contact>('contacts', setContacts);
    bindCollection<Conversation>('conversations', setConversations);
    bindCollection<Message>('messages', setMessages);
    bindCollection<CallLog>('call_logs', setCallLogs);
    bindCollection<MessageTemplate>('templates', setTemplates);
    bindCollection<BroadcastCampaign>('campaigns', setCampaigns);
    bindCollection<IvrFlow>('flows', setFlows);
    bindCollection<WorkspaceSettings>('settings', setSettingsList);

    return () => {
      unsubs.forEach((fn) => fn());
    };
  }, [user, bootstrapping]);

  // Select first conversation automatically once loaded, or clear when deleted
  useEffect(() => {
    if (mergedConversations.length === 0) {
      if (selectedConversationId !== null) {
        setSelectedConversationId(null);
      }
      return;
    }
    if (
      !selectedConversationId ||
      !mergedConversations.some((c) => c.id === selectedConversationId)
    ) {
      const sorted = [...mergedConversations].sort((a, b) => b.lastMessageAt - a.lastMessageAt);
      setSelectedConversationId(sorted[0].id);
    }
  }, [mergedConversations, selectedConversationId]);

  // Keep Employees on permitted tabs only
  useEffect(() => {
    if (!isAdmin && activeTab !== 'inbox' && activeTab !== 'calls' && activeTab !== 'meetings') {
      setActiveTab('inbox');
    }
  }, [isAdmin, activeTab]);

  // Refresh Shared RBAC Workspace State & Employees Directory from Express Server
  const refreshTeamData = useCallback(
    async (silent = false): Promise<void> => {
      if (!user && !employeeUser) return;
      const seq = ++refreshSeqRef.current;
      if (!silent) {
        setEmployeesLoading(true);
      }
      try {
        const wsState = await apiFetch<{
          ok: boolean;
          isAdmin: boolean;
          connectedAppNames?: string[];
          agents: AgentProfile[];
          contacts: Contact[];
          conversations: Conversation[];
          messages: Message[];
          callLogs: CallLog[];
          templates: MessageTemplate[];
          flows: IvrFlow[];
          activityLogs: ActivityLog[];
          tombstones?: Partial<ClientTombstones>;
          updatedAt?: number;
        }>('/api/workspace/state');

        if (seq !== refreshSeqRef.current) return;

        if (typeof wsState.updatedAt === 'number' && wsState.updatedAt > 0) {
          lastKnownServerUpdatedAtRef.current = Math.max(
            lastKnownServerUpdatedAtRef.current,
            wsState.updatedAt
          );
        }

        if (wsState.tombstones && typeof wsState.tombstones === 'object') {
          setServerTombstones({
            contactIds: mergeClientTombstoneMap(wsState.tombstones.contactIds),
            contactPhones: mergeClientTombstoneMap(wsState.tombstones.contactPhones),
            conversationIds: mergeClientTombstoneMap(wsState.tombstones.conversationIds),
            conversationPhones: mergeClientTombstoneMap(wsState.tombstones.conversationPhones),
          });
        }

        setServerIsAdmin(Boolean(wsState.isAdmin));
        if (Array.isArray(wsState.connectedAppNames)) {
          setConnectedAppNames(wsState.connectedAppNames);
        }
        setServerAgents(Array.isArray(wsState.agents) ? wsState.agents : []);
        setServerContacts(Array.isArray(wsState.contacts) ? wsState.contacts : []);
        setServerConversations(Array.isArray(wsState.conversations) ? wsState.conversations : []);
        setServerMessages(Array.isArray(wsState.messages) ? wsState.messages : []);
        setServerCallLogs(Array.isArray(wsState.callLogs) ? wsState.callLogs : []);
        setServerTemplates(Array.isArray(wsState.templates) ? wsState.templates : []);
        setActivityLogs(Array.isArray(wsState.activityLogs) ? wsState.activityLogs : []);
        setServerStateHydrated(true);

        if (wsState.isAdmin) {
          const empRes = await apiFetch<{ ok: boolean; employees: EmployeeRecord[] }>(
            '/api/employees'
          );
          if (seq === refreshSeqRef.current) {
            setEmployees(Array.isArray(empRes.employees) ? empRes.employees : []);
          }
        } else {
          setEmployees([]);
        }
      } catch (err) {
        console.warn('Workspace state refresh warning:', err);
      } finally {
        if (!silent && seq === refreshSeqRef.current) {
          setEmployeesLoading(false);
        }
      }
    },
    [user, employeeUser]
  );

  useEffect(() => {
    if (!isAuthenticated || bootstrapping) return;
    void refreshMetaAccounts();
    void refreshTeamData();
    const autoSyncInterval = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void refreshTeamData(true);
        void refreshMetaAccounts();
      }
    }, 4000);
    return () => window.clearInterval(autoSyncInterval);
  }, [isAuthenticated, bootstrapping, refreshTeamData, refreshMetaAccounts]);

  // Passive cross-device Firestore sweeper: permanently delete any stale Firestore docs
  // that have been tombstoned locally or on another device/instance.
  useEffect(() => {
    if (!user || bootstrapping || !isAdmin || !serverStateHydrated) return;
    const staleContactIds = contacts
      .filter((c) => isContactTombstoned(c, effectiveTombstones) && !sweptFirestoreIdsRef.current.has(`ct:${c.id}`))
      .map((c) => c.id);
    const staleConvIds = conversations
      .filter((c) => isConversationTombstoned(c, effectiveTombstones) && !sweptFirestoreIdsRef.current.has(`conv:${c.id}`))
      .map((c) => c.id);
    const staleMsgIds = messages
      .filter((m) => isMessageTombstoned(m, m.conversationId, effectiveTombstones) && !sweptFirestoreIdsRef.current.has(`msg:${m.id}`))
      .map((m) => m.id);

    if (staleContactIds.length === 0 && staleConvIds.length === 0 && staleMsgIds.length === 0) {
      return;
    }

    staleContactIds.forEach((id) => sweptFirestoreIdsRef.current.add(`ct:${id}`));
    staleConvIds.forEach((id) => sweptFirestoreIdsRef.current.add(`conv:${id}`));
    staleMsgIds.forEach((id) => sweptFirestoreIdsRef.current.add(`msg:${id}`));

    void Promise.allSettled([
      ...staleMsgIds.map((id) => deleteDoc(doc(db, 'messages', id))),
      ...staleConvIds.map((id) => deleteDoc(doc(db, 'conversations', id))),
      ...staleContactIds.map((id) => deleteDoc(doc(db, 'contacts', id))),
    ]);
  }, [user, bootstrapping, isAdmin, serverStateHydrated, contacts, conversations, messages, effectiveTombstones]);

  // Sync Admin Firestore workspace snapshot into Express shared RBAC store so employees see assigned chats
  useEffect(() => {
    if (!user || bootstrapping || !isAdmin || !serverStateHydrated) return;
    const timer = window.setTimeout(() => {
      const localAgent = agents.find((a) => a.uid === user.uid);
      const activeTs = tombstonesRef.current;
      const syncContacts = contacts.filter((c) => !isContactTombstoned(c, activeTs));
      const syncConversations = conversations.filter((c) => !isConversationTombstoned(c, activeTs));
      const syncMessages = messages.filter(
        (m) => !isMessageTombstoned(m, m.conversationId, activeTs)
      );
      void apiFetch('/api/workspace/sync', {
        method: 'POST',
        body: JSON.stringify({
          adminProfile: {
            uid: user.uid,
            displayName: localAgent?.displayName || user.displayName || 'Workspace Admin',
            email: user.email || '',
            avatarUrl: localAgent?.avatarUrl || user.photoURL || undefined,
            team: localAgent?.team || 'Sales',
            status: localAgent?.status || 'online',
          },
          contacts: syncContacts,
          conversations: syncConversations,
          messages: syncMessages,
          callLogs,
          templates,
          flows,
        }),
      }).catch(() => undefined);
    }, 600);
    return () => window.clearTimeout(timer);
  }, [user, bootstrapping, isAdmin, serverStateHydrated, agents, contacts, conversations, messages, callLogs, templates, flows, effectiveTombstones]);

  // Sync active IVR Flow definition to Express backend webhook engine
  useEffect(() => {
    if (!user || !activeFlow) return;
    void apiFetch('/api/flows/sync', {
      method: 'POST',
      body: JSON.stringify({ flow: activeFlow }),
    }).catch(() => undefined);
  }, [user, activeFlow]);

  // Auto-load live Meta Cloud API status from Server Secrets (.env) on login
  const refreshMetaServerStatus = useCallback(async (): Promise<MetaServerStatus | null> => {
    try {
      const status = await apiFetch<MetaServerStatus>('/api/meta/config');
      setMetaServerStatus(status);
      return status;
    } catch {
      return null;
    }
  }, []);

  useEffect(() => {
    if (!isAuthenticated || bootstrapping) return;
    void refreshMetaServerStatus();
  }, [isAuthenticated, bootstrapping, refreshMetaServerStatus]);

  // Keep the Express backend warm while the dashboard tab is active so cold-start
  // "Starting Server..." proxy pages do not interrupt message or call actions.
  useEffect(() => {
    if (!isAuthenticated) return;
    void pingBackendHealth();
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void pingBackendHealth();
      }
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [isAuthenticated]);

  // Keep Firestore workspace settings automatically synced with live Server Secrets
  useEffect(() => {
    if (!user || !settings || !metaServerStatus) return;

    const desiredStatus: WorkspaceSettings['connectionStatus'] =
      metaServerStatus.mode === 'live' ? 'connected' : 'simulator';
    const desiredPhoneId = metaServerStatus.phoneNumberId || '';
    const desiredWabaId = metaServerStatus.wabaId || '';
    const desiredDisplayPhone =
      metaServerStatus.mode === 'live'
        ? metaServerStatus.displayPhoneNumber ||
          (settings.displayPhoneNumber === '+91 98200 00100'
            ? ''
            : settings.displayPhoneNumber || '')
        : settings.displayPhoneNumber || '+91 98200 00100';
    const desiredVerifiedName =
      metaServerStatus.mode === 'live'
        ? metaServerStatus.verifiedName ||
          (settings.verifiedName === 'VoxCloud Sandbox Desk'
            ? 'Connected Business'
            : settings.verifiedName || 'Connected Business')
        : settings.verifiedName || 'VoxCloud Sandbox Desk';
    const desiredQuality: WorkspaceSettings['qualityRating'] =
      metaServerStatus.qualityRating === 'GREEN' ||
      metaServerStatus.qualityRating === 'YELLOW' ||
      metaServerStatus.qualityRating === 'RED'
        ? metaServerStatus.qualityRating
        : settings.qualityRating || 'UNKNOWN';

    const needsSync =
      settings.connectionStatus !== desiredStatus ||
      (settings.phoneNumberId || '') !== desiredPhoneId ||
      (settings.wabaId || '') !== desiredWabaId ||
      (settings.displayPhoneNumber || '') !== desiredDisplayPhone ||
      (settings.verifiedName || '') !== desiredVerifiedName ||
      settings.qualityRating !== desiredQuality;

    if (!needsSync) return;

    void updateDoc(
      doc(db, 'settings', settings.id),
      stripUndefined({
        connectionStatus: desiredStatus,
        phoneNumberId: desiredPhoneId,
        wabaId: desiredWabaId,
        displayPhoneNumber: desiredDisplayPhone,
        verifiedName: desiredVerifiedName,
        qualityRating: desiredQuality,
        updatedAt: serverTimestamp(),
      })
    ).catch((err) => {
      console.error('Auto-sync workspace settings failed:', err);
    });
  }, [user, settings, metaServerStatus]);

  const upsertSyncedTemplateToFirestore = useCallback(
    async (tpl: {
      metaTemplateId?: string;
      name: string;
      category: 'MARKETING' | 'UTILITY' | 'AUTHENTICATION';
      language: string;
      status: string;
      rejectedReason?: string;
      qualityScore?: string;
      headerFormat?: string;
      headerText?: string;
      bodyText: string;
      footerText?: string;
      buttons?: TemplateButton[];
      sampleValues?: string[];
      variableCount?: number;
    }): Promise<void> => {
      if (!user) return;
      const safeName = String(tpl.name || '').trim().slice(0, 128);
      if (!safeName) return;
      const safeLang = String(tpl.language || 'en_US').trim().slice(0, 16) || 'en_US';
      const safeBody = String(tpl.bodyText || '').trim().slice(0, 2048) || safeName;
      const safeCategory: 'MARKETING' | 'UTILITY' | 'AUTHENTICATION' =
        tpl.category === 'MARKETING' || tpl.category === 'AUTHENTICATION'
          ? tpl.category
          : 'UTILITY';
      const safeStatus = normalizeTemplateStatusClient(tpl.status);
      const safeQuality = normalizeQualityScoreClient(tpl.qualityScore);
      const safeHeaderFormat = normalizeHeaderFormatClient(
        tpl.headerFormat || (tpl.headerText ? 'TEXT' : 'NONE')
      );
      const safeHeaderText = tpl.headerText ? String(tpl.headerText).slice(0, 200) : undefined;
      const safeFooterText = tpl.footerText ? String(tpl.footerText).slice(0, 120) : undefined;
      const safeRejectedReason = tpl.rejectedReason
        ? String(tpl.rejectedReason).slice(0, 200)
        : '';
      const safeMetaId = tpl.metaTemplateId ? String(tpl.metaTemplateId).slice(0, 64) : undefined;
      const safeButtons = Array.isArray(tpl.buttons) ? tpl.buttons.slice(0, 5) : undefined;
      const safeSamples = Array.isArray(tpl.sampleValues)
        ? tpl.sampleValues.slice(0, 10).map((s) => String(s || '').slice(0, 120))
        : undefined;
      const safeVarCount = Math.max(0, Math.min(10, Number(tpl.variableCount || 0)));

      // Preserve existing matching doc ID if already stored for this name + language
      const matchedExisting = templatesRef.current.find(
        (existing) =>
          existing.name === safeName &&
          (existing.language || 'en_US') === safeLang &&
          !existing.id.startsWith('builtin_')
      );
      const id =
        matchedExisting?.id || safeId('tpl', `${safeName}_${safeLang}_${user.uid.slice(0, 6)}`);
      const tplRef = doc(db, 'templates', id);
      const existingSnap = await safeGetExistingDoc(tplRef);

      if (existingSnap) {
        await updateDoc(
          tplRef,
          stripUndefined({
            ...(safeMetaId ? { metaTemplateId: safeMetaId } : {}),
            category: safeCategory,
            status: safeStatus,
            rejectedReason: safeRejectedReason,
            qualityScore: safeQuality,
            headerFormat: safeHeaderFormat,
            bodyText: safeBody,
            ...(safeHeaderText ? { headerText: safeHeaderText } : {}),
            ...(safeFooterText ? { footerText: safeFooterText } : {}),
            ...(safeButtons ? { buttons: safeButtons } : {}),
            ...(safeSamples ? { sampleValues: safeSamples } : {}),
            variableCount: safeVarCount,
          })
        );
      } else {
        await setDoc(
          tplRef,
          stripUndefined({
            id,
            ownerId: user.uid,
            memberIds: [user.uid],
            ...(safeMetaId ? { metaTemplateId: safeMetaId } : {}),
            name: safeName,
            category: safeCategory,
            language: safeLang,
            status: safeStatus,
            ...(safeRejectedReason ? { rejectedReason: safeRejectedReason } : {}),
            qualityScore: safeQuality,
            headerFormat: safeHeaderFormat,
            bodyText: safeBody,
            ...(safeHeaderText ? { headerText: safeHeaderText } : {}),
            ...(safeFooterText ? { footerText: safeFooterText } : {}),
            ...(safeButtons ? { buttons: safeButtons } : {}),
            ...(safeSamples ? { sampleValues: safeSamples } : {}),
            variableCount: safeVarCount,
            createdAt: serverTimestamp(),
          })
        );
      }
    },
    [user]
  );

  // One-time silent auto-sync of real Meta WABA templates when live Secrets are active
  useEffect(() => {
    if (
      !user ||
      bootstrapping ||
      autoTemplateSyncedRef.current ||
      !metaServerStatus ||
      metaServerStatus.mode !== 'live' ||
      !metaServerStatus.wabaId
    ) {
      return;
    }
    autoTemplateSyncedRef.current = true;
    void apiFetch<{
      mode: string;
      templates: Array<{
        metaTemplateId?: string;
        name: string;
        category: 'MARKETING' | 'UTILITY' | 'AUTHENTICATION';
        language: string;
        status: string;
        rejectedReason?: string;
        qualityScore?: string;
        headerFormat?: string;
        headerText?: string;
        bodyText: string;
        footerText?: string;
        buttons?: TemplateButton[];
        sampleValues?: string[];
        variableCount: number;
      }>;
    }>('/api/whatsapp/templates/sync')
      .then(async (res) => {
        if (res.mode !== 'live' || !Array.isArray(res.templates)) return;
        const liveKeys = new Set(
          res.templates.map((t) => `${t.name}::${t.language || 'en_US'}`)
        );
        for (const tpl of res.templates) {
          await upsertSyncedTemplateToFirestore(tpl);
        }
        // Remove stale templates cached from a different/previous Meta WABA
        if (liveKeys.size > 0) {
          for (const existing of templatesRef.current) {
            const key = `${existing.name}::${existing.language || 'en_US'}`;
            if (!liveKeys.has(key) && !existing.id.startsWith('builtin_')) {
              await deleteDoc(doc(db, 'templates', existing.id)).catch(() => undefined);
            }
          }
        }
      })
      .catch(() => {
        // Non-blocking background sync; user can also trigger manual sync anytime
      });
  }, [user, bootstrapping, metaServerStatus, upsertSyncedTemplateToFirestore]);

  const pickRoundRobinAgent = useCallback((teamFilter?: string): AgentProfile | null => {
    const pool = agentsRef.current.filter(
      (a) => a.status === 'online' && (!teamFilter || a.team === teamFilter)
    );
    const candidates =
      pool.length > 0 ? pool : agentsRef.current.filter((a) => a.status === 'online');
    if (candidates.length === 0) return null;
    const idx = roundRobinCursorRef.current % candidates.length;
    roundRobinCursorRef.current += 1;
    return candidates[idx];
  }, []);

  // Ensure Contact & Conversation exist in Firestore for an inbound webhook phone number
  const ensureConversationForPhone = useCallback(
    async (
      phone: string,
      displayName: string,
      preview: string,
      isInbound: boolean,
      routeToTeam?: 'Sales' | 'Support' | 'General',
      preferredConvId?: string,
      preferredContactId?: string
    ): Promise<Conversation | null> => {
      if (!user) return null;
      const normalized = normalizePhoneDigitsClient(phone);
      if (normalized.length < 6) return null;

      const formattedPhone = (phone.startsWith('+') ? phone : `+${normalized}`).slice(0, 24);
      const safeName = (displayName || formattedPhone || 'WhatsApp User').trim().slice(0, 120) || 'WhatsApp User';
      const safePreview = (preview || 'New message').slice(0, 480);
      const now = Date.now();
      const safeRouteTeam = normalizeTeam(routeToTeam);

      const scopedPhoneNumberId = activePhoneNumberIdRef.current || undefined;
      const scopedWhatsAppAccountId = activeWhatsAppAccountIdRef.current || undefined;
      const scopeSuffix = scopedPhoneNumberId
        ? scopedPhoneNumberId.replace(/[^a-zA-Z0-9]/g, '').slice(-8)
        : '';

      const existingContact =
        contactsRef.current.find((c) => normalizePhoneDigitsClient(c.phone) === normalized) ||
        rawContactsRef.current.find(
          (c) =>
            normalizePhoneDigitsClient(c.phone) === normalized &&
            (!scopedPhoneNumberId || !c.phoneNumberId || c.phoneNumberId === scopedPhoneNumberId)
        );

      let contactId =
        existingContact?.id ||
        preferredContactId ||
        safeId('ct', scopeSuffix ? `${normalized}_${scopeSuffix}` : normalized);
      const contactRef = doc(db, 'contacts', contactId);
      const existingContactSnap = await safeGetExistingDoc(contactRef);
      if (!existingContactSnap) {
        try {
          await setDoc(
            contactRef,
            stripUndefined({
              id: contactId,
              ownerId: user.uid,
              memberIds: [user.uid],
              ...(scopedPhoneNumberId ? { phoneNumberId: scopedPhoneNumberId } : {}),
              ...(scopedWhatsAppAccountId ? { whatsappAccountId: scopedWhatsAppAccountId } : {}),
              phone: formattedPhone,
              name: safeName,
              tags: ['Inbound WhatsApp'],
              leadStage: 'New',
              callPermissionStatus: 'none',
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            })
          );
        } catch {
          // Fallback to user-scoped contact ID if canonical ID was rejected by rules
          const fallbackContactId = safeId('ct', `${normalized}_${user.uid.slice(0, 6)}`);
          contactId = fallbackContactId;
          const fallbackRef = doc(db, 'contacts', fallbackContactId);
          const fallbackSnap = await safeGetExistingDoc(fallbackRef);
          if (!fallbackSnap) {
            await setDoc(
              fallbackRef,
              stripUndefined({
                id: fallbackContactId,
                ownerId: user.uid,
                memberIds: [user.uid],
                ...(scopedPhoneNumberId ? { phoneNumberId: scopedPhoneNumberId } : {}),
                ...(scopedWhatsAppAccountId ? { whatsappAccountId: scopedWhatsAppAccountId } : {}),
                phone: formattedPhone,
                name: safeName,
                tags: ['Inbound WhatsApp'],
                leadStage: 'New',
                callPermissionStatus: 'none',
                createdAt: serverTimestamp(),
                updatedAt: serverTimestamp(),
              })
            );
          }
        }
      }

      const existingConv =
        conversationsRef.current.find(
          (c) =>
            (preferredConvId && c.id === preferredConvId) ||
            c.contactId === contactId ||
            normalizePhoneDigitsClient(c.contactPhone) === normalized
        ) ||
        rawConversationsRef.current.find(
          (c) =>
            ((preferredConvId && c.id === preferredConvId) ||
              c.contactId === contactId ||
              normalizePhoneDigitsClient(c.contactPhone) === normalized) &&
            (!scopedPhoneNumberId || !c.phoneNumberId || c.phoneNumberId === scopedPhoneNumberId)
        );

      let targetConvId =
        existingConv?.id ||
        preferredConvId ||
        safeId('conv', scopeSuffix ? `${normalized}_${scopeSuffix}` : normalized);
      let targetConvRef = doc(db, 'conversations', targetConvId);
      const existingConvSnap = await safeGetExistingDoc(targetConvRef);

      if (existingConvSnap) {
        const snapData = existingConvSnap.data() as Conversation;
        const currentUnread = existingConv?.unreadCount ?? Number(snapData?.unreadCount || 0);
        const patch: Record<string, unknown> = {
          lastMessagePreview: safePreview,
          lastMessageAt: now,
          updatedAt: serverTimestamp(),
        };
        if (isInbound) {
          patch.lastInboundAt = now;
          patch.status = 'open';
          patch.unreadCount = currentUnread + 1;
        }
        if (safeRouteTeam) {
          patch.assignedTeam = safeRouteTeam;
          const nextAgent = pickRoundRobinAgent(safeRouteTeam);
          if (nextAgent) {
            patch.assignedAgentId = nextAgent.uid;
            patch.assignedAgentName = nextAgent.displayName;
          }
        }
        await updateDoc(targetConvRef, stripUndefined(patch));
        return existingConv || snapData;
      }

      const shouldAutoAssign = settingsRef.current?.roundRobinEnabled ?? true;
      const rrAgent =
        existingConv?.assignedAgentId
          ? agentsRef.current.find((a) => a.uid === existingConv.assignedAgentId) || null
          : shouldAutoAssign
          ? pickRoundRobinAgent(safeRouteTeam)
          : null;

      const buildConvPayload = (convIdVal: string): Conversation => ({
        id: convIdVal,
        ownerId: user.uid,
        memberIds: [user.uid],
        ...(scopedPhoneNumberId ? { phoneNumberId: scopedPhoneNumberId } : {}),
        ...(scopedWhatsAppAccountId ? { whatsappAccountId: scopedWhatsAppAccountId } : {}),
        contactId,
        contactPhone: formattedPhone,
        contactName: safeName,
        assignedAgentId: existingConv?.assignedAgentId || rrAgent?.uid || '',
        assignedAgentName: existingConv?.assignedAgentName || rrAgent?.displayName || '',
        assignedTeam: safeRouteTeam || existingConv?.assignedTeam || normalizeTeam(rrAgent?.team) || 'General',
        status: 'open',
        unreadCount: isInbound ? Math.max(1, existingConv?.unreadCount || 1) : 0,
        lastMessagePreview: safePreview,
        lastMessageAt: now,
        lastInboundAt: now,
      });

      const newConv = buildConvPayload(targetConvId);
      try {
        await setDoc(
          targetConvRef,
          stripUndefined({
            ...newConv,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          })
        );
        return newConv;
      } catch {
        targetConvId = safeId('conv', `${normalized}_${user.uid.slice(0, 6)}`);
        targetConvRef = doc(db, 'conversations', targetConvId);
        const fallbackConv = buildConvPayload(targetConvId);
        await setDoc(
          targetConvRef,
          stripUndefined({
            ...fallbackConv,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          })
        );
        return fallbackConv;
      }
    },
    [user, pickRoundRobinAgent]
  );

  // Unified handler for live WebSocket + Firebase RTDB offline webhook queue replay
  const processInboundWebhookEvent = useCallback(
    async (eventName: string, payload: Record<string, unknown>): Promise<void> => {
      if (!user) return;
      if (eventName !== 'webhook:template_status' && !doesEventMatchActivePhone(payload)) {
        return;
      }
      const eventPhoneNumberId =
        (typeof payload.phoneNumberId === 'string' && payload.phoneNumberId.trim()) ||
        activePhoneNumberIdRef.current ||
        undefined;
      const eventWhatsAppAccountId =
        (typeof payload.whatsappAccountId === 'string' && payload.whatsappAccountId.trim()) ||
        activeWhatsAppAccountIdRef.current ||
        undefined;

      if (eventName === 'webhook:message') {
        const fromPhone = String(payload.fromPhone || '').trim();
        const normalizedDigits = normalizePhoneDigitsClient(fromPhone);
        if (normalizedDigits.length < 6) return;

        const formattedPhone = (fromPhone.startsWith('+') ? fromPhone : `+${normalizedDigits}`).slice(0, 24);
        const contactName = (String(payload.contactName || formattedPhone).trim() || 'WhatsApp User').slice(0, 120);
        const body = String(payload.body || '').slice(0, 4000);
        const rawWaId = payload.waMessageId;
        const waMessageId =
          typeof rawWaId === 'string' && rawWaId.trim().length > 0
            ? rawWaId.trim().slice(0, 200)
            : null;
        const timestamp = Number(payload.timestamp || Date.now());
        const msgId = safeId('msg', waMessageId || `in_${timestamp}`);

        const payloadConvIdEarly = typeof payload.conversationId === 'string' ? payload.conversationId.trim() : '';
        const activeTs = tombstonesRef.current;
        const convDeletedAt = Math.max(
          activeTs.conversationPhones[normalizedDigits] || 0,
          payloadConvIdEarly ? activeTs.conversationIds[payloadConvIdEarly] || 0 : 0
        );
        if (convDeletedAt > 0 && timestamp <= convDeletedAt + 2000) {
          // Ignore stale replayed webhook events predating deletion
          return;
        }
        if (convDeletedAt > 0 && timestamp > convDeletedAt + 2000) {
          clearClientTombstones({ phone: formattedPhone, conversationId: payloadConvIdEarly || undefined });
        }

        playNotificationSound();

        const dedupeKey = waMessageId || msgId;
        if (
          processedWaMessageIdsRef.current.has(dedupeKey) ||
          messagesRef.current.some((m) => m.id === msgId || (waMessageId && m.waMessageId === waMessageId))
        ) {
          return;
        }
        processedWaMessageIdsRef.current.add(dedupeKey);

        const payloadConvId = typeof payload.conversationId === 'string' ? payload.conversationId.trim() : '';
        const payloadContactId = typeof payload.contactId === 'string' ? payload.contactId.trim() : '';
        const matchedExistingConv = conversationsRef.current.find(
          (c) =>
            (payloadConvId && c.id === payloadConvId) ||
            normalizePhoneDigitsClient(c.contactPhone) === normalizedDigits
        );
        const matchedExistingContact = contactsRef.current.find(
          (c) =>
            (payloadContactId && c.id === payloadContactId) ||
            normalizePhoneDigitsClient(c.phone) === normalizedDigits
        );

        const immediateContactId =
          matchedExistingContact?.id || payloadContactId || safeId('ct', `${normalizedDigits}_${user.uid.slice(0, 6)}`);
        const immediateConvId =
          matchedExistingConv?.id || payloadConvId || safeId('conv', `${normalizedDigits}_${user.uid.slice(0, 6)}`);

        const mediaUrl = payload.mediaUrl ? String(payload.mediaUrl).slice(0, 1024) : '';
        const mediaName = payload.mediaName ? String(payload.mediaName).slice(0, 200) : '';
        const normalizedType = normalizeFirestoreMessageType(payload.type);

        // 1. Instant 0ms optimistic UI update BEFORE any Firestore await
        const optimisticContact: Contact = matchedExistingContact || {
          id: immediateContactId,
          ownerId: user.uid,
          memberIds: [user.uid],
          ...(eventPhoneNumberId ? { phoneNumberId: eventPhoneNumberId } : {}),
          ...(eventWhatsAppAccountId ? { whatsappAccountId: eventWhatsAppAccountId } : {}),
          phone: formattedPhone,
          name: contactName,
          tags: ['Inbound WhatsApp'],
          leadStage: 'New',
          callPermissionStatus: 'none',
        };

        const optimisticConv: Conversation = matchedExistingConv
          ? {
              ...matchedExistingConv,
              ...(eventPhoneNumberId ? { phoneNumberId: eventPhoneNumberId } : {}),
              ...(eventWhatsAppAccountId ? { whatsappAccountId: eventWhatsAppAccountId } : {}),
              contactName: matchedExistingConv.contactName || contactName,
              assignedAgentId:
                (typeof payload.assignedAgentId === 'string' && payload.assignedAgentId) ||
                matchedExistingConv.assignedAgentId,
              assignedAgentName:
                (typeof payload.assignedAgentName === 'string' && payload.assignedAgentName) ||
                matchedExistingConv.assignedAgentName,
              assignedTeam:
                normalizeTeam(payload.assignedTeam) || matchedExistingConv.assignedTeam,
              lastMessagePreview: body.slice(0, 480),
              lastMessageAt: timestamp,
              lastInboundAt: timestamp,
              unreadCount: (matchedExistingConv.unreadCount || 0) + 1,
              status: 'open',
            }
          : {
              id: immediateConvId,
              ownerId: user.uid,
              memberIds: [user.uid],
              ...(eventPhoneNumberId ? { phoneNumberId: eventPhoneNumberId } : {}),
              ...(eventWhatsAppAccountId ? { whatsappAccountId: eventWhatsAppAccountId } : {}),
              contactId: immediateContactId,
              contactPhone: formattedPhone,
              contactName,
              assignedAgentId: typeof payload.assignedAgentId === 'string' ? payload.assignedAgentId : '',
              assignedAgentName: typeof payload.assignedAgentName === 'string' ? payload.assignedAgentName : '',
              assignedTeam: normalizeTeam(payload.assignedTeam) || 'General',
              status: 'open',
              unreadCount: Math.max(1, Number(payload.unreadCount || 1)),
              lastMessagePreview: body.slice(0, 480),
              lastMessageAt: timestamp,
              lastInboundAt: timestamp,
            };

        const newInboundMsg: Message = {
          id: msgId,
          ownerId: user.uid,
          memberIds: [user.uid],
          ...(eventPhoneNumberId ? { phoneNumberId: eventPhoneNumberId } : {}),
          ...(eventWhatsAppAccountId ? { whatsappAccountId: eventWhatsAppAccountId } : {}),
          conversationId: immediateConvId,
          direction: 'inbound',
          type: normalizedType,
          body,
          ...(mediaUrl ? { mediaUrl } : {}),
          ...(mediaName ? { mediaName } : {}),
          ...(waMessageId ? { waMessageId } : {}),
          ...(payload.replyToBody || payload.selectedOptionTitle || payload.selectedOptionId
            ? {
                interactiveData: {
                  kind: 'button' as const,
                  ...(payload.selectedOptionId ? { selectedOptionId: String(payload.selectedOptionId) } : {}),
                  ...(payload.selectedOptionTitle ? { selectedOptionTitle: String(payload.selectedOptionTitle) } : {}),
                  ...(payload.replyToMessageId ? { replyToMessageId: String(payload.replyToMessageId) } : {}),
                  ...(payload.replyToBody ? { replyToBody: String(payload.replyToBody).slice(0, 300) } : {}),
                  ...(payload.replyToSender ? { replyToSender: String(payload.replyToSender).slice(0, 100) } : {}),
                },
              }
            : {}),
          status: 'received',
          senderId: immediateContactId.slice(0, 128),
          senderName: contactName,
          timestamp,
        };

        const upsertConvList = (prev: Conversation[]): Conversation[] => {
          const idx = prev.findIndex(
            (c) =>
              c.id === immediateConvId ||
              normalizePhoneDigitsClient(c.contactPhone) === normalizedDigits
          );
          if (idx >= 0) {
            return prev.map((c, i) => (i === idx ? { ...c, ...optimisticConv, id: c.id } : c));
          }
          return [optimisticConv, ...prev];
        };

        const upsertMsgList = (prev: Message[]): Message[] => {
          if (prev.some((m) => m.id === msgId || (waMessageId && m.waMessageId === waMessageId))) {
            return prev;
          }
          return [...prev, newInboundMsg];
        };

        setContacts((prev) =>
          prev.some((c) => c.id === optimisticContact.id || normalizePhoneDigitsClient(c.phone) === normalizedDigits)
            ? prev
            : [optimisticContact, ...prev]
        );
        setServerContacts((prev) =>
          prev.some((c) => c.id === optimisticContact.id || normalizePhoneDigitsClient(c.phone) === normalizedDigits)
            ? prev
            : [optimisticContact, ...prev]
        );
        setConversations(upsertConvList);
        setServerConversations(upsertConvList);
        setMessages(upsertMsgList);
        setServerMessages(upsertMsgList);

        // 2. Non-blocking Firestore persistence in background
        try {
          const msgRef = doc(db, 'messages', msgId);
          const existingMsgSnap = await safeGetExistingDoc(msgRef);
          if (!existingMsgSnap) {
            const conv = await ensureConversationForPhone(
              fromPhone,
              contactName,
              body,
              true,
              normalizeTeam(payload.assignedTeam),
              immediateConvId,
              immediateContactId
            );
            if (conv) {
              await setDoc(
                msgRef,
                stripUndefined({
                  id: msgId,
                  ownerId: user.uid,
                  memberIds: [user.uid],
                  ...(eventPhoneNumberId ? { phoneNumberId: eventPhoneNumberId } : {}),
                  ...(eventWhatsAppAccountId ? { whatsappAccountId: eventWhatsAppAccountId } : {}),
                  conversationId: conv.id,
                  direction: 'inbound',
                  type: normalizedType,
                  body,
                  ...(mediaUrl ? { mediaUrl } : {}),
                  ...(mediaName ? { mediaName } : {}),
                  ...(newInboundMsg.interactiveData ? { interactiveData: newInboundMsg.interactiveData } : {}),
                  ...(waMessageId ? { waMessageId } : {}),
                  status: 'received',
                  senderId: (conv.contactId || immediateContactId || 'customer').slice(0, 128),
                  senderName: contactName,
                  timestamp,
                  createdAt: serverTimestamp(),
                })
              );
            }
          }
        } catch (persistErr) {
          console.warn('Non-blocking Firestore inbound message persist failed:', persistErr);
        }
      } else if (eventName === 'webhook:bot_reply') {
        const toPhone = String(payload.toPhone || '').trim();
        const normalizedDigits = normalizePhoneDigitsClient(toPhone);
        if (normalizedDigits.length < 6) return;

        const formattedPhone = (toPhone.startsWith('+') ? toPhone : `+${normalizedDigits}`).slice(0, 24);
        const contactName = (String(payload.contactName || formattedPhone).trim() || 'WhatsApp User').slice(0, 120);
        const body = String(payload.body || '').slice(0, 4000);
        const rawWaId = payload.waMessageId;
        const waMessageId =
          typeof rawWaId === 'string' && rawWaId.trim().length > 0
            ? rawWaId.trim().slice(0, 200)
            : null;
        const timestamp = Number(payload.timestamp || Date.now());
        const msgId = safeId('msg', waMessageId || `out_${timestamp}`);

        const payloadConvIdEarly = typeof payload.conversationId === 'string' ? payload.conversationId.trim() : '';
        const activeTs = tombstonesRef.current;
        const convDeletedAt = Math.max(
          activeTs.conversationPhones[normalizedDigits] || 0,
          payloadConvIdEarly ? activeTs.conversationIds[payloadConvIdEarly] || 0 : 0
        );
        if (convDeletedAt > 0 && timestamp <= convDeletedAt + 2000) {
          return;
        }
        if (convDeletedAt > 0 && timestamp > convDeletedAt + 2000) {
          clearClientTombstones({ phone: formattedPhone, conversationId: payloadConvIdEarly || undefined });
        }

        const dedupeKey = waMessageId || msgId;
        if (
          processedWaMessageIdsRef.current.has(dedupeKey) ||
          messagesRef.current.some((m) => m.id === msgId || (waMessageId && m.waMessageId === waMessageId))
        ) {
          return;
        }
        processedWaMessageIdsRef.current.add(dedupeKey);

        const payloadConvId = typeof payload.conversationId === 'string' ? payload.conversationId.trim() : '';
        const payloadContactId = typeof payload.contactId === 'string' ? payload.contactId.trim() : '';
        const routeTeam = normalizeTeam(payload.routeToTeam) || normalizeTeam(payload.assignedTeam);

        const matchedExistingConv = conversationsRef.current.find(
          (c) =>
            (payloadConvId && c.id === payloadConvId) ||
            normalizePhoneDigitsClient(c.contactPhone) === normalizedDigits
        );
        const matchedExistingContact = contactsRef.current.find(
          (c) =>
            (payloadContactId && c.id === payloadContactId) ||
            normalizePhoneDigitsClient(c.phone) === normalizedDigits
        );

        const immediateContactId =
          matchedExistingContact?.id || payloadContactId || safeId('ct', `${normalizedDigits}_${user.uid.slice(0, 6)}`);
        const immediateConvId =
          matchedExistingConv?.id || payloadConvId || safeId('conv', `${normalizedDigits}_${user.uid.slice(0, 6)}`);

        const mediaUrl = payload.mediaUrl ? String(payload.mediaUrl).slice(0, 1024) : '';
        const mediaName = payload.mediaName ? String(payload.mediaName).slice(0, 200) : '';
        const senderName = (String(payload.senderName || 'IVR Automation Bot').trim() || 'IVR Automation Bot').slice(0, 120);
        const interactiveData =
          payload.interactiveData &&
          typeof payload.interactiveData === 'object' &&
          !Array.isArray(payload.interactiveData)
            ? (payload.interactiveData as Record<string, unknown>)
            : undefined;
        const normalizedType = normalizeFirestoreMessageType(payload.type);

        // 1. Instant 0ms optimistic UI update BEFORE any Firestore await
        const optimisticConv: Conversation = matchedExistingConv
          ? {
              ...matchedExistingConv,
              assignedTeam: routeTeam || matchedExistingConv.assignedTeam,
              assignedAgentId:
                (typeof payload.assignedAgentId === 'string' && payload.assignedAgentId) ||
                matchedExistingConv.assignedAgentId,
              assignedAgentName:
                (typeof payload.assignedAgentName === 'string' && payload.assignedAgentName) ||
                matchedExistingConv.assignedAgentName,
              lastMessagePreview: body.slice(0, 480),
              lastMessageAt: timestamp,
              status: 'open',
            }
          : {
              id: immediateConvId,
              ownerId: user.uid,
              memberIds: [user.uid],
              contactId: immediateContactId,
              contactPhone: formattedPhone,
              contactName,
              assignedAgentId: typeof payload.assignedAgentId === 'string' ? payload.assignedAgentId : '',
              assignedAgentName: typeof payload.assignedAgentName === 'string' ? payload.assignedAgentName : '',
              assignedTeam: routeTeam || 'General',
              status: 'open',
              unreadCount: 0,
              lastMessagePreview: body.slice(0, 480),
              lastMessageAt: timestamp,
              lastInboundAt: timestamp,
            };

        const newBotMsg: Message = {
          id: msgId,
          ownerId: user.uid,
          memberIds: [user.uid],
          ...(eventPhoneNumberId ? { phoneNumberId: eventPhoneNumberId } : {}),
          ...(eventWhatsAppAccountId ? { whatsappAccountId: eventWhatsAppAccountId } : {}),
          conversationId: immediateConvId,
          direction: 'outbound',
          type: normalizedType,
          body,
          ...(mediaUrl ? { mediaUrl } : {}),
          ...(mediaName ? { mediaName } : {}),
          ...(interactiveData ? { interactiveData: interactiveData as unknown as Message['interactiveData'] } : {}),
          ...(waMessageId ? { waMessageId } : {}),
          status: 'delivered',
          senderId: 'ivr_bot',
          senderName,
          timestamp,
        };

        const upsertConvList = (prev: Conversation[]): Conversation[] => {
          const idx = prev.findIndex(
            (c) =>
              c.id === immediateConvId ||
              normalizePhoneDigitsClient(c.contactPhone) === normalizedDigits
          );
          if (idx >= 0) {
            return prev.map((c, i) => (i === idx ? { ...c, ...optimisticConv, id: c.id } : c));
          }
          return [optimisticConv, ...prev];
        };

        const isPlaceholderBodyText = (text: string) =>
          text.startsWith('Message sent from connected app') ||
          text.startsWith('External API ') ||
          text.includes('Meta status webhook does not include message text');

        const upsertMsgList = (prev: Message[]): Message[] => {
          const existingIdx = prev.findIndex(
            (m) => m.id === msgId || (waMessageId && m.waMessageId === waMessageId)
          );
          if (existingIdx >= 0) {
            const existing = prev[existingIdx];
            const isExistingPlaceholder =
              existing.senderId === 'external_device' || isPlaceholderBodyText(existing.body);
            const isIncomingReal = !isPlaceholderBodyText(body);
            if (isExistingPlaceholder && isIncomingReal) {
              return prev.map((m, idx) =>
                idx === existingIdx
                  ? { ...m, ...newBotMsg, id: m.id, status: m.status || newBotMsg.status }
                  : m
              );
            }
            return prev;
          }
          return [...prev, newBotMsg];
        };

        setConversations(upsertConvList);
        setServerConversations(upsertConvList);
        setMessages(upsertMsgList);
        setServerMessages(upsertMsgList);

        // 2. Non-blocking Firestore persistence in background
        try {
          const isIncomingRealBody = Boolean(body.trim()) && !isPlaceholderBodyText(body);
          const matchedPlaceholder =
            isIncomingRealBody && waMessageId
              ? messagesRef.current.find(
                  (m) =>
                    m.waMessageId === waMessageId &&
                    (m.senderId === 'external_device' || isPlaceholderBodyText(m.body))
                )
              : undefined;

          const msgRef = doc(db, 'messages', matchedPlaceholder?.id || msgId);
          const existingMsgSnap = await safeGetExistingDoc(msgRef);
          if (!existingMsgSnap) {
            const conv = await ensureConversationForPhone(
              toPhone,
              contactName,
              body,
              false,
              routeTeam,
              immediateConvId,
              immediateContactId
            );
            if (conv) {
              await setDoc(
                msgRef,
                stripUndefined({
                  id: msgId,
                  ownerId: user.uid,
                  memberIds: [user.uid],
                  ...(eventPhoneNumberId ? { phoneNumberId: eventPhoneNumberId } : {}),
                  ...(eventWhatsAppAccountId ? { whatsappAccountId: eventWhatsAppAccountId } : {}),
                  conversationId: conv.id,
                  direction: 'outbound',
                  type: normalizedType,
                  body,
                  ...(mediaUrl ? { mediaUrl } : {}),
                  ...(mediaName ? { mediaName } : {}),
                  ...(interactiveData ? { interactiveData } : {}),
                  ...(waMessageId ? { waMessageId } : {}),
                  status: 'delivered',
                  senderId: 'ivr_bot',
                  senderName,
                  timestamp,
                  createdAt: serverTimestamp(),
                })
              );
            }
          } else if (isIncomingRealBody) {
            const existingData = existingMsgSnap.data() as Partial<Message> | undefined;
            const existingBody = String(existingData?.body || '');
            const isExistingPlaceholder =
              existingData?.senderId === 'external_device' || isPlaceholderBodyText(existingBody);
            if (isExistingPlaceholder) {
              await updateDoc(
                msgRef,
                stripUndefined({
                  body,
                  type: normalizedType,
                  senderId: 'ivr_bot',
                  senderName,
                  ...(mediaUrl ? { mediaUrl } : {}),
                  ...(mediaName ? { mediaName } : {}),
                  ...(interactiveData ? { interactiveData } : {}),
                })
              );
            }
          }
        } catch (persistErr) {
          console.warn('Non-blocking Firestore bot reply persist failed:', persistErr);
        }
      } else if (eventName === 'webhook:status') {
        const waMessageId = String(payload.waMessageId || '').trim();
        const nextStatus = String(payload.status || '').trim() as Message['status'];
        const errorMessage = payload.errorMessage
          ? String(payload.errorMessage).slice(0, 500)
          : '';
        if (waMessageId && ['sent', 'delivered', 'read', 'failed'].includes(nextStatus)) {
          const updateStatusInList = (prev: Message[]): Message[] =>
            prev.map((m) =>
              m.waMessageId === waMessageId
                ? { ...m, status: nextStatus, ...(errorMessage ? { errorMessage } : {}) }
                : m
            );
          setMessages(updateStatusInList);
          setServerMessages(updateStatusInList);

          const target = messagesRef.current.find((m) => m.waMessageId === waMessageId);
          if (target && target.status !== nextStatus) {
            try {
              const msgRef = doc(db, 'messages', target.id);
              const snap = await safeGetExistingDoc(msgRef);
              if (snap) {
                await updateDoc(
                  msgRef,
                  stripUndefined({
                    status: nextStatus,
                    ...(errorMessage ? { errorMessage } : {}),
                  })
                );
              }
            } catch (err) {
              console.warn('Non-blocking status update failed:', err);
            }
          }
          if (nextStatus === 'failed' && errorMessage) {
            showToast(`Meta delivery failed: ${errorMessage}`, 'error');
          }
        }
      } else if (eventName === 'webhook:call_offer') {
        const callId = String(payload.callId || `wacid_${Date.now()}`);
        const dedupKey = `offer:${callId}`;
        if (!processedCallSignalsRef.current.has(dedupKey)) {
          processedCallSignalsRef.current.add(dedupKey);
          setIncomingCallOffer({
            callId,
            fromPhone: String(payload.fromPhone || '+919820144210'),
            fromName: String(payload.fromName || 'WhatsApp Caller'),
            sdpOffer: String(payload.sdpOffer || ''),
            direction: 'inbound',
            isSimulated: Boolean(payload.isSimulated),
            receivedAt: Number(payload.receivedAt || Date.now()),
          });
        }
      } else if (eventName === 'webhook:call_answer') {
        const callId = String(payload.callId || '');
        const dedupKey = `answer:${callId}`;
        if (callId && !processedCallSignalsRef.current.has(dedupKey)) {
          processedCallSignalsRef.current.add(dedupKey);
          setIncomingCallAnswer({
            callId,
            sdpAnswer: String(payload.sdpAnswer || ''),
          });
        }
      } else if (eventName === 'webhook:call_terminate') {
        const endedId = String(payload.callId || '');
        const dedupKey = `term:${endedId}`;
        if (endedId && !processedCallSignalsRef.current.has(dedupKey)) {
          processedCallSignalsRef.current.add(dedupKey);
          setTerminatedCallId(endedId);
        }
      } else if (eventName === 'webhook:call_status') {
        const callId = String(payload.callId || '');
        const status = String(payload.status || '');
        const dedupKey = `status:${callId}:${status}`;
        if (callId && status && !processedCallSignalsRef.current.has(dedupKey)) {
          processedCallSignalsRef.current.add(dedupKey);
          setCallStatusEvent({
            callId,
            status,
            errorMessage: payload.errorMessage ? String(payload.errorMessage) : undefined,
          });
        }
      } else if (eventName === 'webhook:call_permission') {
        const fromPhone = String(payload.fromPhone || '').replace(/[^\d]/g, '');
        const granted = Boolean(payload.granted);
        const expiresAt = Number(payload.expiresAt || Date.now() + 7 * 86400000);
        const contact = contactsRef.current.find(
          (c) => c.phone.replace(/[^\d]/g, '') === fromPhone
        );
        if (contact) {
          const ctRef = doc(db, 'contacts', contact.id);
          const snap = await safeGetExistingDoc(ctRef);
          if (snap) {
            await updateDoc(
              ctRef,
              stripUndefined({
                callPermissionStatus: granted ? 'granted' : 'none',
                callPermissionExpiresAt: expiresAt,
                updatedAt: serverTimestamp(),
              })
            );
          }
          showToast(
            `${contact.name} ${granted ? 'granted' : 'declined'} WhatsApp Call Permission.`,
            granted ? 'success' : 'info'
          );
        }
      } else if (eventName === 'webhook:template_status') {
        const tplName = String(payload.name || '').trim();
        const tplLang = String(payload.language || '').trim();
        const nextStatus = normalizeTemplateStatusClient(payload.status);
        const reason = payload.rejectedReason ? String(payload.rejectedReason).slice(0, 200) : '';
        if (tplName) {
          const matched = templatesRef.current.find(
            (t) => t.name === tplName && (!tplLang || t.language === tplLang)
          );
          if (matched) {
            const tplRef = doc(db, 'templates', matched.id);
            const snap = await safeGetExistingDoc(tplRef);
            if (snap) {
              await updateDoc(
                tplRef,
                stripUndefined({
                  status: nextStatus,
                  rejectedReason: reason,
                })
              );
            }
          }
          showToast(
            `Meta updated template "${tplName}" → ${nextStatus}${reason ? ` (${reason})` : ''}`,
            nextStatus === 'APPROVED'
              ? 'success'
              : nextStatus === 'REJECTED' || nextStatus === 'DISABLED'
              ? 'error'
              : 'info'
          );
        }
      } else if (eventName === 'webhook:template_quality') {
        const tplName = String(payload.name || '').trim();
        const tplLang = String(payload.language || '').trim();
        const nextQuality = normalizeQualityScoreClient(payload.qualityScore);
        if (tplName) {
          const matched = templatesRef.current.find(
            (t) => t.name === tplName && (!tplLang || t.language === tplLang)
          );
          if (matched) {
            const tplRef = doc(db, 'templates', matched.id);
            const snap = await safeGetExistingDoc(tplRef);
            if (snap) {
              await updateDoc(tplRef, { qualityScore: nextQuality });
            }
          }
        }
      } else if (eventName === 'campaign:progress') {
        const campaignId = String(payload.campaignId || '').trim();
        if (campaignId) {
          const campRef = doc(db, 'campaigns', campaignId);
          const snap = await safeGetExistingDoc(campRef);
          if (snap) {
            const currentStatus = (snap.data() as { status?: string } | undefined)?.status;
            if (currentStatus !== 'completed') {
              await updateDoc(
                campRef,
                stripUndefined({
                  sentCount: Math.max(0, Number(payload.sentCount) || 0),
                  deliveredCount: Math.max(0, Number(payload.deliveredCount) || 0),
                  readCount: Math.max(0, Number(payload.readCount) || 0),
                  failedCount: Math.max(0, Number(payload.failedCount) || 0),
                  status: normalizeCampaignStatus(payload.status),
                  updatedAt: serverTimestamp(),
                })
              );
            }
          }
        }
      }
    },
    [user, ensureConversationForPhone, showToast]
  );

  // Serialize inbound WebSocket & RTDB events so concurrent events never race on contact/conversation creation
  const handleInboundWebhookEvent = useCallback(
    (eventName: string, payload: Record<string, unknown>): Promise<void> => {
      const next = webhookEventChainRef.current.then(() =>
        processInboundWebhookEvent(eventName, payload)
      );
      webhookEventChainRef.current = next.catch(() => undefined);
      return next;
    },
    [processInboundWebhookEvent]
  );

  // 3. Real-Time WebSocket Client for Meta Webhooks, Team Sync & WebRTC Signaling
  useEffect(() => {
    if ((!user && !employeeUser) || bootstrapping) return;
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let closed = false;

    const connect = async (): Promise<void> => {
      if (closed) return;
      try {
        const token = user ? await user.getIdToken() : getEmployeeSessionToken() || '';
        if (!token) return;
        const authQuery = user ? '' : '&authType=employee';
        const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        ws = new WebSocket(
          `${proto}//${window.location.host}/ws?token=${encodeURIComponent(token)}${authQuery}`
        );
        wsRef.current = ws;

        ws.onopen = () => {
          if (user && activeFlowRef.current) {
            void apiFetch('/api/flows/sync', {
              method: 'POST',
              body: JSON.stringify({ flow: activeFlowRef.current }),
            }).catch(() => undefined);
          }
        };

        ws.onmessage = async (event) => {
          try {
            const packet = JSON.parse(String(event.data)) as {
              event: string;
              payload: Record<string, unknown>;
            };
            if (packet.event === 'ws:ready') {
              setWsConnected(true);
              return;
            }
            if (packet.event === 'pong') {
              return;
            }
            if (packet.event.startsWith('meeting:')) {
              meetingEventListenersRef.current.forEach((listener) => {
                try {
                  listener(packet.event, packet.payload || {});
                } catch {
                  // Ignore listener errors
                }
              });
              return;
            }
            if (packet.event === 'meta:accounts_updated') {
              const p = packet.payload || {};
              if (Array.isArray(p.accounts)) {
                setWhatsappAccounts(p.accounts as WhatsAppAccountSummary[]);
              }
              if (typeof p.activeAccountId === 'string' || p.activeAccountId === null) {
                const nextAccId = (p.activeAccountId as string | null) || null;
                setActiveWhatsAppAccountId(nextAccId);
                activeWhatsAppAccountIdRef.current = nextAccId || '';
              }
              if (p.status && typeof p.status === 'object') {
                const nextStatus = p.status as MetaServerStatus;
                setMetaServerStatus(nextStatus);
                activePhoneNumberIdRef.current = (nextStatus.phoneNumberId || '').trim();
              }
              setSelectedConversationId(null);
              void refreshTeamData(true);
              return;
            }
            if (packet.event === 'workspace:refresh') {
              void refreshTeamData(true);
              return;
            }
            if (user) {
              await handleInboundWebhookEvent(packet.event, packet.payload || {});
            } else if (employeeUser) {
              const payload = packet.payload || {};
              if (
                packet.event.startsWith('webhook:') &&
                packet.event !== 'webhook:template_status' &&
                !doesEventMatchActivePhone(payload)
              ) {
                return;
              }
              if (packet.event === 'webhook:call_offer') {
                const callId = String(payload.callId || `wacid_${Date.now()}`);
                const dedupKey = `offer:${callId}`;
                if (!processedCallSignalsRef.current.has(dedupKey)) {
                  processedCallSignalsRef.current.add(dedupKey);
                  setIncomingCallOffer({
                    callId,
                    fromPhone: String(payload.fromPhone || '+919820144210'),
                    fromName: String(payload.fromName || 'WhatsApp Caller'),
                    sdpOffer: String(payload.sdpOffer || ''),
                    direction: 'inbound',
                    isSimulated: Boolean(payload.isSimulated),
                    receivedAt: Number(payload.receivedAt || Date.now()),
                  });
                }
              } else if (packet.event === 'webhook:call_answer') {
                const callId = String(payload.callId || '');
                const dedupKey = `answer:${callId}`;
                if (callId && !processedCallSignalsRef.current.has(dedupKey)) {
                  processedCallSignalsRef.current.add(dedupKey);
                  setIncomingCallAnswer({
                    callId,
                    sdpAnswer: String(payload.sdpAnswer || ''),
                  });
                }
              } else if (packet.event === 'webhook:call_terminate') {
                const endedId = String(payload.callId || '');
                const dedupKey = `term:${endedId}`;
                if (endedId && !processedCallSignalsRef.current.has(dedupKey)) {
                  processedCallSignalsRef.current.add(dedupKey);
                  setTerminatedCallId(endedId);
                }
              } else if (packet.event === 'webhook:call_status') {
                const callId = String(payload.callId || '');
                const status = String(payload.status || '');
                const dedupKey = `status:${callId}:${status}`;
                if (callId && status && !processedCallSignalsRef.current.has(dedupKey)) {
                  processedCallSignalsRef.current.add(dedupKey);
                  setCallStatusEvent({
                    callId,
                    status,
                    errorMessage: payload.errorMessage ? String(payload.errorMessage) : undefined,
                  });
                }
              } else if (packet.event === 'webhook:message' || packet.event === 'webhook:bot_reply') {
                if (packet.event === 'webhook:message') {
                  playNotificationSound();
                }
                const convId = typeof payload.conversationId === 'string' ? payload.conversationId : '';
                const phone = String(payload.fromPhone || payload.toPhone || '');
                const digits = normalizePhoneDigitsClient(phone);
                const assignedId = typeof payload.assignedAgentId === 'string' ? payload.assignedAgentId : '';
                if (convId) {
                  const rawWaId = typeof payload.waMessageId === 'string' ? payload.waMessageId : '';
                  const ts = Number(payload.timestamp || Date.now());
                  const msgId = safeId('msg', rawWaId || `${packet.event}_${ts}`);
                  const isInbound = packet.event === 'webhook:message';
                  const body = String(payload.body || '');
                  const nextMsg: Message = {
                    id: msgId,
                    ownerId: employeeUser.uid,
                    memberIds: [employeeUser.uid],
                    conversationId: convId,
                    direction: isInbound ? 'inbound' : 'outbound',
                    type: normalizeFirestoreMessageType(payload.type),
                    body,
                    ...(payload.mediaUrl ? { mediaUrl: String(payload.mediaUrl) } : {}),
                    ...(payload.mediaName ? { mediaName: String(payload.mediaName) } : {}),
                    ...(payload.interactiveData && typeof payload.interactiveData === 'object'
                      ? { interactiveData: payload.interactiveData as unknown as Message['interactiveData'] }
                      : {}),
                    ...(rawWaId ? { waMessageId: rawWaId } : {}),
                    status: isInbound ? 'received' : 'delivered',
                    senderId: isInbound ? String(payload.contactId || 'customer') : 'ivr_bot',
                    senderName: String(
                      isInbound ? payload.contactName || phone || 'Customer' : payload.senderName || 'Bot'
                    ),
                    timestamp: ts,
                  };
                  setServerMessages((prev) =>
                    prev.some((m) => m.id === msgId || (rawWaId && m.waMessageId === rawWaId))
                      ? prev
                      : [...prev, nextMsg]
                  );
                  setServerConversations((prev) => {
                    const idx = prev.findIndex((c) => c.id === convId);
                    if (idx >= 0) {
                      return prev.map((c, i) =>
                        i === idx
                          ? {
                              ...c,
                              lastMessagePreview: body.slice(0, 480),
                              lastMessageAt: ts,
                              ...(isInbound
                                ? { lastInboundAt: ts, unreadCount: (c.unreadCount || 0) + 1, status: 'open' as const }
                                : {}),
                            }
                          : c
                      );
                    }
                    return [
                      {
                        id: convId,
                        ownerId: employeeUser.uid,
                        memberIds: [employeeUser.uid],
                        contactId: String(payload.contactId || `ct_${digits}`),
                        contactPhone: phone.startsWith('+') ? phone : `+${digits}`,
                        contactName: String(payload.contactName || phone || 'Customer'),
                        assignedAgentId: assignedId || employeeUser.uid,
                        assignedAgentName: String(payload.assignedAgentName || employeeUser.displayName),
                        assignedTeam: normalizeTeam(payload.assignedTeam) || employeeUser.team,
                        status: 'open',
                        unreadCount: isInbound ? 1 : 0,
                        lastMessagePreview: body.slice(0, 480),
                        lastMessageAt: ts,
                        lastInboundAt: ts,
                      },
                      ...prev,
                    ];
                  });
                }
                void refreshTeamData(true);
              } else if (packet.event.startsWith('webhook:')) {
                void refreshTeamData(true);
              }
            }
          } catch (err) {
            console.error('WebSocket event handling error:', err);
          }
        };

        ws.onclose = () => {
          if (wsRef.current === ws) {
            wsRef.current = null;
          }
          setWsConnected(false);
          if (!closed) {
            reconnectTimer = window.setTimeout(() => void connect(), 3500);
          }
        };
      } catch {
        setWsConnected(false);
        if (!closed) {
          reconnectTimer = window.setTimeout(() => void connect(), 5000);
        }
      }
    };

    void connect();

    return () => {
      closed = true;
      setWsConnected(false);
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      if (ws) ws.close();
      wsRef.current = null;
    };
  }, [user, employeeUser, bootstrapping, handleInboundWebhookEvent, refreshTeamData]);

  const rawCurrentAgent = useMemo(
    () => agents.find((a) => a.uid === user?.uid) || null,
    [agents, user?.uid]
  );

  const currentAgent = useMemo(() => {
    if (employeeUser && !user) {
      return {
        uid: employeeUser.uid,
        displayName: employeeUser.displayName,
        role: employeeUser.role,
        team: employeeUser.team,
        status: employeeUser.status,
        activeChatCount: 0,
        resolvedCount: 0,
        callsHandled: 0,
        memberIds: [employeeUser.uid],
      } as AgentProfile;
    }
    return agentsWithLivePresence.find((a) => a.uid === user?.uid) || null;
  }, [agentsWithLivePresence, user, employeeUser]);

  // 4a. Firebase Realtime Database (perestier) Live Agent Presence
  useEffect(() => {
    if (!user || bootstrapping || !workspaceRtdbKey) return;

    const unsubPresence = bindRtdbPresence({
      workspaceKey: workspaceRtdbKey,
      uid: user.uid,
      displayName: rawCurrentAgent?.displayName || user.displayName || 'Agent',
      status: rawCurrentAgent?.status || 'online',
      onSyncState: handleRtdbSyncState,
    });

    return () => {
      unsubPresence();
    };
  }, [
    user,
    bootstrapping,
    workspaceRtdbKey,
    rawCurrentAgent?.displayName,
    rawCurrentAgent?.status,
    handleRtdbSyncState,
  ]);

  // 4b. Firebase Realtime Database Workspace Listener & Offline Webhook Queue Replay
  useEffect(() => {
    if (!user || bootstrapping || !workspaceRtdbKey) return;

    const unsubWorkspace = subscribeRtdbWorkspace(
      workspaceRtdbKey,
      (snapshot) => {
        if (snapshot.presence && typeof snapshot.presence === 'object') {
          setRtdbPresenceMap(snapshot.presence);
        } else {
          setRtdbPresenceMap({});
        }
        if (snapshot.contacts && typeof snapshot.contacts === 'object') {
          setRtdbContacts(Object.values(snapshot.contacts).filter((c): c is Contact => Boolean(c?.id)));
        } else {
          setRtdbContacts([]);
        }
        if (snapshot.conversations && typeof snapshot.conversations === 'object') {
          setRtdbConversations(
            Object.values(snapshot.conversations).filter((c): c is Conversation => Boolean(c?.id))
          );
        } else {
          setRtdbConversations([]);
        }
        if (snapshot.messages && typeof snapshot.messages === 'object') {
          setRtdbMessages(Object.values(snapshot.messages).filter((m): m is Message => Boolean(m?.id)));
        } else {
          setRtdbMessages([]);
        }
        if (snapshot.call_logs && typeof snapshot.call_logs === 'object') {
          setRtdbCallLogs(Object.values(snapshot.call_logs).filter((cl): cl is CallLog => Boolean(cl?.id)));
        } else {
          setRtdbCallLogs([]);
        }
      },
      handleRtdbSyncState
    );

    const unsubQueue = subscribeRtdbWebhookQueue((items) => {
      void (async () => {
        for (const item of items) {
          if (processedRtdbQueueIdsRef.current.has(item.id)) continue;
          processedRtdbQueueIdsRef.current.add(item.id);
          try {
            if (item.event) {
              await handleInboundWebhookEvent(item.event, item.payload || {});
            }
          } catch (err) {
            console.warn('Skipped unreplayable RTDB webhook queue item:', item.id, err);
          } finally {
            await acknowledgeRtdbWebhookItem(item.id);
          }
        }
      })();
    });

    return () => {
      unsubWorkspace();
      unsubQueue();
    };
  }, [user, bootstrapping, workspaceRtdbKey, handleRtdbSyncState, handleInboundWebhookEvent]);

  // 4b-2. Cross-Instance Real-Time RTDB Call Signaling Bridge (Works for BOTH Admins & Employees)
  useEffect(() => {
    if (!isAuthenticated || bootstrapping) return;
    const myUid = user?.uid || employeeUser?.uid || '';
    const amAdmin = isAdmin;

    const unsubCalls = subscribeRtdbCallSignals((items) => {
      const now = Date.now();
      for (const item of items) {
        const ageMs = now - Number(item.ts || 0);
        if (ageMs > 45_000) {
          // Prune stale WebRTC signaling packets older than 45 seconds
          void acknowledgeRtdbCallSignal(item.id);
          continue;
        }
        if (processedCallSignalsRef.current.has(`rtdb:${item.id}`)) continue;
        processedCallSignalsRef.current.add(`rtdb:${item.id}`);

        const targetUid = item.targetAgentUid || null;
        if (!amAdmin && targetUid && targetUid !== myUid) {
          continue;
        }

        const payload = item.payload || {};
        if (!doesEventMatchActivePhone(payload)) {
          continue;
        }
        if (item.event === 'webhook:call_offer') {
          const callId = String(payload.callId || '');
          const dedupKey = `offer:${callId}`;
          if (callId && !processedCallSignalsRef.current.has(dedupKey)) {
            processedCallSignalsRef.current.add(dedupKey);
            setIncomingCallOffer({
              callId,
              fromPhone: String(payload.fromPhone || '+919820144210'),
              fromName: String(payload.fromName || 'WhatsApp Caller'),
              sdpOffer: String(payload.sdpOffer || ''),
              direction: 'inbound',
              isSimulated: Boolean(payload.isSimulated),
              receivedAt: Number(payload.receivedAt || Date.now()),
            });
          }
        } else if (item.event === 'webhook:call_answer') {
          const callId = String(payload.callId || '');
          const dedupKey = `answer:${callId}`;
          if (callId && !processedCallSignalsRef.current.has(dedupKey)) {
            processedCallSignalsRef.current.add(dedupKey);
            setIncomingCallAnswer({
              callId,
              sdpAnswer: String(payload.sdpAnswer || ''),
            });
          }
        } else if (item.event === 'webhook:call_terminate') {
          const endedId = String(payload.callId || '');
          const dedupKey = `term:${endedId}`;
          if (endedId && !processedCallSignalsRef.current.has(dedupKey)) {
            processedCallSignalsRef.current.add(dedupKey);
            setTerminatedCallId(endedId);
          }
        } else if (item.event === 'webhook:call_status') {
          const callId = String(payload.callId || '');
          const status = String(payload.status || '');
          const dedupKey = `status:${callId}:${status}`;
          if (callId && status && !processedCallSignalsRef.current.has(dedupKey)) {
            processedCallSignalsRef.current.add(dedupKey);
            setCallStatusEvent({
              callId,
              status,
              errorMessage: payload.errorMessage ? String(payload.errorMessage) : undefined,
            });
          }
        }
      }
    });

    return () => {
      unsubCalls();
    };
  }, [isAuthenticated, bootstrapping, user?.uid, employeeUser?.uid, isAdmin]);

  // 4c. Cross-Instance Real-Time RTDB Pulse + Lightweight Visible-Tab Pulse Fallback
  // Ensures instant updates even when Meta webhooks hit a different Cloud Run instance (ais-pre vs ais-dev)
  // or when WebSocket connections are proxied/reconnecting.
  useEffect(() => {
    if (!isAuthenticated || bootstrapping) return;
    let debounceTimer: number | null = null;

    const unsubPulse = subscribeRtdbWorkspacePulse((remoteUpdatedAt) => {
      if (remoteUpdatedAt > lastKnownServerUpdatedAtRef.current) {
        if (debounceTimer !== null) window.clearTimeout(debounceTimer);
        debounceTimer = window.setTimeout(() => {
          void refreshTeamData(true);
        }, 120);
      }
    });

    let lastEmployeesPulseTs = 0;
    const unsubEmployeesPulse = subscribeRtdbEmployeesPulse((remoteEmpUpdatedAt) => {
      if (remoteEmpUpdatedAt > lastEmployeesPulseTs) {
        lastEmployeesPulseTs = remoteEmpUpdatedAt;
        if (debounceTimer !== null) window.clearTimeout(debounceTimer);
        debounceTimer = window.setTimeout(() => {
          void refreshTeamData(true);
        }, 120);
      }
    });

    const fallbackInterval = window.setInterval(() => {
      if (document.visibilityState !== 'visible' || pulsePollInFlightRef.current) return;
      pulsePollInFlightRef.current = true;
      void apiFetch<{ ok: boolean; updatedAt?: number }>('/api/workspace/pulse')
        .then((pulse) => {
          const remoteTs = Number(pulse?.updatedAt || 0);
          if (remoteTs > lastKnownServerUpdatedAtRef.current) {
            return refreshTeamData(true);
          }
          return undefined;
        })
        .catch(() => undefined)
        .finally(() => {
          pulsePollInFlightRef.current = false;
        });
    }, 2500);

    return () => {
      unsubPulse();
      unsubEmployeesPulse();
      if (debounceTimer !== null) window.clearTimeout(debounceTimer);
      window.clearInterval(fallbackInterval);
    };
  }, [isAuthenticated, bootstrapping, refreshTeamData]);

  // 5. Mirror Firestore collections + non-secret Meta status into Firebase Realtime Database
  useEffect(() => {
    if (!user || bootstrapping || !workspaceRtdbKey || rtdbSyncState === 'permission_denied') {
      return;
    }

    const timer = window.setTimeout(() => {
      const activeTs = tombstonesRef.current;

      const contactMap = new Map<string, Contact>();
      for (const c of [...serverContacts, ...contacts]) {
        if (!c?.id || isContactTombstoned(c, activeTs)) continue;
        contactMap.set(c.id, c);
      }
      const liveContacts = Array.from(contactMap.values());

      const convMap = new Map<string, Conversation>();
      for (const c of [...serverConversations, ...conversations]) {
        if (!c?.id || isConversationTombstoned(c, activeTs)) continue;
        const prev = convMap.get(c.id);
        if (!prev || (c.lastMessageAt || 0) >= (prev.lastMessageAt || 0)) {
          convMap.set(c.id, c);
        }
      }
      const liveConversations = Array.from(convMap.values());

      const msgMap = new Map<string, Message>();
      for (const m of [...serverMessages, ...messages]) {
        if (!m?.id || isMessageTombstoned(m, m.conversationId, activeTs)) continue;
        msgMap.set(m.id, m);
      }
      const liveMessages = Array.from(msgMap.values()).sort((a, b) => b.timestamp - a.timestamp);

      const callLogMap = new Map<string, CallLog>();
      for (const cl of [...serverCallLogs, ...callLogs]) {
        if (!cl?.id) continue;
        callLogMap.set(cl.id, cl);
      }
      const liveCallLogs = Array.from(callLogMap.values());

      const tasks: Array<Promise<{ ok: boolean; error?: string }>> = [
        mirrorCollectionToRtdb(workspaceRtdbKey, 'agents', agents, (a) => a.uid),
        ...(liveContacts.length > 0 || serverStateHydrated
          ? [mirrorCollectionToRtdb(workspaceRtdbKey, 'contacts', liveContacts, (c) => c.id, 1000)]
          : []),
        ...(liveConversations.length > 0 || serverStateHydrated
          ? [mirrorCollectionToRtdb(workspaceRtdbKey, 'conversations', liveConversations, (c) => c.id, 1000)]
          : []),
        ...(liveMessages.length > 0 || serverStateHydrated
          ? [mirrorCollectionToRtdb(workspaceRtdbKey, 'messages', liveMessages, (m) => m.id, 2500)]
          : []),
        ...(liveCallLogs.length > 0 || serverStateHydrated
          ? [mirrorCollectionToRtdb(workspaceRtdbKey, 'call_logs', liveCallLogs, (c) => c.id, 500)]
          : []),
        mirrorCollectionToRtdb(workspaceRtdbKey, 'templates', templates, (t) => t.id),
        mirrorCollectionToRtdb(workspaceRtdbKey, 'campaigns', campaigns, (c) => c.id),
        mirrorCollectionToRtdb(workspaceRtdbKey, 'flows', flows, (f) => f.id),
        mirrorCollectionToRtdb(workspaceRtdbKey, 'settings', settingsList, (s) => s.id),
      ];
      if (metaServerStatus) {
        tasks.push(mirrorMetaStatusToRtdb(workspaceRtdbKey, metaServerStatus));
      }

      void Promise.all(tasks).then((results) => {
        const denied = results.find(
          (r) => !r.ok && r.error && /permission_denied/i.test(r.error)
        );
        if (denied) {
          handleRtdbSyncState('permission_denied', denied.error);
        } else if (results.some((r) => r.ok)) {
          handleRtdbSyncState('connected');
        }
      });
    }, 300);

    return () => window.clearTimeout(timer);
  }, [
    user,
    bootstrapping,
    workspaceRtdbKey,
    rtdbSyncState,
    serverStateHydrated,
    agents,
    contacts,
    serverContacts,
    conversations,
    serverConversations,
    messages,
    serverMessages,
    callLogs,
    serverCallLogs,
    templates,
    campaigns,
    flows,
    settingsList,
    metaServerStatus,
    handleRtdbSyncState,
  ]);

  const totalUnreadCount = useMemo(
    () => mergedConversations.reduce((sum, c) => sum + (c.unreadCount || 0), 0),
    [mergedConversations]
  );

  // Employee Management CRUD Handlers (Admin Only)
  const handleCreateEmployee = async (payload: {
    displayName: string;
    phone: string;
    role: UserRole;
    team: AgentTeam;
  }): Promise<void> => {
    try {
      const res = await apiFetch<{ ok: boolean; employee: EmployeeRecord }>('/api/employees', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      showToast(
        `Added ${res.employee.displayName} (${res.employee.phone}). They can now verify their phone and set a password.`,
        'success'
      );
      await refreshTeamData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to add employee', 'error');
      throw err;
    }
  };

  const handleUpdateEmployee = async (
    uid: string,
    patch: {
      displayName?: string;
      phone?: string;
      role?: UserRole;
      team?: AgentTeam;
      active?: boolean;
      resetPassword?: boolean;
    }
  ): Promise<void> => {
    try {
      const res = await apiFetch<{ ok: boolean; employee: EmployeeRecord }>(
        `/api/employees/${encodeURIComponent(uid)}`,
        {
          method: 'PATCH',
          body: JSON.stringify(patch),
        }
      );
      if (patch.resetPassword) {
        showToast(
          `Password cleared for ${res.employee.displayName}. They can create a new password on next login.`,
          'success'
        );
      } else if (typeof patch.active === 'boolean') {
        showToast(
          `${res.employee.displayName} ${patch.active ? 'reactivated' : 'suspended'}.`,
          'success'
        );
      } else {
        showToast(`Updated ${res.employee.displayName}.`, 'success');
      }
      await refreshTeamData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to update employee', 'error');
      throw err;
    }
  };

  const handleDeleteEmployee = async (uid: string): Promise<void> => {
    try {
      await apiFetch(`/api/employees/${encodeURIComponent(uid)}`, {
        method: 'DELETE',
      });
      showToast('Employee removed and their assigned chats moved back to queue.', 'success');
      await refreshTeamData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to remove employee', 'error');
      throw err;
    }
  };

  const handleEmployeeAuthenticated = (empUser: WorkspaceSessionUser, token: string): void => {
    setEmployeeSessionToken(token);
    setEmployeeUser(empUser);
    setServerIsAdmin(empUser.isAdmin);
    setActiveTab('inbox');
    showToast(`Signed in as ${empUser.displayName} (${empUser.team}).`, 'success');
  };

  const handleSignOut = async (): Promise<void> => {
    clearEmployeeSessionToken();
    setEmployeeUser(null);
    setServerIsAdmin(null);
    setServerStateHydrated(false);
    sweptFirestoreIdsRef.current.clear();
    setEmployees([]);
    setActivityLogs([]);
    setServerAgents([]);
    setServerContacts([]);
    setServerConversations([]);
    setServerMessages([]);
    setServerCallLogs([]);
    setServerTemplates([]);
    if (user) {
      await signOut(auth);
    }
  };

  // Handlers
  const handleSelectConversation = async (conversationId: string): Promise<void> => {
    setSelectedConversationId(conversationId);
    const target = mergedConversations.find((c) => c.id === conversationId);
    if (target && target.unreadCount > 0) {
      void apiFetch(`/api/workspace/conversations/${encodeURIComponent(conversationId)}/read`, {
        method: 'POST',
      }).catch(() => undefined);
      setServerConversations((prev) =>
        prev.map((c) => (c.id === conversationId ? { ...c, unreadCount: 0 } : c))
      );
      if (user) {
        try {
          const convRef = doc(db, 'conversations', conversationId);
          const snap = await safeGetExistingDoc(convRef);
          if (snap) {
            await updateDoc(convRef, {
              unreadCount: 0,
              updatedAt: serverTimestamp(),
            });
          }
        } catch (err) {
          handleFirestoreError(err, OperationType.UPDATE, `conversations/${conversationId}`);
        }
      }
    }
  };

  const handleDeleteConversation = async (conversation: Conversation): Promise<void> => {
    if (!isAdmin) {
      showToast('Only Admin can delete conversations.', 'error');
      return;
    }

    const digits = normalizePhoneDigitsClient(conversation.contactPhone);
    const allKnownConvs = [
      ...rawConversationsRef.current,
      ...conversationsRef.current,
      ...serverConversations,
    ];
    const matchedConvIdSet = new Set<string>([conversation.id]);
    if (digits) {
      matchedConvIdSet.add(safeId('conv', digits));
      if (user) matchedConvIdSet.add(safeId('conv', `${digits}_${user.uid.slice(0, 6)}`));
    }
    for (const c of allKnownConvs) {
      if (
        c.id === conversation.id ||
        (conversation.contactId && c.contactId === conversation.contactId) ||
        (digits && normalizePhoneDigitsClient(c.contactPhone) === digits)
      ) {
        matchedConvIdSet.add(c.id);
      }
    }

    const allKnownContacts = [
      ...rawContactsRef.current,
      ...contactsRef.current,
      ...serverContacts,
    ];
    const matchedContactIdSet = new Set<string>();
    if (conversation.contactId) matchedContactIdSet.add(conversation.contactId);
    if (digits) {
      matchedContactIdSet.add(safeId('ct', digits));
      if (user) matchedContactIdSet.add(safeId('ct', `${digits}_${user.uid.slice(0, 6)}`));
    }
    for (const c of allKnownContacts) {
      if (
        (conversation.contactId && c.id === conversation.contactId) ||
        (digits && normalizePhoneDigitsClient(c.phone) === digits)
      ) {
        matchedContactIdSet.add(c.id);
      }
    }

    const matchedConvIds = Array.from(matchedConvIdSet);
    const matchedContactIds = Array.from(matchedContactIdSet);
    const deletedAt = Date.now();

    // Capture EVERY raw Firestore doc ID (including duplicates hidden by merged refs) BEFORE optimistic setState
    const fsMsgIdSet = new Set<string>();
    for (const m of [...rawMessagesRef.current, ...messagesRef.current]) {
      const mDigitsMatch = m.conversationId.match(/^conv_(\d{6,16})/);
      if (matchedConvIdSet.has(m.conversationId) || (digits && mDigitsMatch?.[1] === digits)) {
        fsMsgIdSet.add(m.id);
      }
    }
    const fsConvIdSet = new Set<string>(matchedConvIds);
    for (const c of rawConversationsRef.current) {
      if (
        matchedConvIdSet.has(c.id) ||
        (digits && normalizePhoneDigitsClient(c.contactPhone) === digits)
      ) {
        fsConvIdSet.add(c.id);
      }
    }
    const fsContactIdSet = new Set<string>(matchedContactIds);
    for (const c of rawContactsRef.current) {
      if (
        matchedContactIdSet.has(c.id) ||
        (digits && normalizePhoneDigitsClient(c.phone) === digits)
      ) {
        fsContactIdSet.add(c.id);
      }
    }

    const fsMsgIds = Array.from(fsMsgIdSet);
    const fsConvIds = Array.from(fsConvIdSet);
    const fsContactIds = Array.from(fsContactIdSet);

    // Immediately tombstone (and persist to localStorage) & optimistically remove across local + server state
    recordLocalTombstones({
      conversationIds: fsConvIds,
      conversationPhones: digits ? [digits] : [],
      contactIds: fsContactIds,
      contactPhones: digits ? [digits] : [],
      deletedAt,
    });

    const keepConv = (c: Conversation) =>
      !fsConvIdSet.has(c.id) && (!digits || normalizePhoneDigitsClient(c.contactPhone) !== digits);
    const keepMsg = (m: Message) => {
      const mDigitsMatch = m.conversationId.match(/^conv_(\d{6,16})/);
      return !fsConvIdSet.has(m.conversationId) && !(digits && mDigitsMatch?.[1] === digits);
    };
    const keepContact = (c: Contact) =>
      !fsContactIdSet.has(c.id) && (!digits || normalizePhoneDigitsClient(c.phone) !== digits);

    setConversations((prev) => prev.filter(keepConv));
    setServerConversations((prev) => prev.filter(keepConv));
    setRtdbConversations((prev) => prev.filter(keepConv));
    setMessages((prev) => prev.filter(keepMsg));
    setServerMessages((prev) => prev.filter(keepMsg));
    setRtdbMessages((prev) => prev.filter(keepMsg));
    setContacts((prev) => prev.filter(keepContact));
    setServerContacts((prev) => prev.filter(keepContact));
    setRtdbContacts((prev) => prev.filter(keepContact));

    if (selectedConversationId && fsConvIdSet.has(selectedConversationId)) {
      setSelectedConversationId(null);
    }

    try {
      const qs = new URLSearchParams();
      if (conversation.contactPhone) qs.set('phone', conversation.contactPhone);
      if (conversation.contactId) qs.set('contactId', conversation.contactId);
      await apiFetch(
        `/api/workspace/conversations/${encodeURIComponent(conversation.id)}${qs.toString() ? `?${qs.toString()}` : ''}`,
        { method: 'DELETE' }
      );

      if (user) {
        const results = await Promise.allSettled([
          ...fsMsgIds.map((id) => deleteDoc(doc(db, 'messages', id))),
          ...fsConvIds.map((id) => deleteDoc(doc(db, 'conversations', id))),
          ...fsContactIds.map((id) => deleteDoc(doc(db, 'contacts', id))),
        ]);
        const permErrors = results.filter(
          (r): r is PromiseRejectedResult =>
            r.status === 'rejected' && !/not-found/i.test(String(r.reason))
        );
        if (permErrors.length > 0) {
          console.warn('Some Firestore docs could not be deleted:', permErrors[0].reason);
        }
      }

      showToast(`Deleted chat with ${conversation.contactName}.`, 'success');
      void refreshTeamData(true);
    } catch (err) {
      if (user) {
        handleFirestoreError(err, OperationType.DELETE, `conversations/${conversation.id}`);
      }
      showToast('Unable to delete this conversation (admin permission required).', 'error');
    }
  };

  const handleSendMessage = async (params: {
    conversation: Conversation;
    mode: 'whatsapp' | 'internal_note';
    type:
      | 'text'
      | 'image'
      | 'video'
      | 'document'
      | 'audio'
      | 'interactive'
      | 'call_permission'
      | 'template';
    body: string;
    mediaUrl?: string;
    mediaId?: string;
    mediaName?: string;
    templateName?: string;
    templateLanguage?: string;
    templateVariables?: string[];
    templateHeaderMediaUrl?: string;
    throwOnError?: boolean;
  }): Promise<void> => {
    if (!isAuthenticated) return;
    clearClientTombstones({
      phone: params.conversation.contactPhone,
      contactId: params.conversation.contactId,
      conversationId: params.conversation.id,
      clearContact: true,
      clearConversation: true,
    });
    const senderName =
      currentAgent?.displayName || user?.displayName || employeeUser?.displayName || 'Agent';

    if (params.mode === 'internal_note') {
      try {
        await apiFetch(
          `/api/workspace/conversations/${encodeURIComponent(params.conversation.id)}/note`,
          {
            method: 'POST',
            body: JSON.stringify({
              body: params.body.slice(0, 4000),
              contactPhone: params.conversation.contactPhone,
              contactName: params.conversation.contactName,
            }),
          }
        );
        if (user) {
          const noteId = safeId('note', String(Date.now()));
          await setDoc(
            doc(db, 'messages', noteId),
            stripUndefined({
              id: noteId,
              ownerId: user.uid,
              memberIds: [user.uid],
              ...(activePhoneNumberIdRef.current ? { phoneNumberId: activePhoneNumberIdRef.current } : {}),
              ...(activeWhatsAppAccountIdRef.current ? { whatsappAccountId: activeWhatsAppAccountIdRef.current } : {}),
              conversationId: params.conversation.id,
              direction: 'internal_note',
              type: 'text',
              body: params.body.slice(0, 4000),
              status: 'note',
              senderId: user.uid,
              senderName: senderName.slice(0, 120),
              timestamp: Date.now(),
              createdAt: serverTimestamp(),
            })
          );
        }
        await refreshTeamData();
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Unable to save internal note', 'error');
      }
      return;
    }

    const interactivePayload =
      params.type === 'interactive'
        ? {
            kind: 'button' as const,
            header: 'Quick Options',
            body: params.body,
            buttons: [
              { id: 'opt_sales', title: '1. Sales' },
              { id: 'opt_support', title: '2. Support' },
              { id: 'opt_catalog', title: '3. Catalog' },
            ],
          }
        : undefined;

    try {
      const res = await apiFetch<{ waMessageId?: string; mode?: string }>('/api/whatsapp/send', {
        method: 'POST',
        body: JSON.stringify({
          to: params.conversation.contactPhone,
          conversationId: params.conversation.id,
          contactName: params.conversation.contactName,
          type: params.type,
          body: params.body,
          mediaUrl: params.mediaUrl,
          mediaId: params.mediaId,
          mediaName: params.mediaName,
          templateName: params.templateName,
          templateLanguage: params.templateLanguage || 'en_US',
          templateVariables: params.templateVariables,
          templateHeaderMediaUrl: params.templateHeaderMediaUrl,
          interactive: interactivePayload,
          lastInboundAt: params.conversation.lastInboundAt,
        }),
      });

      const resolvedWaMessageId =
        typeof res.waMessageId === 'string' && res.waMessageId.trim().length > 0
          ? res.waMessageId.trim()
          : null;
      const sentTimestamp = Date.now();
      const msgId = safeId('msg', resolvedWaMessageId || `wamid_${sentTimestamp}`);
      const outgoingMsg: Message = {
        id: msgId,
        ownerId: user?.uid || employeeUser?.uid || 'agent',
        memberIds: [user?.uid || employeeUser?.uid || 'agent'],
        ...(activePhoneNumberIdRef.current ? { phoneNumberId: activePhoneNumberIdRef.current } : {}),
        ...(activeWhatsAppAccountIdRef.current ? { whatsappAccountId: activeWhatsAppAccountIdRef.current } : {}),
        conversationId: params.conversation.id,
        direction: 'outbound',
        type: params.type,
        body: params.body.slice(0, 4000),
        ...(params.mediaUrl ? { mediaUrl: params.mediaUrl } : {}),
        ...(params.mediaName ? { mediaName: params.mediaName } : {}),
        ...(interactivePayload ? { interactiveData: interactivePayload } : {}),
        ...(resolvedWaMessageId ? { waMessageId: resolvedWaMessageId } : {}),
        status: 'sent',
        senderId: user?.uid || employeeUser?.uid || 'agent',
        senderName: senderName.slice(0, 120),
        timestamp: sentTimestamp,
      };

      // Instant optimistic UI update for sent message
      setMessages((prev) =>
        prev.some((m) => m.id === msgId || (resolvedWaMessageId && m.waMessageId === resolvedWaMessageId))
          ? prev
          : [...prev, outgoingMsg]
      );
      setServerMessages((prev) =>
        prev.some((m) => m.id === msgId || (resolvedWaMessageId && m.waMessageId === resolvedWaMessageId))
          ? prev
          : [...prev, outgoingMsg]
      );
      setConversations((prev) =>
        prev.map((c) =>
          c.id === params.conversation.id
            ? { ...c, lastMessagePreview: params.body.slice(0, 480), lastMessageAt: sentTimestamp }
            : c
        )
      );
      setServerConversations((prev) =>
        prev.map((c) =>
          c.id === params.conversation.id
            ? { ...c, lastMessagePreview: params.body.slice(0, 480), lastMessageAt: sentTimestamp }
            : c
        )
      );

      if (user) {
        try {
          const convRef = doc(db, 'conversations', params.conversation.id);
          let convSnap = await safeGetExistingDoc(convRef);
          if (!convSnap) {
            await ensureConversationForPhone(
              params.conversation.contactPhone,
              params.conversation.contactName,
              params.body,
              false,
              params.conversation.assignedTeam,
              params.conversation.id,
              params.conversation.contactId
            );
            convSnap = await safeGetExistingDoc(convRef);
          } else {
            await updateDoc(
              convRef,
              stripUndefined({
                lastMessagePreview: params.body.slice(0, 480),
                lastMessageAt: sentTimestamp,
                updatedAt: serverTimestamp(),
              })
            );
          }

          if (convSnap) {
            await setDoc(
              doc(db, 'messages', msgId),
              stripUndefined({
                id: msgId,
                ownerId: user.uid,
                memberIds: [user.uid],
                ...(activePhoneNumberIdRef.current ? { phoneNumberId: activePhoneNumberIdRef.current } : {}),
                ...(activeWhatsAppAccountIdRef.current ? { whatsappAccountId: activeWhatsAppAccountIdRef.current } : {}),
                conversationId: params.conversation.id,
                direction: 'outbound',
                type: params.type,
                body: params.body.slice(0, 4000),
                ...(params.mediaUrl ? { mediaUrl: params.mediaUrl } : {}),
                ...(params.mediaName ? { mediaName: params.mediaName } : {}),
                ...(interactivePayload ? { interactiveData: interactivePayload } : {}),
                ...(resolvedWaMessageId ? { waMessageId: resolvedWaMessageId } : {}),
                status: 'sent',
                senderId: user.uid,
                senderName: senderName.slice(0, 120),
                timestamp: sentTimestamp,
                createdAt: serverTimestamp(),
              })
            );
          }

          if (params.type === 'call_permission') {
            const ctRef = doc(db, 'contacts', params.conversation.contactId);
            const ctSnap = await safeGetExistingDoc(ctRef);
            if (ctSnap) {
              await updateDoc(
                ctRef,
                stripUndefined({
                  callPermissionStatus: 'requested',
                  updatedAt: serverTimestamp(),
                })
              );
            }
          }

          if (settings) {
            await updateDoc(
              doc(db, 'settings', settings.id),
              stripUndefined({
                apiMessagesToday: (settings.apiMessagesToday || 0) + 1,
                updatedAt: serverTimestamp(),
              })
            );
          }
        } catch (firestoreErr) {
          console.warn('Non-blocking Firestore outbound persist failed:', firestoreErr);
        }
      }

      if (params.type === 'call_permission') {
        showToast('Sent Meta WhatsApp Call Permission request to customer.', 'success');
      } else if (params.type === 'template') {
        showToast(
          `Template "${params.templateName}" sent (${res.mode === 'live' ? 'Live Meta API' : 'Simulator'}).`,
          'success'
        );
      }

      void refreshTeamData(true);
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : 'Message send failed';
      showToast(errorMsg, 'error');

      if (user) {
        // Record failed attempt in the conversation so agents see the error and can retry
        try {
          const failId = safeId('msg_err', String(Date.now()));
          await setDoc(
            doc(db, 'messages', failId),
            stripUndefined({
              id: failId,
              ownerId: user.uid,
              memberIds: [user.uid],
              conversationId: params.conversation.id,
              direction: 'outbound',
              type: params.type,
              body: params.body.slice(0, 4000),
              ...(params.mediaUrl ? { mediaUrl: params.mediaUrl } : {}),
              ...(params.mediaName ? { mediaName: params.mediaName } : {}),
              status: 'failed',
              errorMessage: errorMsg.slice(0, 500),
              senderId: user.uid,
              senderName: senderName.slice(0, 120),
              timestamp: Date.now(),
              createdAt: serverTimestamp(),
            })
          );
        } catch {
          // Ignore secondary write errors when surfacing primary Meta error
        }
      }
      if (params.throwOnError) {
        throw new Error(errorMsg);
      }
    }
  };

  const handleRetryMessage = async (msg: Message, conversation: Conversation): Promise<void> => {
    if (!isAuthenticated) return;
    const isExternalPlaceholder =
      msg.senderId === 'external_device' ||
      msg.body.includes('Meta status webhook does not include message text') ||
      msg.body.startsWith('External API ') ||
      msg.body.startsWith('Message sent from connected app');
    if (isExternalPlaceholder) {
      showToast(
        'Cannot retry from VoxCloud because Meta did not share the original text. Retry this message from your connected app (OMS/Shopify).',
        'error'
      );
      return;
    }

    const retryType = msg.type === 'call_log' ? 'text' : msg.type;
    const tplMatch = msg.body.match(/^\[Template:\s*([^\]]+)\]/);
    const parsedTemplateName = tplMatch ? tplMatch[1].trim() : undefined;
    try {
      const res = await apiFetch<{ waMessageId?: string; mode?: string }>('/api/whatsapp/send', {
        method: 'POST',
        body: JSON.stringify({
          to: conversation.contactPhone,
          conversationId: conversation.id,
          contactName: conversation.contactName,
          type: retryType,
          body: msg.body,
          mediaUrl: msg.mediaUrl,
          mediaName: msg.mediaName,
          interactive: msg.interactiveData,
          templateName: retryType === 'template' ? parsedTemplateName : undefined,
          templateLanguage: retryType === 'template' ? 'en_US' : undefined,
          lastInboundAt: conversation.lastInboundAt,
        }),
      });

      const resolvedWaMessageId =
        typeof res.waMessageId === 'string' && res.waMessageId.trim().length > 0
          ? res.waMessageId.trim()
          : null;
      const now = Date.now();

      const markSent = (prev: Message[]) =>
        prev.map((m) =>
          m.id === msg.id
            ? {
                ...m,
                status: 'sent' as const,
                errorMessage: '',
                timestamp: now,
                ...(resolvedWaMessageId ? { waMessageId: resolvedWaMessageId } : {}),
              }
            : m
        );
      setMessages(markSent);
      setServerMessages(markSent);

      if (user) {
        const msgRef = doc(db, 'messages', msg.id);
        const msgSnap = await safeGetExistingDoc(msgRef);
        if (msgSnap) {
          await updateDoc(
            msgRef,
            stripUndefined({
              status: 'sent',
              ...(resolvedWaMessageId ? { waMessageId: resolvedWaMessageId } : {}),
              errorMessage: '',
              timestamp: now,
            })
          );
        }

        const convRef = doc(db, 'conversations', conversation.id);
        const convSnap = await safeGetExistingDoc(convRef);
        if (convSnap) {
          await updateDoc(
            convRef,
            stripUndefined({
              lastMessagePreview: msg.body.slice(0, 480),
              lastMessageAt: now,
              updatedAt: serverTimestamp(),
            })
          );
        }
      }

      showToast(
        `Message resent successfully (${res.mode === 'live' ? 'Live Meta API' : 'Simulator'}).`,
        'success'
      );
      void refreshTeamData(true);
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : 'Retry failed';
      showToast(errorMsg, 'error');
      if (user) {
        try {
          const msgRef = doc(db, 'messages', msg.id);
          const msgSnap = await safeGetExistingDoc(msgRef);
          if (msgSnap) {
            await updateDoc(
              msgRef,
              stripUndefined({
                status: 'failed',
                errorMessage: errorMsg.slice(0, 500),
                timestamp: Date.now(),
              })
            );
          }
        } catch {
          // Ignore secondary error
        }
      }
    }
  };

  const handleStartNewChat = async (params: {
    phone: string;
    name: string;
    messageMode?: 'template' | 'text';
    textBody?: string;
    template?: MessageTemplate;
    variables?: string[];
    templateHeaderMediaUrl?: string;
    renderedBody: string;
  }): Promise<void> => {
    if (!user) return;
    let digits = params.phone.replace(/[^\d]/g, '');
    if (digits.length === 11 && digits.startsWith('0')) {
      digits = digits.slice(1);
    }
    if (digits.length === 10 && /^[6-9]/.test(digits)) {
      digits = `91${digits}`;
    }
    const formattedPhone = `+${digits}`;
    const contactName = params.name.trim().slice(0, 120) || formattedPhone;
    const now = Date.now();
    const isDirectText = params.messageMode === 'text';

    // Explicitly clear any prior deletion tombstones for this number before creating/reopening
    clearClientTombstones({
      phone: formattedPhone,
      clearContact: true,
      clearConversation: true,
      syncServer: true,
    });

    const contact =
      rawContactsRef.current.find((c) => normalizePhoneDigitsClient(c.phone) === digits) ||
      contactsRef.current.find((c) => normalizePhoneDigitsClient(c.phone) === digits);
    let contactId = contact?.id;

    if (!contactId) {
      contactId = safeId('ct', digits);
      const contactRef = doc(db, 'contacts', contactId);
      const existingContactSnap = await safeGetExistingDoc(contactRef);
      if (existingContactSnap) {
        await updateDoc(
          contactRef,
          stripUndefined({
            name: contactName,
            updatedAt: serverTimestamp(),
          })
        );
      } else {
        try {
          await setDoc(
            contactRef,
            stripUndefined({
              id: contactId,
              ownerId: user.uid,
              memberIds: [user.uid],
              phone: formattedPhone,
              name: contactName,
              tags: ['Outbound Initiated'],
              leadStage: 'New',
              callPermissionStatus: 'none',
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            })
          );
        } catch {
          contactId = safeId('ct', `${digits}_${user.uid.slice(0, 6)}`);
          await setDoc(
            doc(db, 'contacts', contactId),
            stripUndefined({
              id: contactId,
              ownerId: user.uid,
              memberIds: [user.uid],
              phone: formattedPhone,
              name: contactName,
              tags: ['Outbound Initiated'],
              leadStage: 'New',
              callPermissionStatus: 'none',
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            })
          );
        }
      }
    }

    let conversation =
      rawConversationsRef.current.find(
        (c) => c.contactId === contactId || normalizePhoneDigitsClient(c.contactPhone) === digits
      ) ||
      conversationsRef.current.find(
        (c) => c.contactId === contactId || normalizePhoneDigitsClient(c.contactPhone) === digits
      );

    if (!conversation) {
      let convId = safeId('conv', digits);
      let convRef = doc(db, 'conversations', convId);
      const existingConvSnap = await safeGetExistingDoc(convRef);
      const buildConv = (idVal: string): Conversation => ({
        id: idVal,
        ownerId: user.uid,
        memberIds: [user.uid],
        contactId: contactId!,
        contactPhone: formattedPhone,
        contactName,
        assignedAgentId: currentAgent?.uid || user.uid,
        assignedAgentName: currentAgent?.displayName || user.displayName || 'Agent',
        assignedTeam: currentAgent?.team || 'Sales',
        status: 'open',
        unreadCount: 0,
        lastMessagePreview: params.renderedBody.slice(0, 480),
        lastMessageAt: now,
        lastInboundAt: 0,
      });
      if (existingConvSnap) {
        await updateDoc(
          convRef,
          stripUndefined({
            contactName,
            status: 'open',
            lastMessagePreview: params.renderedBody.slice(0, 480),
            lastMessageAt: now,
            updatedAt: serverTimestamp(),
          })
        );
        conversation = {
          ...(existingConvSnap.data() as Conversation),
          contactName,
          status: 'open',
          lastMessagePreview: params.renderedBody.slice(0, 480),
          lastMessageAt: now,
        };
      } else {
        const newConv = buildConv(convId);
        try {
          await setDoc(
            convRef,
            stripUndefined({
              ...newConv,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            })
          );
          conversation = newConv;
        } catch {
          convId = safeId('conv', `${digits}_${user.uid.slice(0, 6)}`);
          convRef = doc(db, 'conversations', convId);
          const fallbackConv = buildConv(convId);
          await setDoc(
            convRef,
            stripUndefined({
              ...fallbackConv,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            })
          );
          conversation = fallbackConv;
        }
      }
    }

    setSelectedConversationId(conversation.id);

    await handleSendMessage({
      conversation,
      mode: 'whatsapp',
      type: isDirectText ? 'text' : 'template',
      body: isDirectText ? (params.textBody || params.renderedBody) : params.renderedBody,
      templateName: isDirectText ? undefined : params.template?.name || 'hello_world',
      templateLanguage: isDirectText ? undefined : params.template?.language || 'en_US',
      templateVariables: isDirectText ? undefined : params.variables,
      templateHeaderMediaUrl: isDirectText ? undefined : params.templateHeaderMediaUrl,
      throwOnError: true,
    });
  };

  const handleAssignAgent = async (
    conversationId: string,
    agentId: string,
    note?: string
  ): Promise<void> => {
    const agent = mergedAgents.find((a) => a.uid === agentId);
    try {
      if (user && isAdmin && !serverConversations.some((c) => c.id === conversationId)) {
        const localConv = mergedConversations.find((c) => c.id === conversationId);
        if (localConv) {
          const linkedContact = mergedContacts.find((c) => c.id === localConv.contactId);
          const linkedMsgs = mergedMessages.filter((m) => m.conversationId === conversationId);
          await apiFetch('/api/workspace/sync', {
            method: 'POST',
            body: JSON.stringify({
              contacts: linkedContact ? [linkedContact] : [],
              conversations: [localConv],
              messages: linkedMsgs,
            }),
          }).catch(() => undefined);
        }
      }

      const transferRes = await apiFetch<{ ok: boolean; conversation: Conversation }>(
        `/api/workspace/conversations/${encodeURIComponent(conversationId)}/transfer`,
        {
          method: 'POST',
          body: JSON.stringify({
            targetAgentId: agentId,
            note,
          }),
        }
      );

      if (user) {
        const convRef = doc(db, 'conversations', conversationId);
        const snap = await safeGetExistingDoc(convRef);
        if (snap) {
          await updateDoc(convRef, {
            assignedAgentId: transferRes.conversation?.assignedAgentId || agent?.uid || '',
            assignedAgentName:
              transferRes.conversation?.assignedAgentName || agent?.displayName || '',
            assignedTeam: transferRes.conversation?.assignedTeam || agent?.team || 'General',
            updatedAt: serverTimestamp(),
          });
        }
      }

      showToast(
        agent
          ? `Assigned & transferred chat to ${agent.displayName}`
          : 'Returned chat to unassigned queue',
        'success'
      );
      await refreshTeamData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to transfer conversation', 'error');
    }
  };

  const handleAutoAssignRoundRobin = async (conversationId: string): Promise<void> => {
    const nextAgent = pickRoundRobinAgent();
    if (!nextAgent) {
      showToast('No online agents available for Round-Robin assignment.', 'error');
      return;
    }
    await handleAssignAgent(conversationId, nextAgent.uid);
  };

  const handleToggleResolve = async (conv: Conversation): Promise<void> => {
    const nextStatus = conv.status === 'resolved' ? 'open' : 'resolved';
    try {
      await apiFetch(
        `/api/workspace/conversations/${encodeURIComponent(conv.id)}/resolve`,
        { method: 'POST' }
      ).catch(() => undefined);

      if (user) {
        const convRef = doc(db, 'conversations', conv.id);
        const snap = await safeGetExistingDoc(convRef);
        if (snap) {
          await updateDoc(convRef, {
            status: nextStatus,
            updatedAt: serverTimestamp(),
          });
        }
        if (nextStatus === 'resolved' && currentAgent) {
          await updateDoc(doc(db, 'users', currentAgent.uid), {
            resolvedCount: (currentAgent.resolvedCount || 0) + 1,
            updatedAt: serverTimestamp(),
          }).catch(() => undefined);
        }
      }
      showToast(
        nextStatus === 'resolved' ? 'Conversation marked resolved.' : 'Conversation reopened.',
        'success'
      );
      await refreshTeamData();
    } catch (err) {
      if (user) {
        handleFirestoreError(err, OperationType.UPDATE, `conversations/${conv.id}`);
      }
      showToast('Unable to update conversation status.', 'error');
    }
  };

  const handleUpdateContact = async (
    contactId: string,
    patch: Partial<Contact>
  ): Promise<void> => {
    const knownContact =
      rawContactsRef.current.find((c) => c.id === contactId) ||
      contactsRef.current.find((c) => c.id === contactId) ||
      serverContacts.find((c) => c.id === contactId);
    const digits = knownContact ? normalizePhoneDigitsClient(knownContact.phone) : '';
    try {
      await apiFetch(`/api/workspace/contacts/${encodeURIComponent(contactId)}`, {
        method: 'PATCH',
        body: JSON.stringify({
          ...patch,
          ...(knownContact?.phone ? { phone: knownContact.phone } : {}),
        }),
      }).catch(() => undefined);

      if (user) {
        const matchingContactIds = new Set<string>([contactId]);
        if (digits) {
          for (const c of rawContactsRef.current) {
            if (normalizePhoneDigitsClient(c.phone) === digits) {
              matchingContactIds.add(c.id);
            }
          }
        }
        for (const cid of matchingContactIds) {
          const ctRef = doc(db, 'contacts', cid);
          const snap = await safeGetExistingDoc(ctRef);
          if (snap) {
            await updateDoc(
              ctRef,
              stripUndefined({
                ...patch,
                updatedAt: serverTimestamp(),
              })
            ).catch(() => undefined);
          }
        }

        if (patch.name) {
          const linkedConvs = rawConversationsRef.current.filter(
            (c) =>
              matchingContactIds.has(c.contactId) ||
              (digits && normalizePhoneDigitsClient(c.contactPhone) === digits)
          );
          for (const conv of linkedConvs) {
            await updateDoc(
              doc(db, 'conversations', conv.id),
              stripUndefined({
                contactName: patch.name.slice(0, 120),
                updatedAt: serverTimestamp(),
              })
            ).catch(() => undefined);
          }
        }
      }
      await refreshTeamData(true);
    } catch (err) {
      if (user) {
        handleFirestoreError(err, OperationType.UPDATE, `contacts/${contactId}`);
      }
      showToast('Unable to update contact.', 'error');
    }
  };

  const handleUpdateCallLog = async (
    callLogId: string,
    patch: { notes?: string; recordingUrl?: string }
  ): Promise<void> => {
    try {
      await apiFetch(`/api/workspace/calls/${encodeURIComponent(callLogId)}`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      }).catch(() => undefined);

      if (user) {
        const clRef = doc(db, 'call_logs', callLogId);
        const snap = await safeGetExistingDoc(clRef);
        if (snap) {
          await updateDoc(clRef, stripUndefined(patch));
        }
      }
      await refreshTeamData();
    } catch (err) {
      if (user) {
        handleFirestoreError(err, OperationType.UPDATE, `call_logs/${callLogId}`);
      }
      throw err;
    }
  };

  const handleCallEnded = async (summary: {
    callId: string;
    contactId?: string;
    contactPhone: string;
    contactName: string;
    direction: 'inbound' | 'outbound';
    status: 'ended' | 'missed' | 'rejected';
    durationSec: number;
    startedAt: number;
  }): Promise<void> => {
    if (!isAuthenticated) return;
    const callDocId = safeId('call', summary.callId);
    const agentName =
      currentAgent?.displayName || user?.displayName || employeeUser?.displayName || 'Agent';

    try {
      await apiFetch('/api/workspace/calls', {
        method: 'POST',
        body: JSON.stringify(summary),
      }).catch(() => undefined);

      if (user) {
        await setDoc(
          doc(db, 'call_logs', callDocId),
          stripUndefined({
            id: callDocId,
            ownerId: user.uid,
            memberIds: [user.uid],
            ...(activePhoneNumberIdRef.current ? { phoneNumberId: activePhoneNumberIdRef.current } : {}),
            ...(activeWhatsAppAccountIdRef.current ? { whatsappAccountId: activeWhatsAppAccountIdRef.current } : {}),
            callId: summary.callId,
            ...(summary.contactId ? { contactId: summary.contactId } : {}),
            contactPhone: summary.contactPhone,
            contactName: summary.contactName.slice(0, 120),
            agentId: user.uid,
            agentName: agentName.slice(0, 120),
            direction: summary.direction,
            status: summary.status,
            durationSec: summary.durationSec,
            startedAt: summary.startedAt,
            endedAt: Date.now(),
            createdAt: serverTimestamp(),
          })
        );

        // Also log inside customer's chat timeline
        const matchedConv = conversations.find(
          (c) =>
            c.contactId === summary.contactId ||
            c.contactPhone.replace(/[^\d]/g, '') === summary.contactPhone.replace(/[^\d]/g, '')
        );
        if (matchedConv) {
          const msgId = safeId('callevt', summary.callId);
          const mins = Math.floor(summary.durationSec / 60);
          const secs = summary.durationSec % 60;
          const durLabel = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
          const label =
            summary.status === 'ended'
              ? `${summary.direction === 'inbound' ? 'Inbound' : 'Outbound'} WhatsApp voice call · ${durLabel} (${agentName})`
              : `${summary.status === 'rejected' ? 'Rejected' : 'Missed'} WhatsApp voice call`;

          await setDoc(
            doc(db, 'messages', msgId),
            stripUndefined({
              id: msgId,
              ownerId: user.uid,
              memberIds: [user.uid],
              conversationId: matchedConv.id,
              direction: 'call_event',
              type: 'call_log',
              body: label,
              status: 'received',
              senderId: user.uid,
              senderName: agentName.slice(0, 120),
              timestamp: Date.now(),
              createdAt: serverTimestamp(),
            })
          );
        }

        if (summary.status === 'ended' && currentAgent) {
          await updateDoc(doc(db, 'users', currentAgent.uid), {
            callsHandled: (currentAgent.callsHandled || 0) + 1,
            updatedAt: serverTimestamp(),
          }).catch(() => undefined);
        }
      }
      await refreshTeamData();
    } catch (err) {
      if (user) {
        handleFirestoreError(err, OperationType.CREATE, `call_logs/${callDocId}`);
      }
    }
  };

  const handleSaveFlow = async (updated: IvrFlow): Promise<void> => {
    try {
      await updateDoc(
        doc(db, 'flows', updated.id),
        stripUndefined({
          name: updated.name,
          enabled: updated.enabled,
          triggerKeywords: updated.triggerKeywords,
          businessHours: updated.businessHours,
          outOfOfficeMessage: updated.outOfOfficeMessage,
          nodes: updated.nodes,
          edges: updated.edges,
          keywordRules: (updated.keywordRules || []).slice(0, 50),
          ...(updated.greetingMessage ? { greetingMessage: updated.greetingMessage } : {}),
          ...(updated.aiAutoReply ? { aiAutoReply: updated.aiAutoReply } : {}),
          updatedAt: serverTimestamp(),
        })
      );
      await apiFetch('/api/flows/sync', {
        method: 'POST',
        body: JSON.stringify({ flow: updated }),
      });
      showToast('IVR Flow & AI Auto-Reply rules published to live webhook engine.', 'success');
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `flows/${updated.id}`);
    }
  };

  const handleSyncTemplates = async (silent = false): Promise<void> => {
    if (!user) return;
    try {
      const res = await apiFetch<{
        mode: string;
        templates: Array<{
          metaTemplateId?: string;
          name: string;
          category: 'MARKETING' | 'UTILITY' | 'AUTHENTICATION';
          language: string;
          status: string;
          rejectedReason?: string;
          qualityScore?: string;
          headerFormat?: string;
          headerText?: string;
          bodyText: string;
          footerText?: string;
          buttons?: TemplateButton[];
          sampleValues?: string[];
          variableCount: number;
        }>;
      }>('/api/whatsapp/templates/sync');

      const liveKeys = new Set(
        res.templates.map((t) => `${t.name}::${t.language || 'en_US'}`)
      );
      for (const tpl of res.templates) {
        await upsertSyncedTemplateToFirestore(tpl);
      }
      if (res.mode === 'live' && liveKeys.size > 0) {
        for (const existing of templatesRef.current) {
          const key = `${existing.name}::${existing.language || 'en_US'}`;
          if (!liveKeys.has(key) && !existing.id.startsWith('builtin_')) {
            await deleteDoc(doc(db, 'templates', existing.id)).catch(() => undefined);
          }
        }
      }
      if (!silent) {
        showToast(
          `Synced ${res.templates.length} Meta WABA templates (${res.mode} mode).`,
          'success'
        );
      }
    } catch (err) {
      if (!silent) {
        showToast(err instanceof Error ? err.message : 'Template sync failed', 'error');
      }
    }
  };

  const handleCreateTemplate = async (payload: CreateTemplatePayload): Promise<void> => {
    if (!user) return;
    const res = await apiFetch<{
      ok: boolean;
      mode: string;
      template: {
        metaTemplateId?: string;
        name: string;
        category: 'MARKETING' | 'UTILITY' | 'AUTHENTICATION';
        language: string;
        status: string;
        headerFormat?: string;
        headerText?: string;
        bodyText: string;
        footerText?: string;
        buttons?: TemplateButton[];
        sampleValues?: string[];
        variableCount: number;
      };
    }>('/api/whatsapp/templates', {
      method: 'POST',
      body: JSON.stringify(payload),
    });

    await upsertSyncedTemplateToFirestore(res.template);
    showToast(
      `Template "${res.template.name}" submitted to Meta (${res.template.status}).`,
      'success'
    );
  };

  const handleDeleteTemplate = async (tpl: MessageTemplate): Promise<void> => {
    if (!user) return;
    try {
      const querySuffix = tpl.metaTemplateId
        ? `?hsmId=${encodeURIComponent(tpl.metaTemplateId)}`
        : '';
      await apiFetch(`/api/whatsapp/templates/${encodeURIComponent(tpl.name)}${querySuffix}`, {
        method: 'DELETE',
      });
      await deleteDoc(doc(db, 'templates', tpl.id));
      showToast(`Deleted template "${tpl.name}" from Meta & workspace.`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to delete template', 'error');
      throw err;
    }
  };

  const handleCreateContact = async (params: {
    phone: string;
    name: string;
    company?: string;
    leadStage?: LeadStage;
    tags?: string[];
  }): Promise<void> => {
    if (!user) return;
    let digits = params.phone.replace(/[^\d]/g, '');
    if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
    if (digits.length === 10 && /^[6-9]/.test(digits)) digits = `91${digits}`;
    if (digits.length < 8 || digits.length > 16) {
      showToast('Enter a valid phone number with country code (e.g., 919266424088).', 'error');
      return;
    }

    const formattedPhone = `+${digits}`;
    const existingRaw = rawContactsRef.current.find(
      (c) => normalizePhoneDigitsClient(c.phone) === digits
    );
    let contactId = existingRaw?.id || safeId('ct', digits);
    clearClientTombstones({
      phone: formattedPhone,
      contactId,
      clearContact: true,
      clearConversation: false,
      syncServer: true,
    });
    const contactRef = doc(db, 'contacts', contactId);
    const existingSnap = await safeGetExistingDoc(contactRef);
    const cleanName = params.name.trim().slice(0, 120) || formattedPhone;
    const cleanCompany = params.company?.trim().slice(0, 120) || undefined;
    const cleanTags = (params.tags || []).map((t) => t.trim().slice(0, 30)).filter(Boolean).slice(0, 15);
    const cleanStage: LeadStage = params.leadStage || 'New';

    if (existingSnap) {
      await updateDoc(
        contactRef,
        stripUndefined({
          name: cleanName,
          ...(cleanCompany ? { company: cleanCompany } : {}),
          leadStage: cleanStage,
          tags: cleanTags.length > 0 ? cleanTags : undefined,
          updatedAt: serverTimestamp(),
        })
      );
      showToast(`Updated contact "${cleanName}".`, 'success');
    } else {
      try {
        await setDoc(
          contactRef,
          stripUndefined({
            id: contactId,
            ownerId: user.uid,
            memberIds: [user.uid],
            phone: formattedPhone,
            name: cleanName,
            ...(cleanCompany ? { company: cleanCompany } : {}),
            tags: cleanTags,
            leadStage: cleanStage,
            callPermissionStatus: 'none',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          })
        );
      } catch {
        contactId = safeId('ct', `${digits}_${user.uid.slice(0, 6)}`);
        await setDoc(
          doc(db, 'contacts', contactId),
          stripUndefined({
            id: contactId,
            ownerId: user.uid,
            memberIds: [user.uid],
            phone: formattedPhone,
            name: cleanName,
            ...(cleanCompany ? { company: cleanCompany } : {}),
            tags: cleanTags,
            leadStage: cleanStage,
            callPermissionStatus: 'none',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          })
        );
      }
      showToast(`Added contact "${cleanName}" to CRM.`, 'success');
    }
  };

  const handleBulkImportContacts = async (
    rows: Array<{ phone: string; name: string; company?: string; tags?: string[] }>
  ): Promise<void> => {
    if (!user) return;
    let imported = 0;
    for (const row of rows.slice(0, 200)) {
      let digits = row.phone.replace(/[^\d]/g, '');
      if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
      if (digits.length === 10 && /^[6-9]/.test(digits)) digits = `91${digits}`;
      if (digits.length < 8 || digits.length > 16) continue;

      const formattedPhone = `+${digits}`;
      const existingRaw = rawContactsRef.current.find(
        (c) => normalizePhoneDigitsClient(c.phone) === digits
      );
      let contactId = existingRaw?.id || safeId('ct', digits);
      clearClientTombstones({
        phone: formattedPhone,
        contactId,
        clearContact: true,
        clearConversation: false,
        syncServer: true,
      });
      const contactRef = doc(db, 'contacts', contactId);
      const existingSnap = await safeGetExistingDoc(contactRef);
      const cleanName = row.name.trim().slice(0, 120) || formattedPhone;
      const cleanCompany = row.company?.trim().slice(0, 120) || undefined;
      const cleanTags = (row.tags || ['CSV Import'])
        .map((t) => t.trim().slice(0, 30))
        .filter(Boolean)
        .slice(0, 15);

      if (existingSnap) {
        await updateDoc(
          contactRef,
          stripUndefined({
            name: cleanName,
            ...(cleanCompany ? { company: cleanCompany } : {}),
            updatedAt: serverTimestamp(),
          })
        );
      } else {
        try {
          await setDoc(
            contactRef,
            stripUndefined({
              id: contactId,
              ownerId: user.uid,
              memberIds: [user.uid],
              phone: formattedPhone,
              name: cleanName,
              ...(cleanCompany ? { company: cleanCompany } : {}),
              tags: cleanTags,
              leadStage: 'New',
              callPermissionStatus: 'none',
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            })
          );
        } catch {
          contactId = safeId('ct', `${digits}_${user.uid.slice(0, 6)}`);
          await setDoc(
            doc(db, 'contacts', contactId),
            stripUndefined({
              id: contactId,
              ownerId: user.uid,
              memberIds: [user.uid],
              phone: formattedPhone,
              name: cleanName,
              ...(cleanCompany ? { company: cleanCompany } : {}),
              tags: cleanTags,
              leadStage: 'New',
              callPermissionStatus: 'none',
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            })
          );
        }
      }
      imported += 1;
    }
    showToast(`Imported ${imported} contact${imported === 1 ? '' : 's'} into CRM.`, 'success');
  };

  const handleDeleteContact = async (contact: Contact): Promise<void> => {
    if (!user && !employeeUser) return;

    const digits = normalizePhoneDigitsClient(contact.phone);
    const allKnownContacts = [
      ...rawContactsRef.current,
      ...contactsRef.current,
      ...serverContacts,
    ];
    const matchedContactIdSet = new Set<string>([contact.id]);
    if (digits) {
      matchedContactIdSet.add(safeId('ct', digits));
      if (user) matchedContactIdSet.add(safeId('ct', `${digits}_${user.uid.slice(0, 6)}`));
    }
    for (const c of allKnownContacts) {
      if (c.id === contact.id || (digits && normalizePhoneDigitsClient(c.phone) === digits)) {
        matchedContactIdSet.add(c.id);
      }
    }
    const matchedContactIds = Array.from(matchedContactIdSet);
    const deletedAt = Date.now();

    // Capture EVERY raw Firestore doc ID (including duplicates hidden by merged refs) BEFORE optimistic setState
    const fsContactIdSet = new Set<string>(matchedContactIds);
    for (const c of rawContactsRef.current) {
      if (
        matchedContactIdSet.has(c.id) ||
        (digits && normalizePhoneDigitsClient(c.phone) === digits)
      ) {
        fsContactIdSet.add(c.id);
      }
    }
    const fsContactIds = Array.from(fsContactIdSet);

    // Immediately tombstone (persisted in localStorage) & optimistically remove across local + server state
    recordLocalTombstones({
      contactIds: fsContactIds,
      contactPhones: digits ? [digits] : [],
      deletedAt,
    });

    const keepContact = (c: Contact) =>
      !fsContactIdSet.has(c.id) && (!digits || normalizePhoneDigitsClient(c.phone) !== digits);
    setContacts((prev) => prev.filter(keepContact));
    setServerContacts((prev) => prev.filter(keepContact));
    setRtdbContacts((prev) => prev.filter(keepContact));

    try {
      const qs = new URLSearchParams();
      if (contact.phone) qs.set('phone', contact.phone);
      await apiFetch(
        `/api/contacts/${encodeURIComponent(contact.id)}${qs.toString() ? `?${qs.toString()}` : ''}`,
        { method: 'DELETE' }
      );

      if (user && fsContactIds.length > 0) {
        const results = await Promise.allSettled(
          fsContactIds.map((id) => deleteDoc(doc(db, 'contacts', id)))
        );
        const permErrors = results.filter(
          (r): r is PromiseRejectedResult =>
            r.status === 'rejected' && !/not-found/i.test(String(r.reason))
        );
        if (permErrors.length > 0) {
          console.warn('Some Firestore contact docs could not be deleted:', permErrors[0].reason);
        }
      }

      showToast(`Deleted contact "${contact.name}".`, 'success');
      void refreshTeamData(true);
    } catch (err) {
      if (user) {
        handleFirestoreError(err, OperationType.DELETE, `contacts/${contact.id}`);
      }
      showToast('Unable to delete this contact.', 'error');
    }
  };

  const handleOpenChatForContact = async (contact: Contact): Promise<void> => {
    if (!user) return;
    const digits = normalizePhoneDigitsClient(contact.phone);
    clearClientTombstones({
      phone: contact.phone,
      contactId: contact.id,
      clearContact: true,
      clearConversation: true,
      syncServer: true,
    });
    const existingConv =
      mergedConversations.find(
        (c) => c.contactId === contact.id || normalizePhoneDigitsClient(c.contactPhone) === digits
      ) ||
      rawConversationsRef.current.find(
        (c) => c.contactId === contact.id || normalizePhoneDigitsClient(c.contactPhone) === digits
      );
    if (existingConv) {
      setSelectedConversationId(existingConv.id);
      setActiveTab('inbox');
      return;
    }

    const now = Date.now();
    let convId = safeId('conv', digits);
    clearClientTombstones({
      phone: contact.phone,
      contactId: contact.id,
      conversationId: convId,
      clearContact: true,
      clearConversation: true,
      syncServer: true,
    });
    let convRef = doc(db, 'conversations', convId);
    const existingSnap = await safeGetExistingDoc(convRef);
    if (!existingSnap) {
      const buildConv = (idVal: string) =>
        stripUndefined({
          id: idVal,
          ownerId: user.uid,
          memberIds: [user.uid],
          contactId: contact.id,
          contactPhone: contact.phone,
          contactName: contact.name.slice(0, 120),
          assignedAgentId: currentAgent?.uid || user.uid,
          assignedAgentName: currentAgent?.displayName || user.displayName || 'Agent',
          assignedTeam: currentAgent?.team || 'Sales',
          status: 'open',
          unreadCount: 0,
          lastMessagePreview: 'Chat opened from Contacts CRM',
          lastMessageAt: now,
          lastInboundAt: 0,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      try {
        await setDoc(convRef, buildConv(convId));
      } catch {
        convId = safeId('conv', `${digits}_${user.uid.slice(0, 6)}`);
        convRef = doc(db, 'conversations', convId);
        await setDoc(convRef, buildConv(convId));
      }
    }
    setSelectedConversationId(convId);
    setActiveTab('inbox');
  };

  const handleLaunchCampaign = async (params: {
    name: string;
    template: MessageTemplate;
    targetSummary: string;
    recipients: Array<{ phone: string; name: string; variables: string[] }>;
    scheduledAt?: number;
  }): Promise<void> => {
    if (!user) return;
    const campId = safeId('camp', String(Date.now()));
    const isScheduled = Boolean(params.scheduledAt && params.scheduledAt > Date.now());

    try {
      await setDoc(
        doc(db, 'campaigns', campId),
        stripUndefined({
          id: campId,
          ownerId: user.uid,
          memberIds: [user.uid],
          name: params.name.slice(0, 150),
          templateName: params.template.name,
          targetSummary: params.targetSummary.slice(0, 200),
          recipientCount: params.recipients.length,
          sentCount: 0,
          deliveredCount: 0,
          readCount: 0,
          failedCount: 0,
          status: isScheduled ? 'scheduled' : 'running',
          ...(params.scheduledAt ? { scheduledAt: params.scheduledAt } : {}),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );

      if (!isScheduled) {
        await apiFetch('/api/campaigns/dispatch', {
          method: 'POST',
          body: JSON.stringify({
            campaignId: campId,
            templateName: params.template.name,
            language: params.template.language,
            recipients: params.recipients,
          }),
        });
        showToast(
          `Broadcast "${params.name}" queued for ${params.recipients.length} recipients.`,
          'success'
        );
      } else {
        showToast(`Broadcast "${params.name}" scheduled.`, 'success');
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Campaign launch failed', 'error');
    }
  };

  const handleRunScheduledCampaign = async (campaign: BroadcastCampaign): Promise<void> => {
    if (!user) return;
    try {
      const matchedTpl = mergedTemplates.find((t) => t.name === campaign.templateName);
      const tagMatch = campaign.targetSummary?.match(/^Tag:\s*([^(]+)/i);
      const tagName = tagMatch ? tagMatch[1].trim() : null;
      const audienceContacts = tagName
        ? mergedContacts.filter((c) => (c.tags || []).includes(tagName))
        : mergedContacts;
      const recipients = audienceContacts.map((c) => ({
        phone: c.phone,
        name: c.name,
        variables:
          matchedTpl && matchedTpl.variableCount > 0
            ? Array.from({ length: matchedTpl.variableCount }, (_, idx) =>
                idx === 0 ? c.name : new Date().toLocaleDateString()
              )
            : [],
      }));

      if (recipients.length === 0) {
        showToast('No matching CRM contacts found to dispatch this campaign.', 'error');
        return;
      }

      await updateDoc(
        doc(db, 'campaigns', campaign.id),
        stripUndefined({
          status: 'running',
          updatedAt: serverTimestamp(),
        })
      );

      await apiFetch('/api/campaigns/dispatch', {
        method: 'POST',
        body: JSON.stringify({
          campaignId: campaign.id,
          templateName: campaign.templateName,
          language: matchedTpl?.language || 'en_US',
          recipients,
        }),
      });
      showToast(
        `Scheduled broadcast "${campaign.name}" is now dispatching to ${recipients.length} recipients.`,
        'success'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to start scheduled campaign', 'error');
    }
  };

  const handleUpdateWorkspaceSettings = async (
    patch: Partial<WorkspaceSettings>
  ): Promise<void> => {
    if (!settings) return;
    try {
      await updateDoc(
        doc(db, 'settings', settings.id),
        stripUndefined({
          ...patch,
          updatedAt: serverTimestamp(),
        })
      );
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `settings/${settings.id}`);
    }
  };

  const handleUpdateAgentStatus = async (status: AgentStatus): Promise<void> => {
    if (employeeUser && !user) {
      try {
        await apiFetch(`/api/employees/${encodeURIComponent(employeeUser.uid)}`, {
          method: 'PATCH',
          body: JSON.stringify({ status }),
        });
        setEmployeeUser((prev) => (prev ? { ...prev, status } : null));
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Unable to update status', 'error');
      }
      return;
    }
    if (!currentAgent) return;
    try {
      await updateDoc(doc(db, 'users', currentAgent.uid), {
        status,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `users/${currentAgent.uid}`);
    }
  };

  const handleUpdateAgentRole = async (agentUid: string, role: UserRole): Promise<void> => {
    const isBackendEmployee = employees.some((e) => e.uid === agentUid);
    if (isBackendEmployee) {
      await handleUpdateEmployee(agentUid, { role });
      return;
    }
    try {
      await updateDoc(doc(db, 'users', agentUid), {
        role,
        updatedAt: serverTimestamp(),
      });
      showToast(`Updated role to ${role.replace('_', ' ')}.`, 'success');
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `users/${agentUid}`);
    }
  };

  if (!authReady || bootstrapping) {
    return (
      <div className="min-h-screen bg-[#F4F7FC] dark:bg-[#070B14] flex items-center justify-center p-6">
        <div className="card-3d rounded-2xl px-8 py-7 text-center space-y-3 animate-modal-pop">
          <div className="w-11 h-11 rounded-xl brand-cube-3d text-white font-bold text-lg flex items-center justify-center mx-auto">
            V
          </div>
          <p className="text-xs font-semibold text-slate-600 dark:text-slate-300">
            Connecting VoxCloud workspace...
          </p>
        </div>
      </div>
    );
  }

  if (!isAuthenticated) {
    return (
      <AuthGate
        onEmployeeAuthenticated={(empUser, token) => {
          setUnauthorizedLoginEmail(null);
          handleEmployeeAuthenticated(empUser, token);
        }}
        unauthorizedLoginEmail={unauthorizedLoginEmail}
        onDismissUnauthorized={() => setUnauthorizedLoginEmail(null)}
      />
    );
  }

  const pendingTemplateCount = mergedTemplates.filter(
    (t) => t.status === 'PENDING' || t.status === 'IN_APPEAL'
  ).length;

  type NavTone = 'emerald' | 'blue' | 'indigo' | 'sky' | 'teal' | 'amber' | 'rose' | 'orange' | 'slate';

  const navToneStyles: Record<
    NavTone,
    {
      activeRow: string;
      activePod: string;
      idlePod: string;
      bottomActive: string;
      bottomBar: string;
      countText: string;
    }
  > = {
    emerald: {
      activeRow:
        'nav-tab-3d-active bg-emerald-50/90 dark:bg-emerald-950/50 border-emerald-200/90 dark:border-emerald-500/50 text-emerald-900 dark:text-emerald-100',
      activePod:
        'bg-gradient-to-b from-emerald-500 to-emerald-600 text-white border-emerald-500 shadow-[0_2.5px_0_#065f46]',
      idlePod:
        'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-600 dark:text-emerald-400 border-emerald-100 dark:border-emerald-800/60',
      bottomActive: 'text-emerald-700 dark:text-emerald-400',
      bottomBar: 'bg-emerald-500',
      countText: 'bg-emerald-600 text-white',
    },
    blue: {
      activeRow:
        'nav-tab-3d-active bg-blue-50/90 dark:bg-blue-950/50 border-blue-200/90 dark:border-blue-500/50 text-blue-900 dark:text-blue-100',
      activePod:
        'bg-gradient-to-b from-blue-500 to-blue-600 text-white border-blue-500 shadow-[0_2.5px_0_#1e3a8a]',
      idlePod:
        'bg-blue-50 dark:bg-blue-950/50 text-blue-600 dark:text-blue-400 border-blue-100 dark:border-blue-800/60',
      bottomActive: 'text-blue-700 dark:text-blue-400',
      bottomBar: 'bg-blue-500',
      countText: 'bg-blue-600 text-white',
    },
    indigo: {
      activeRow:
        'nav-tab-3d-active bg-indigo-50/90 dark:bg-indigo-950/50 border-indigo-200/90 dark:border-indigo-500/50 text-indigo-900 dark:text-indigo-100',
      activePod:
        'bg-gradient-to-b from-indigo-500 to-indigo-600 text-white border-indigo-500 shadow-[0_2.5px_0_#312e81]',
      idlePod:
        'bg-indigo-50 dark:bg-indigo-950/50 text-indigo-600 dark:text-indigo-400 border-indigo-100 dark:border-indigo-800/60',
      bottomActive: 'text-indigo-700 dark:text-indigo-400',
      bottomBar: 'bg-indigo-500',
      countText: 'bg-indigo-600 text-white',
    },
    sky: {
      activeRow:
        'nav-tab-3d-active bg-sky-50/90 dark:bg-sky-950/50 border-sky-200/90 dark:border-sky-500/50 text-sky-900 dark:text-sky-100',
      activePod:
        'bg-gradient-to-b from-sky-500 to-sky-600 text-white border-sky-500 shadow-[0_2.5px_0_#075985]',
      idlePod:
        'bg-sky-50 dark:bg-sky-950/50 text-sky-600 dark:text-sky-400 border-sky-100 dark:border-sky-800/60',
      bottomActive: 'text-sky-700 dark:text-sky-400',
      bottomBar: 'bg-sky-500',
      countText: 'bg-sky-600 text-white',
    },
    teal: {
      activeRow:
        'nav-tab-3d-active bg-teal-50/90 dark:bg-teal-950/50 border-teal-200/90 dark:border-teal-500/50 text-teal-900 dark:text-teal-100',
      activePod:
        'bg-gradient-to-b from-teal-500 to-teal-600 text-white border-teal-500 shadow-[0_2.5px_0_#115e59]',
      idlePod:
        'bg-teal-50 dark:bg-teal-950/50 text-teal-600 dark:text-teal-400 border-teal-100 dark:border-teal-800/60',
      bottomActive: 'text-teal-700 dark:text-teal-400',
      bottomBar: 'bg-teal-500',
      countText: 'bg-teal-600 text-white',
    },
    amber: {
      activeRow:
        'nav-tab-3d-active bg-amber-50/90 dark:bg-amber-950/50 border-amber-200/90 dark:border-amber-500/50 text-amber-900 dark:text-amber-100',
      activePod:
        'bg-gradient-to-b from-amber-500 to-amber-600 text-white border-amber-500 shadow-[0_2.5px_0_#92400e]',
      idlePod:
        'bg-amber-50 dark:bg-amber-950/50 text-amber-600 dark:text-amber-400 border-amber-100 dark:border-amber-800/60',
      bottomActive: 'text-amber-700 dark:text-amber-400',
      bottomBar: 'bg-amber-500',
      countText: 'bg-amber-600 text-white',
    },
    rose: {
      activeRow:
        'nav-tab-3d-active bg-rose-50/90 dark:bg-rose-950/50 border-rose-200/90 dark:border-rose-500/50 text-rose-900 dark:text-rose-100',
      activePod:
        'bg-gradient-to-b from-rose-500 to-rose-600 text-white border-rose-500 shadow-[0_2.5px_0_#9f1239]',
      idlePod:
        'bg-rose-50 dark:bg-rose-950/50 text-rose-600 dark:text-rose-400 border-rose-100 dark:border-rose-800/60',
      bottomActive: 'text-rose-700 dark:text-rose-400',
      bottomBar: 'bg-rose-500',
      countText: 'bg-rose-600 text-white',
    },
    orange: {
      activeRow:
        'nav-tab-3d-active bg-orange-50/90 dark:bg-orange-950/50 border-orange-200/90 dark:border-orange-500/50 text-orange-900 dark:text-orange-100',
      activePod:
        'bg-gradient-to-b from-orange-500 to-orange-600 text-white border-orange-500 shadow-[0_2.5px_0_#9a3412]',
      idlePod:
        'bg-orange-50 dark:bg-orange-950/50 text-orange-600 dark:text-orange-400 border-orange-100 dark:border-orange-800/60',
      bottomActive: 'text-orange-700 dark:text-orange-400',
      bottomBar: 'bg-orange-500',
      countText: 'bg-orange-600 text-white',
    },
    slate: {
      activeRow:
        'nav-tab-3d-active bg-slate-100/90 dark:bg-slate-800/90 border-slate-300/90 dark:border-slate-500/60 text-slate-900 dark:text-slate-100',
      activePod:
        'bg-gradient-to-b from-slate-600 to-slate-700 text-white border-slate-600 shadow-[0_2.5px_0_#0f172a]',
      idlePod:
        'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700',
      bottomActive: 'text-slate-800 dark:text-slate-200',
      bottomBar: 'bg-slate-500',
      countText: 'bg-slate-700 text-white',
    },
  };

  const allNavItems: Array<{
    id: ActiveTab;
    label: string;
    shortLabel: string;
    icon: React.ReactNode;
    tone: NavTone;
    count?: number;
    adminOnly?: boolean;
  }> = [
    {
      id: 'inbox',
      label: isAdmin ? 'Shared Inbox' : 'My Assigned Inbox',
      shortLabel: 'Inbox',
      icon: <Inbox className="w-4 h-4" />,
      tone: 'emerald',
      count: totalUnreadCount > 0 ? totalUnreadCount : undefined,
    },
    {
      id: 'meetings',
      label: 'Team Meetings',
      shortLabel: 'Meet',
      icon: <Video className="w-4 h-4" />,
      tone: 'blue',
    },
    {
      id: 'team',
      label: 'Team & Employees',
      shortLabel: 'Team',
      icon: <UserCog className="w-4 h-4" />,
      tone: 'indigo',
      count: employees.length > 0 ? employees.length : undefined,
      adminOnly: true,
    },
    {
      id: 'contacts',
      label: 'Contacts CRM',
      shortLabel: 'Contacts',
      icon: <Users className="w-4 h-4" />,
      tone: 'sky',
      adminOnly: true,
    },
    {
      id: 'calls',
      label: isAdmin ? 'Call Logs' : 'My Call Logs',
      shortLabel: 'Calls',
      icon: <PhoneCall className="w-4 h-4" />,
      tone: 'teal',
    },
    {
      id: 'templates',
      label: 'Templates Studio',
      shortLabel: 'Templates',
      icon: <LayoutTemplate className="w-4 h-4" />,
      tone: 'amber',
      count: pendingTemplateCount > 0 ? pendingTemplateCount : undefined,
      adminOnly: true,
    },
    {
      id: 'flows',
      label: 'IVR Flow Builder',
      shortLabel: 'Flows',
      icon: <GitBranch className="w-4 h-4" />,
      tone: 'rose',
      adminOnly: true,
    },
    {
      id: 'campaigns',
      label: 'Broadcasts',
      shortLabel: 'Broadcasts',
      icon: <Megaphone className="w-4 h-4" />,
      tone: 'orange',
      adminOnly: true,
    },
    {
      id: 'analytics',
      label: 'Analytics',
      shortLabel: 'Analytics',
      icon: <BarChart3 className="w-4 h-4" />,
      tone: 'blue',
      adminOnly: true,
    },
    {
      id: 'hub',
      label: 'Webhook Hub',
      shortLabel: 'Hub',
      icon: <Webhook className="w-4 h-4" />,
      tone: 'emerald',
      adminOnly: true,
    },
    {
      id: 'settings',
      label: 'Meta API Settings',
      shortLabel: 'Settings',
      icon: <Settings className="w-4 h-4" />,
      tone: 'slate',
      adminOnly: true,
    },
  ];

  const navItems = allNavItems.filter((item) => !item.adminOnly || isAdmin);
  const activeNavItem = navItems.find((item) => item.id === activeTab) || navItems[0];
  const mobilePrimaryTabIds: ActiveTab[] = isAdmin
    ? ['inbox', 'calls', 'meetings', 'contacts']
    : ['inbox', 'meetings', 'calls'];
  const mobileBottomItems = mobilePrimaryTabIds
    .map((id) => navItems.find((item) => item.id === id))
    .filter((item): item is (typeof navItems)[number] => Boolean(item));

  const pageTitleMap: Record<ActiveTab, string> = {
    inbox: isAdmin ? 'Multi-Agent Shared Team Inbox' : 'My Assigned WhatsApp Inbox',
    meetings: 'Inbuilt Group Meeting & Video Conference Rooms',
    team: 'Team & Employee Management (Access, Roles & Audit Trail)',
    templates: 'Meta WhatsApp Templates Studio & Approval Tracker',
    contacts: 'WhatsApp Contacts CRM & Lead Pipeline',
    calls: 'WhatsApp Business Voice Call Logs & Recordings',
    flows: 'Visual Chatbot & Interactive IVR Flow Builder',
    campaigns: 'Broadcast Campaigns & WABA Templates',
    analytics: 'Messaging Analytics & Leaderboard',
    hub: 'WhatsApp Webhook Hub & Multi-App Dispatcher',
    settings: 'Meta Cloud API & Business Profile Settings',
  };

  const handleSelectNavTab = (tabId: ActiveTab): void => {
    setActiveTab(tabId);
    setMobileSidebarOpen(false);
  };

  const agentDisplayName =
    currentAgent?.displayName || user?.displayName || employeeUser?.displayName || 'Agent';
  const agentRoleTeam = `${(currentAgent?.role || employeeUser?.role || 'agent').replace('_', ' ')} · ${
    currentAgent?.team || employeeUser?.team || 'Sales'
  }`;
  const agentStatusValue = currentAgent?.status || employeeUser?.status || 'online';

  return (
    <div className="h-[100dvh] flex bg-[#F4F7FC] dark:bg-[#070B14] text-slate-900 dark:text-slate-100 overflow-hidden">
      {/* Mobile Slide-Over Navigation Drawer + Backdrop */}
      {mobileSidebarOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <button
            type="button"
            aria-label="Close navigation menu"
            onClick={() => setMobileSidebarOpen(false)}
            className="fixed inset-0 bg-slate-950/70 backdrop-blur-[2px] cursor-pointer"
          />
          <aside className="relative w-[290px] max-w-[84vw] h-full rail-3d border-r border-[#DCE7F4] dark:border-slate-800 flex flex-col justify-between z-10 animate-drawer-left overflow-y-auto">
            <div>
              <div className="h-14 px-4 bg-gradient-to-r from-emerald-50/70 via-sky-50/70 to-white dark:from-emerald-950/40 dark:via-sky-950/30 dark:to-[#0E1525] border-b border-[#E2EBF6] dark:border-slate-800 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="w-8 h-8 rounded-xl brand-cube-3d text-white font-bold text-sm flex items-center justify-center shrink-0">
                    V
                  </div>
                  <span className="text-base font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap">
                    VoxCloud
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setMobileSidebarOpen(false)}
                  aria-label="Close menu"
                  className="btn-4d-icon min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-slate-600 dark:text-slate-300 cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <nav className="p-3 space-y-1.5" aria-label="Mobile Workspace Navigation">
                {navItems.map((item) => {
                  const active = activeTab === item.id;
                  const tone = navToneStyles[item.tone];
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => handleSelectNavTab(item.id)}
                      aria-current={active ? 'page' : undefined}
                      className={`w-full min-h-[44px] flex items-center justify-between px-3 py-2 rounded-xl text-xs whitespace-nowrap cursor-pointer border transition-all ${
                        active
                          ? `${tone.activeRow} font-semibold`
                          : 'nav-tab-3d border-transparent text-slate-700 dark:text-slate-300 font-medium'
                      }`}
                    >
                      <span className="inline-flex items-center gap-3 min-w-0">
                        <span
                          className={`w-8 h-8 rounded-lg border flex items-center justify-center shrink-0 transition-colors ${
                            active ? tone.activePod : tone.idlePod
                          }`}
                        >
                          {item.icon}
                        </span>
                        <span className="truncate">{item.label}</span>
                      </span>
                      {item.count !== undefined && (
                        <span
                          className={`font-mono tabular-nums text-[11px] font-bold px-2 py-0.5 rounded-md ${
                            active
                              ? tone.countText
                              : 'text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-800'
                          }`}
                        >
                          {item.count}
                        </span>
                      )}
                    </button>
                  );
                })}
              </nav>

              {isAdmin && (
                <div className="px-3 mt-1 pt-3 border-t border-[#E6EDF6] dark:border-slate-800">
                  <button
                    type="button"
                    onClick={() => {
                      setMobileSidebarOpen(false);
                      setSimulatorOpen(true);
                    }}
                    className="btn-4d-primary w-full min-h-[44px] flex items-center justify-center gap-2 px-3.5 py-2.5 text-xs font-semibold rounded-xl cursor-pointer whitespace-nowrap"
                  >
                    <FlaskConical className="w-4 h-4 shrink-0" />
                    Webhook Simulator
                  </button>
                </div>
              )}
            </div>

            {/* Mobile Drawer Agent Presence & Sign Out */}
            <div className="p-3 border-t border-[#E6EDF6] dark:border-slate-800 bg-[#F8FAFD] dark:bg-[#090F1D] pb-safe">
              <div className="card-3d rounded-xl p-3 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-emerald-500 to-sky-600 text-white font-bold text-xs flex items-center justify-center shrink-0">
                      {agentDisplayName.slice(0, 2).toUpperCase()}
                    </div>
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-slate-900 dark:text-white truncate">
                        {agentDisplayName}
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 capitalize truncate">
                        {agentRoleTeam}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleSignOut()}
                    className="btn-4d-icon min-h-[40px] min-w-[40px] flex items-center justify-center text-slate-500 dark:text-slate-300 hover:text-red-500 rounded-lg cursor-pointer shrink-0"
                    title="Sign Out"
                  >
                    <LogOut className="w-4 h-4" />
                  </button>
                </div>

                <select
                  value={agentStatusValue}
                  onChange={(e) => void handleUpdateAgentStatus(e.target.value as AgentStatus)}
                  className="input-3d w-full min-h-[40px] px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 rounded-lg"
                >
                  <option value="online">Status: Online (Routing Active)</option>
                  <option value="busy">Status: Busy (In Call / Wrap-up)</option>
                  <option value="offline">Status: Offline (Paused)</option>
                </select>
              </div>
            </div>
          </aside>
        </div>
      )}

      {/* Desktop Left Navigation Sidebar (3D Sculpted Auto-Hide Rail) */}
      <aside
        className={`hidden lg:flex transition-all duration-200 ${
          sidebarCollapsed ? 'w-[76px]' : 'w-64'
        } rail-3d border-r border-[#DCE7F4] dark:border-slate-800/90 flex-col justify-between shrink-0 z-10 overflow-y-auto`}
      >
        <div>
          <div className="h-16 px-3.5 bg-gradient-to-r from-emerald-50/55 via-sky-50/45 to-white dark:from-emerald-950/35 dark:via-sky-950/25 dark:to-[#0E1525] border-b border-[#E6EDF6] dark:border-slate-800/90 flex items-center justify-between gap-2">
            {!sidebarCollapsed ? (
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-8 h-8 rounded-xl brand-cube-3d text-white font-bold text-sm flex items-center justify-center shrink-0">
                  V
                </div>
                <span className="text-base font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap truncate">
                  VoxCloud
                </span>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setSidebarCollapsed(false)}
                className="w-8 h-8 rounded-xl brand-cube-3d text-white font-bold text-sm flex items-center justify-center mx-auto shrink-0 cursor-pointer"
                title="Expand VoxCloud Sidebar"
              >
                V
              </button>
            )}
            {!sidebarCollapsed && (
              <button
                type="button"
                onClick={() => setSidebarCollapsed(true)}
                className="btn-4d-icon p-1.5 rounded-lg text-slate-500 dark:text-slate-300 hover:text-sky-400 cursor-pointer shrink-0"
                title="Collapse Sidebar"
              >
                <PanelLeftClose className="w-4 h-4" />
              </button>
            )}
          </div>

          {sidebarCollapsed && (
            <div className="px-3 pt-2.5 flex justify-center">
              <button
                type="button"
                onClick={() => setSidebarCollapsed(false)}
                className="btn-4d-icon p-2 rounded-xl text-sky-600 dark:text-sky-400 cursor-pointer"
                title="Expand Sidebar"
              >
                <PanelLeftOpen className="w-4 h-4" />
              </button>
            </div>
          )}

          <nav className="p-3 space-y-1.5" aria-label="Workspace Navigation">
            {navItems.map((item) => {
              const active = activeTab === item.id;
              const tone = navToneStyles[item.tone];
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleSelectNavTab(item.id)}
                  aria-current={active ? 'page' : undefined}
                  title={sidebarCollapsed ? item.label : undefined}
                  className={`w-full flex items-center ${
                    sidebarCollapsed ? 'justify-center px-1.5' : 'justify-between px-2.5'
                  } py-2 rounded-xl text-xs whitespace-nowrap cursor-pointer border transition-all duration-150 ${
                    active
                      ? `${tone.activeRow} font-semibold`
                      : 'nav-tab-3d border-transparent text-slate-600 dark:text-slate-300 font-medium'
                  }`}
                >
                  <span className="inline-flex items-center gap-2.5 min-w-0">
                    <span
                      className={`w-7 h-7 rounded-lg border flex items-center justify-center shrink-0 transition-colors ${
                        active ? tone.activePod : tone.idlePod
                      }`}
                    >
                      {item.icon}
                    </span>
                    {!sidebarCollapsed && <span className="truncate">{item.label}</span>}
                  </span>
                  {!sidebarCollapsed && item.count !== undefined && (
                    <span
                      className={`font-mono tabular-nums text-[11px] font-bold px-1.5 py-0.5 rounded-md ${
                        active
                          ? tone.countText
                          : 'text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-800'
                      }`}
                    >
                      {item.count}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          {isAdmin && !sidebarCollapsed && (
            <div className="px-3 mt-1 pt-3 border-t border-[#E6EDF6] dark:border-slate-800">
              <button
                type="button"
                onClick={() => setSimulatorOpen(true)}
                className="btn-4d-primary w-full flex items-center justify-center gap-2 px-3.5 py-2.5 text-xs font-semibold rounded-xl cursor-pointer whitespace-nowrap"
              >
                <FlaskConical className="w-4 h-4 shrink-0" />
                Webhook Simulator
              </button>
            </div>
          )}
        </div>

        {/* Agent Presence & Sign Out */}
        <div className="p-3 border-t border-[#E6EDF6] dark:border-slate-800 bg-[#F8FAFD]/70 dark:bg-[#090F1D]/80">
          {!sidebarCollapsed ? (
            <div className="card-3d rounded-xl p-3 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-emerald-500 to-sky-600 text-white font-bold text-xs flex items-center justify-center shrink-0">
                    {agentDisplayName.slice(0, 2).toUpperCase()}
                  </div>
                  <div className="min-w-0">
                    <p className="text-xs font-bold text-slate-900 dark:text-white truncate">
                      {agentDisplayName}
                    </p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 capitalize truncate">
                      {agentRoleTeam}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void handleSignOut()}
                  className="btn-4d-icon p-2 text-slate-500 dark:text-slate-300 hover:text-red-500 rounded-lg cursor-pointer shrink-0"
                  title="Sign Out"
                >
                  <LogOut className="w-3.5 h-3.5" />
                </button>
              </div>

              <select
                value={agentStatusValue}
                onChange={(e) => void handleUpdateAgentStatus(e.target.value as AgentStatus)}
                className="input-3d w-full px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 rounded-lg"
              >
                <option value="online">Status: Online (Active)</option>
                <option value="busy">Status: Busy</option>
                <option value="offline">Status: Offline</option>
              </select>
            </div>
          ) : (
            <div className="flex flex-col items-center gap-2">
              <button
                type="button"
                onClick={() => void handleSignOut()}
                className="btn-4d-icon p-2 text-slate-500 dark:text-slate-300 hover:text-red-500 rounded-lg cursor-pointer"
                title="Sign Out"
              >
                <LogOut className="w-4 h-4" />
              </button>
            </div>
          )}
        </div>
      </aside>

      {/* Main Right Workspace Column */}
      <div className="flex-1 flex flex-col min-w-0 min-h-0">
        {/* Top Workspace Header + Docked Persistent Softphone */}
        <header className="h-14 lg:h-16 px-3 sm:px-6 topbar-3d flex items-center justify-between gap-2 sm:gap-6 shrink-0 z-20">
          <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileSidebarOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-white brand-cube-3d cursor-pointer shrink-0"
              title="Open Menu"
            >
              <Menu className="w-4 h-4" />
            </button>

            <span
              className={`hidden sm:inline-flex lg:hidden w-7 h-7 rounded-lg border items-center justify-center shrink-0 ${
                navToneStyles[activeNavItem.tone].activePod
              }`}
            >
              {activeNavItem.icon}
            </span>

            <h1 className="text-sm font-bold text-slate-900 dark:text-white truncate tracking-tight">
              <span className="sm:hidden">{activeNavItem.label}</span>
              <span className="hidden sm:inline">{pageTitleMap[activeTab]}</span>
            </h1>

            <span className="hidden md:inline text-slate-300 dark:text-slate-600">/</span>
            {metaServerStatus?.mode === 'live' || settings?.connectionStatus === 'connected' ? (
              <span className="hidden md:inline text-xs font-mono font-semibold text-emerald-700 dark:text-emerald-400 whitespace-nowrap">
                Live Meta API ·{' '}
                {metaServerStatus?.displayPhoneNumber ||
                  (settings?.displayPhoneNumber &&
                  settings.displayPhoneNumber !== '+91 98200 00100'
                    ? settings.displayPhoneNumber
                    : '') ||
                  metaServerStatus?.verifiedName ||
                  metaServerStatus?.phoneNumberId ||
                  'Connected'}
              </span>
            ) : (
              <span className="hidden md:inline text-xs font-mono text-slate-500 dark:text-slate-400 whitespace-nowrap">
                Sandbox Simulator Active
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            <button
              type="button"
              onClick={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
              className="btn-4d-icon h-9 px-2.5 rounded-xl flex items-center gap-1.5 text-xs font-semibold cursor-pointer shrink-0 whitespace-nowrap"
              title={theme === 'dark' ? 'Switch to Light 3D Theme' : 'Switch to Dark 3D Theme'}
              aria-label="Toggle theme"
            >
              {theme === 'dark' ? (
                <>
                  <Sun className="w-4 h-4 text-amber-400" />
                  <span className="hidden xl:inline text-slate-200">Light</span>
                </>
              ) : (
                <>
                  <Moon className="w-4 h-4 text-sky-600" />
                  <span className="hidden xl:inline text-slate-700">Dark</span>
                </>
              )}
            </button>
            <WhatsAppAccountSwitcher
              accounts={whatsappAccounts}
              activeAccountId={activeWhatsAppAccountId}
              serverStatus={metaServerStatus}
              isAdmin={isAdmin}
              onAccountsSynced={(payload) => {
                setWhatsappAccounts(payload.accounts || []);
                const nextAccId = payload.activeAccountId || null;
                setActiveWhatsAppAccountId(nextAccId);
                activeWhatsAppAccountIdRef.current = nextAccId || '';
                if (payload.status) {
                  setMetaServerStatus(payload.status);
                  activePhoneNumberIdRef.current = (payload.status.phoneNumberId || '').trim();
                }
                void refreshTeamData(true);
                void refreshMetaAccounts();
              }}
              onSwitchCompleted={(acct) => {
                setSelectedConversationId(null);
                showToast(`Switched dashboard to WhatsApp account "${acct.label}" (${acct.displayPhoneNumber || acct.phoneNumberId})`, 'success');
                void refreshTeamData(true);
                void refreshMetaAccounts();
              }}
              onOpenSettings={() => setActiveTab('settings')}
              onToast={showToast}
            />
            <SoftphoneWidget
              incomingOffer={incomingCallOffer}
              incomingAnswer={incomingCallAnswer}
              terminatedCallId={terminatedCallId}
              callStatusEvent={callStatusEvent}
              contacts={mergedContacts}
              outboundRequest={outboundCallRequest}
              onClearOutboundRequest={() => setOutboundCallRequest(null)}
              onClearIncomingOffer={() => setIncomingCallOffer(null)}
              onClearIncomingAnswer={() => setIncomingCallAnswer(null)}
              onClearTerminatedCall={() => setTerminatedCallId(null)}
              onClearCallStatusEvent={() => setCallStatusEvent(null)}
              onRequestCallConsent={async (phone, name) => {
                const res = await apiFetch<{ ok: boolean; error?: string }>('/api/whatsapp/send', {
                  method: 'POST',
                  body: JSON.stringify({
                    to: phone,
                    type: 'call_permission',
                    contactName: name || phone,
                    body: 'May our team call you on WhatsApp to assist you?',
                  }),
                });
                if (!res.ok) {
                  throw new Error(res.error || 'Failed to send Call Consent request');
                }
                showToast(`Sent WhatsApp Call Consent request to ${name || phone}`, 'success');
              }}
              onCallEnded={handleCallEnded}
              onToast={showToast}
            />
          </div>
        </header>

        {/* Active Module Viewport with Smooth Tab Entrance */}
        <main className="flex-1 min-h-0 overflow-y-auto p-2.5 sm:p-4 lg:p-6 pb-20 lg:pb-6">
          <div key={activeTab} className="h-full animate-tab-enter">
            {activeTab === 'inbox' && (
              <div className="h-[calc(100dvh-134px)] sm:h-[calc(100dvh-146px)] lg:h-full lg:min-h-[600px]">
                <SharedInbox
                  currentUserId={activeUserId}
                  isAdmin={isAdmin}
                  agents={mergedAgents}
                  contacts={mergedContacts}
                  conversations={mergedConversations}
                  messages={mergedMessages}
                  templates={mergedTemplates}
                  connectedAppNames={connectedAppNames}
                  selectedConversationId={selectedConversationId}
                  onSelectConversation={(id) => void handleSelectConversation(id)}
                  onSendMessage={handleSendMessage}
                  onStartNewChat={handleStartNewChat}
                  onSyncTemplates={handleSyncTemplates}
                  onAssignAgent={handleAssignAgent}
                  onAutoAssignRoundRobin={handleAutoAssignRoundRobin}
                  onToggleResolve={handleToggleResolve}
                  onDeleteConversation={handleDeleteConversation}
                  onUpdateContact={handleUpdateContact}
                  onRetryMessage={handleRetryMessage}
                  onInitiateCall={(phone, name, contactId) =>
                    setOutboundCallRequest({ phone, name, contactId })
                  }
                  onRefreshInbox={() => refreshTeamData(false)}
                  onToast={showToast}
                />
              </div>
            )}

            {activeTab === 'meetings' && (
              <div className="h-[calc(100dvh-134px)] sm:h-[calc(100dvh-146px)] lg:h-full lg:min-h-[600px]">
                <MeetingsManager
                  currentUserId={activeUserId}
                  currentUserName={agentDisplayName}
                  isAdmin={isAdmin}
                  agents={mergedAgents}
                  wsConnected={wsConnected}
                  sendWsMessage={sendWsMessage}
                  subscribeMeetingEvents={subscribeMeetingEvents}
                  onToast={showToast}
                />
              </div>
            )}

            {activeTab === 'team' && isAdmin && (
              <TeamManagementPanel
                employees={employees}
                activityLogs={activityLogs}
                loading={employeesLoading}
                onRefresh={() => refreshTeamData(false)}
                onCreateEmployee={handleCreateEmployee}
                onUpdateEmployee={handleUpdateEmployee}
                onDeleteEmployee={handleDeleteEmployee}
              />
            )}

            {activeTab === 'calls' && (
              <CallLogsView
                isAdmin={isAdmin}
                callLogs={mergedCallLogs}
                contacts={mergedContacts}
                onCallBack={(phone, name, contactId) =>
                  setOutboundCallRequest({ phone, name, contactId })
                }
                onSimulateIncomingCall={async () => {
                  await apiFetch('/api/simulator/trigger', {
                    method: 'POST',
                    body: JSON.stringify({
                      kind: 'incoming_call',
                      fromPhone: '+919266424088',
                      contactName: 'Test WhatsApp Caller',
                    }),
                  });
                  showToast('Dispatched simulated incoming WhatsApp voice call.', 'success');
                }}
                onUpdateCallLog={handleUpdateCallLog}
                onToast={showToast}
              />
            )}

            {activeTab === 'templates' && isAdmin && (
              <TemplateStudio
                templates={mergedTemplates}
                onSyncTemplates={handleSyncTemplates}
                onCreateTemplate={handleCreateTemplate}
                onDeleteTemplate={handleDeleteTemplate}
                onToast={showToast}
              />
            )}

            {activeTab === 'contacts' && isAdmin && (
              <ContactsManager
                contacts={mergedContacts}
                onCreateContact={handleCreateContact}
                onBulkImportContacts={handleBulkImportContacts}
                onUpdateContact={handleUpdateContact}
                onDeleteContact={handleDeleteContact}
                onOpenChatForContact={handleOpenChatForContact}
              />
            )}

            {activeTab === 'flows' && isAdmin && (
              <div className="h-[calc(100dvh-134px)] sm:h-[calc(100dvh-146px)] lg:h-full lg:min-h-[620px]">
                <IvrFlowBuilder
                  flow={activeFlow}
                  onSaveFlow={handleSaveFlow}
                  onTestFlowInSimulator={async (keyword, flowDraft) => {
                    await apiFetch('/api/simulator/trigger', {
                      method: 'POST',
                      body: JSON.stringify({
                        kind: 'incoming_message',
                        fromPhone: '+919266424088',
                        contactName: 'Test Customer',
                        text: keyword,
                        flow: flowDraft || activeFlow || undefined,
                      }),
                    });
                    setActiveTab('inbox');
                    showToast(`Triggered automation with "${keyword}" in Shared Inbox.`, 'success');
                  }}
                />
              </div>
            )}

            {activeTab === 'campaigns' && isAdmin && (
              <CampaignsManager
                templates={mergedTemplates}
                campaigns={campaigns}
                contacts={mergedContacts}
                onSyncTemplates={handleSyncTemplates}
                onLaunchCampaign={handleLaunchCampaign}
                onRunScheduledCampaign={handleRunScheduledCampaign}
              />
            )}

            {activeTab === 'hub' && isAdmin && (
              <WebhookHubManager
                showToast={showToast}
                conversations={mergedConversations}
                messages={mergedMessages}
                contacts={mergedContacts}
                templates={mergedTemplates}
                onSendMessage={handleSendMessage}
                onOpenInInbox={(convId) => {
                  setActiveTab('inbox');
                  void handleSelectConversation(convId);
                }}
              />
            )}

            {activeTab === 'analytics' && isAdmin && (
              <AnalyticsDashboard
                currentUserRole={currentAgent?.role || 'super_admin'}
                agents={mergedAgents}
                contacts={mergedContacts}
                conversations={mergedConversations}
                messages={mergedMessages}
                callLogs={mergedCallLogs}
                campaigns={campaigns}
                settings={settings}
                activityLogs={activityLogs}
                onUpdateAgentRole={handleUpdateAgentRole}
              />
            )}

            {activeTab === 'settings' && isAdmin && (
              <MetaSettingsView
                settings={settings}
                serverStatus={metaServerStatus}
                rtdbSyncState={rtdbSyncState}
                rtdbSyncError={rtdbSyncError}
                onServerStatusChange={setMetaServerStatus}
                onRefreshServerStatus={refreshMetaServerStatus}
                onUpdateWorkspaceSettings={handleUpdateWorkspaceSettings}
                onToast={showToast}
              />
            )}
          </div>
        </main>
      </div>

      {/* Mobile Fixed Bottom Navigation Bar (Thumb-Zone Ergonomics) */}
      <nav
        aria-label="Mobile Quick Navigation"
        className="lg:hidden fixed bottom-0 left-0 right-0 z-30 mobile-bottom-nav pb-safe"
      >
        <div
          className={`grid ${
            mobileBottomItems.length === 4 ? 'grid-cols-5' : 'grid-cols-4'
          } items-center h-14 px-1`}
        >
          {mobileBottomItems.map((item) => {
            const active = activeTab === item.id;
            const tone = navToneStyles[item.tone];
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleSelectNavTab(item.id)}
                aria-current={active ? 'page' : undefined}
                className={`relative min-h-[44px] flex flex-col items-center justify-center gap-0.5 rounded-xl cursor-pointer transition-colors ${
                  active ? tone.bottomActive : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
                }`}
              >
                {active && (
                  <span
                    className={`absolute top-0 left-1/2 -translate-x-1/2 w-8 h-0.5 rounded-b-full ${tone.bottomBar}`}
                  />
                )}
                <span className="relative inline-flex items-center justify-center">
                  <span
                    className={`w-7 h-7 rounded-lg flex items-center justify-center transition-all ${
                      active ? tone.activePod : 'bg-transparent'
                    }`}
                  >
                    {item.icon}
                  </span>
                  {item.count !== undefined && (
                    <span className="absolute -top-1 -right-2 min-w-[16px] h-4 px-1 rounded-full bg-rose-600 text-white text-[9px] font-mono font-bold flex items-center justify-center tabular-nums">
                      {item.count > 99 ? '99+' : item.count}
                    </span>
                  )}
                </span>
                <span className="text-[10px] font-semibold tracking-tight whitespace-nowrap leading-none">
                  {item.shortLabel}
                </span>
              </button>
            );
          })}

          <button
            type="button"
            onClick={() => setMobileSidebarOpen(true)}
            aria-label="Open all navigation sections"
            className={`relative min-h-[44px] flex flex-col items-center justify-center gap-0.5 rounded-xl cursor-pointer transition-colors ${
              mobileSidebarOpen || !mobilePrimaryTabIds.includes(activeTab)
                ? 'text-indigo-700 dark:text-indigo-400'
                : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
            }`}
          >
            {!mobilePrimaryTabIds.includes(activeTab) && (
              <span className="absolute top-0 left-1/2 -translate-x-1/2 w-8 h-0.5 rounded-b-full bg-indigo-600" />
            )}
            <span
              className={`w-7 h-7 rounded-lg flex items-center justify-center transition-all ${
                mobileSidebarOpen || !mobilePrimaryTabIds.includes(activeTab)
                  ? 'bg-gradient-to-b from-indigo-500 to-indigo-600 text-white shadow-sm'
                  : 'bg-transparent'
              }`}
            >
              <LayoutGrid className="w-4 h-4" />
            </span>
            <span className="text-[10px] font-semibold tracking-tight whitespace-nowrap leading-none">
              More
            </span>
          </button>
        </div>
      </nav>

      {/* Built-in Webhook & Call Simulator Drawer */}
      <SimulatorDrawer
        open={simulatorOpen}
        onClose={() => setSimulatorOpen(false)}
        onToast={showToast}
      />

      {/* Non-blocking 3D Sculpted Action Toast */}
      {toast && (
        <div
          className={`fixed bottom-18 lg:bottom-5 left-3 right-3 sm:left-auto sm:right-5 z-50 sm:max-w-sm px-4 py-3 rounded-xl text-xs font-semibold animate-toast-in ${
            toast.tone === 'error'
              ? 'modal-3d border-red-300 dark:border-rose-500/60 text-red-800 dark:text-rose-200'
              : toast.tone === 'success'
              ? 'modal-3d border-emerald-300 dark:border-emerald-500/60 text-emerald-900 dark:text-emerald-200'
              : 'modal-3d text-slate-800 dark:text-slate-100'
          }`}
        >
          {toast.message}
        </div>
      )}
    </div>
  );
}
