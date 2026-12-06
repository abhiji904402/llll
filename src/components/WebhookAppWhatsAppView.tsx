import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Check,
  CheckCheck,
  ExternalLink,
  FileText,
  LayoutTemplate,
  Lock,
  MessageSquare,
  Plus,
  Search,
  Send,
  X,
} from 'lucide-react';
import { ChatMediaAttachment, MediaPreviewModal, type MediaPreviewPayload } from './ChatMediaAttachment';
import type { Contact, Conversation, Message, MessageTemplate } from '../types';

export interface HubConnectedApp {
  id: string;
  name: string;
  webhookUrl: string;
  secretToken?: string;
  active: boolean;
  eventFilter: 'all' | 'messages' | 'statuses' | 'media' | 'calls';
  createdAt: number;
  lastDispatchedAt?: number;
  lastStatus?: 'success' | 'failed';
  lastStatusCode?: number;
  lastError?: string;
  totalDispatched?: number;
  totalFailed?: number;
}

export interface HubDispatchLogItem {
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

export interface HubLiveEventItem {
  id: string;
  kind: 'customer_response' | 'outbound_message' | 'status_update';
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
  templateName?: string;
  phoneNumberId?: string;
  timestamp: number;
}

export interface WebhookAppWhatsAppViewProps {
  apps: HubConnectedApp[];
  logs: HubDispatchLogItem[];
  liveEvents: HubLiveEventItem[];
  conversations: Conversation[];
  messages: Message[];
  contacts: Contact[];
  templates: MessageTemplate[];
  selectedAppTab: string;
  onSelectAppTab: (tabId: string) => void;
  onConnectNewApp: () => void;
  onSendMessage: (params: {
    conversation: Conversation;
    mode: 'whatsapp' | 'internal_note';
    type: 'text' | 'image' | 'video' | 'document' | 'audio' | 'interactive' | 'call_permission' | 'template';
    body: string;
    mediaUrl?: string;
    mediaId?: string;
    mediaName?: string;
    templateName?: string;
    templateLanguage?: string;
    templateVariables?: string[];
    templateHeaderMediaUrl?: string;
    throwOnError?: boolean;
  }) => Promise<void>;
  onOpenInInbox?: (conversationId: string) => void;
  showToast: (msg: string, tone?: 'info' | 'success' | 'error') => void;
}

type ChatListFilter = 'all' | 'unread' | 'replied';

function normalizeDigits(phone?: string): string {
  return String(phone || '').replace(/\D/g, '');
}

function getInitials(name?: string, phone?: string): string {
  const clean = String(name || '').trim();
  if (clean && !/^\+?\d[\d\s-]+$/.test(clean)) {
    const parts = clean.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
    return clean.slice(0, 2).toUpperCase();
  }
  const digits = normalizeDigits(phone);
  return digits.slice(-2) || 'WA';
}

function formatChatListTime(ts?: number): string {
  if (!ts) return '';
  const d = new Date(ts);
  const now = new Date();
  const isSameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (isSameDay) {
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (
    d.getFullYear() === yesterday.getFullYear() &&
    d.getMonth() === yesterday.getMonth() &&
    d.getDate() === yesterday.getDate()
  ) {
    return 'Yesterday';
  }
  return d.toLocaleDateString([], { day: '2-digit', month: 'short' });
}

function formatDayDivider(ts: number): string {
  const d = new Date(ts);
  const now = new Date();
  if (
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  ) {
    return 'Today';
  }
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (
    d.getFullYear() === yesterday.getFullYear() &&
    d.getMonth() === yesterday.getMonth() &&
    d.getDate() === yesterday.getDate()
  ) {
    return 'Yesterday';
  }
  return d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
}

function formatClock(ts: number): string {
  return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function getWindowLabel(lastInboundAt?: number): { expired: boolean; text: string } {
  const rem = (lastInboundAt || 0) + 24 * 60 * 60 * 1000 - Date.now();
  if (rem <= 0) {
    return { expired: true, text: '24h window closed · Use Template' };
  }
  const hrs = Math.floor(rem / (60 * 60 * 1000));
  const mins = Math.floor((rem % (60 * 60 * 1000)) / (60 * 1000));
  return { expired: false, text: `${hrs}h ${String(mins).padStart(2, '0')}m reply window open` };
}

function extractTemplateVariableIndices(body: string): number[] {
  const found = new Set<number>();
  const regex = /\{\{(\d+)\}\}/g;
  let match: RegExpExecArray | null = regex.exec(body);
  while (match) {
    const idx = Number(match[1]);
    if (Number.isFinite(idx) && idx > 0) found.add(idx);
    match = regex.exec(body);
  }
  return Array.from(found).sort((a, b) => a - b);
}

function renderTemplateBody(body: string, vars: Record<number, string>): string {
  return body.replace(/\{\{(\d+)\}\}/g, (_, n) => {
    const val = vars[Number(n)];
    return val && val.trim() ? val.trim() : `{{${n}}}`;
  });
}

function isGenericExternalPlaceholderMsg(msg: Message): boolean {
  if (msg.direction !== 'outbound') return false;
  return (
    msg.senderId === 'external_device' ||
    msg.senderName === 'External App / Device' ||
    msg.senderName === 'External App / Template' ||
    msg.body.startsWith('Message sent from connected app') ||
    msg.body.startsWith('External API ') ||
    msg.body.includes('Meta status webhook does not include message text')
  );
}

export const WebhookAppWhatsAppView: React.FC<WebhookAppWhatsAppViewProps> = ({
  apps,
  logs,
  liveEvents,
  conversations,
  messages,
  contacts,
  templates,
  selectedAppTab,
  onSelectAppTab,
  onConnectNewApp,
  onSendMessage,
  onOpenInInbox,
  showToast,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [listFilter, setListFilter] = useState<ChatListFilter>('all');
  const [selectedConvId, setSelectedConvId] = useState<string | null>(null);
  const [composerMode, setComposerMode] = useState<'whatsapp' | 'internal_note'>('whatsapp');
  const [draftText, setDraftText] = useState('');
  const [sending, setSending] = useState(false);
  const [templateDrawerOpen, setTemplateDrawerOpen] = useState(false);
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>('');
  const [templateVars, setTemplateVars] = useState<Record<number, string>>({});
  const [mediaPreview, setMediaPreview] = useState<MediaPreviewPayload | null>(null);
  const chatEndRef = useRef<HTMLDivElement | null>(null);

  // If currently selected app tab was deleted, fall back to 'all'
  useEffect(() => {
    if (selectedAppTab !== 'all' && !apps.some((a) => a.id === selectedAppTab)) {
      onSelectAppTab('all');
    }
  }, [apps, selectedAppTab, onSelectAppTab]);

  const activeApps = useMemo(() => apps.filter((a) => a.active !== false), [apps]);
  const activeAppNames = useMemo(() => activeApps.map((a) => a.name.trim()).filter(Boolean), [activeApps]);

  const selectedApp = useMemo(
    () => (selectedAppTab === 'all' ? null : apps.find((a) => a.id === selectedAppTab) || null),
    [apps, selectedAppTab]
  );

  // Index messages per conversation once for fast filtering & previews
  const messagesByConvId = useMemo(() => {
    const map = new Map<string, Message[]>();
    for (const m of messages) {
      if (!m.conversationId) continue;
      const list = map.get(m.conversationId);
      if (list) list.push(m);
      else map.set(m.conversationId, [m]);
    }
    for (const list of map.values()) {
      list.sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
    }
    return map;
  }, [messages]);

  // Index contact lookup by phone digits
  const contactByPhone = useMemo(() => {
    const map = new Map<string, Contact>();
    for (const c of contacts) {
      const digits = normalizeDigits(c.phone);
      if (digits) map.set(digits, c);
    }
    return map;
  }, [contacts]);

  // Map phone digits -> set of appIds that received webhook dispatches or sent messages for that phone
  const appActivityPhonesMap = useMemo(() => {
    const byApp = new Map<string, Set<string>>();
    const ensure = (appId: string) => {
      let s = byApp.get(appId);
      if (!s) {
        s = new Set<string>();
        byApp.set(appId, s);
      }
      return s;
    };

    for (const log of logs) {
      const digits = normalizeDigits(log.contactPhone);
      if (digits && log.appId) ensure(log.appId).add(digits);
    }

    for (const app of apps) {
      const lowerName = app.name.trim().toLowerCase();
      if (!lowerName) continue;
      for (const evt of liveEvents) {
        const src = String(evt.source || '').toLowerCase();
        const digits = normalizeDigits(evt.contactPhone);
        if (digits && src.includes(lowerName)) {
          ensure(app.id).add(digits);
        }
      }
      for (const conv of conversations) {
        const convMsgs = messagesByConvId.get(conv.id) || [];
        const digits = normalizeDigits(conv.contactPhone);
        if (!digits) continue;
        const matchedMsg = convMsgs.some(
          (m) =>
            m.senderId === `app_${app.id}` ||
            String(m.senderName || '').toLowerCase().includes(lowerName)
        );
        if (matchedMsg) ensure(app.id).add(digits);
      }
    }
    return byApp;
  }, [apps, logs, liveEvents, conversations, messagesByConvId]);

  // Compute matching conversations per app tab so tab badges + list stay in sync
  const getConversationsForApp = useMemo(() => {
    const sortedConvs = [...conversations].sort(
      (a, b) => (b.lastMessageAt || 0) - (a.lastMessageAt || 0)
    );
    return (app: HubConnectedApp | null): Array<{ conv: Conversation; directActivity: boolean }> => {
      if (!app) {
        return sortedConvs.map((conv) => ({ conv, directActivity: true }));
      }
      const directPhones = appActivityPhonesMap.get(app.id) || new Set<string>();
      const receivesMessages =
        app.active && (app.eventFilter === 'all' || app.eventFilter === 'messages' || app.eventFilter === 'media');

      const results: Array<{ conv: Conversation; directActivity: boolean }> = [];
      for (const conv of sortedConvs) {
        const digits = normalizeDigits(conv.contactPhone);
        const directActivity = directPhones.has(digits);
        // Active apps receiving messages see every live chat routed through the Hub;
        // paused or status-only apps still show any chats they interacted with directly.
        if (directActivity || receivesMessages || app.eventFilter === 'statuses') {
          results.push({ conv, directActivity });
        }
      }
      return results;
    };
  }, [conversations, appActivityPhonesMap]);

  const appCounts = useMemo(() => {
    const counts: Record<string, number> = { all: conversations.length };
    for (const app of apps) {
      counts[app.id] = getConversationsForApp(app).length;
    }
    return counts;
  }, [apps, conversations.length, getConversationsForApp]);

  const filteredConversations = useMemo(() => {
    const base = getConversationsForApp(selectedApp);
    const q = searchQuery.trim().toLowerCase();
    return base.filter(({ conv }) => {
      const convMsgs = messagesByConvId.get(conv.id) || [];
      if (listFilter === 'unread' && (conv.unreadCount || 0) <= 0) return false;
      if (listFilter === 'replied' && !convMsgs.some((m) => m.direction === 'inbound')) return false;
      if (!q) return true;
      if (
        String(conv.contactName || '').toLowerCase().includes(q) ||
        String(conv.contactPhone || '').toLowerCase().includes(q) ||
        String(conv.lastMessagePreview || '').toLowerCase().includes(q)
      ) {
        return true;
      }
      return convMsgs.some((m) => String(m.body || '').toLowerCase().includes(q));
    });
  }, [getConversationsForApp, selectedApp, listFilter, searchQuery, messagesByConvId]);

  // Auto-select first chat on desktop when switching app tabs or loading
  useEffect(() => {
    if (filteredConversations.length === 0) {
      setSelectedConvId(null);
      return;
    }
    if (!selectedConvId || !filteredConversations.some((item) => item.conv.id === selectedConvId)) {
      setSelectedConvId(filteredConversations[0].conv.id);
    }
  }, [filteredConversations, selectedConvId]);

  const activeConversation = useMemo(
    () => conversations.find((c) => c.id === selectedConvId) || null,
    [conversations, selectedConvId]
  );

  const activeMessages = useMemo(() => {
    if (!activeConversation) return [];
    return messagesByConvId.get(activeConversation.id) || [];
  }, [activeConversation, messagesByConvId]);

  const activeContact = useMemo(() => {
    if (!activeConversation) return null;
    return contactByPhone.get(normalizeDigits(activeConversation.contactPhone)) || null;
  }, [activeConversation, contactByPhone]);

  // Smooth auto-scroll when conversation or message count changes
  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'auto', block: 'end' });
  }, [activeConversation?.id, activeMessages.length]);

  const approvedTemplates = useMemo(
    () => templates.filter((t) => String(t.status || '').toUpperCase() === 'APPROVED' || !t.status),
    [templates]
  );

  const selectedTemplate = useMemo(
    () => approvedTemplates.find((t) => t.id === selectedTemplateId) || approvedTemplates[0] || null,
    [approvedTemplates, selectedTemplateId]
  );

  const selectedTemplateVarIndices = useMemo(
    () => (selectedTemplate ? extractTemplateVariableIndices(selectedTemplate.bodyText || '') : []),
    [selectedTemplate]
  );

  const fallbackAppLabel = selectedApp
    ? selectedApp.name
    : activeAppNames.length === 1
    ? activeAppNames[0]
    : activeAppNames.length > 1
    ? activeAppNames.join(' / ')
    : 'Connected App';

  const handleSendText = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!activeConversation || !draftText.trim() || sending) return;
    const text = draftText.trim();
    setSending(true);
    try {
      await onSendMessage({
        conversation: activeConversation,
        mode: composerMode,
        type: 'text',
        body: text,
        throwOnError: true,
      });
      setDraftText('');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to send message', 'error');
    } finally {
      setSending(false);
    }
  };

  const handleSendSelectedTemplate = async () => {
    if (!activeConversation || !selectedTemplate || sending) return;
    const varsArr = selectedTemplateVarIndices.map((idx) => (templateVars[idx] || '').trim());
    const rendered = renderTemplateBody(selectedTemplate.bodyText || selectedTemplate.name, templateVars);
    setSending(true);
    try {
      await onSendMessage({
        conversation: activeConversation,
        mode: 'whatsapp',
        type: 'template',
        body: rendered,
        templateName: selectedTemplate.name,
        templateLanguage: selectedTemplate.language || 'en_US',
        templateVariables: varsArr,
        throwOnError: true,
      });
      setTemplateDrawerOpen(false);
      setTemplateVars({});
      showToast(`Template "${selectedTemplate.name}" sent to ${activeConversation.contactName}.`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to send template', 'error');
    } finally {
      setSending(false);
    }
  };

  const windowInfo = activeConversation ? getWindowLabel(activeConversation.lastInboundAt) : null;

  return (
    <div className="card-3d rounded-2xl overflow-hidden flex flex-col h-[calc(100vh-195px)] min-h-[600px]">
      {/* Dynamic Per-App Tab Strip (1 automatic tab for every connected app) */}
      <div className="flex items-center justify-between gap-3 px-4 py-2.5 bg-slate-50/90 dark:bg-[#0B1222] border-b border-slate-200 dark:border-slate-800">
        <div className="flex items-center gap-2 overflow-x-auto no-scrollbar min-w-0 py-0.5">
          <button
            type="button"
            onClick={() => onSelectAppTab('all')}
            className={`px-3.5 py-2 rounded-xl text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer flex items-center gap-2 ${
              selectedAppTab === 'all' ? 'btn-4d-emerald' : 'btn-4d-white'
            }`}
          >
            <span>All Connected Apps</span>
            <span
              className={`font-mono tabular-nums text-[11px] ${
                selectedAppTab === 'all' ? 'text-emerald-100' : 'text-slate-400'
              }`}
            >
              {appCounts.all || 0}
            </span>
          </button>

          {apps.map((app) => {
            const isSelected = selectedAppTab === app.id;
            return (
              <button
                key={app.id}
                type="button"
                onClick={() => onSelectAppTab(app.id)}
                className={`px-3.5 py-2 rounded-xl text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer flex items-center gap-2 ${
                  isSelected ? 'btn-4d-emerald' : 'btn-4d-white'
                }`}
              >
                <span>{app.name}</span>
                {!app.active && (
                  <span
                    className={`text-[10px] font-normal ${
                      isSelected ? 'text-emerald-100' : 'text-slate-400'
                    }`}
                  >
                    Paused
                  </span>
                )}
                <span
                  className={`font-mono tabular-nums text-[11px] ${
                    isSelected ? 'text-emerald-100' : 'text-slate-400'
                  }`}
                >
                  {appCounts[app.id] || 0}
                </span>
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={onConnectNewApp}
          className="btn-4d-primary px-3.5 py-2 rounded-xl text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer flex items-center gap-1.5"
        >
          <Plus className="w-3.5 h-3.5" />
          Connect App
        </button>
      </div>

      {/* Main WhatsApp Web 2-Column Split Workspace */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        {/* Left Sidebar: Chat List */}
        <aside
          className={`${
            activeConversation ? 'hidden md:flex' : 'flex'
          } flex-col w-full md:w-[330px] lg:w-[360px] shrink-0 border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0D1424] min-h-0`}
        >
          <div className="p-3.5 border-b border-slate-200 dark:border-slate-800 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                  {selectedApp ? `${selectedApp.name} Live Chats` : 'All App Live Chats'}
                </h3>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                  {selectedApp
                    ? `${selectedApp.active ? 'Active' : 'Paused'} · Filter: ${selectedApp.eventFilter}`
                    : `${activeApps.length} active app${activeApps.length === 1 ? '' : 's'} · Real-time sync`}
                </p>
              </div>
              <span className="font-mono tabular-nums text-xs text-slate-500 dark:text-slate-400 shrink-0">
                {filteredConversations.length} chats
              </span>
            </div>

            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search name, phone, or message..."
                className="input-3d w-full pl-9 pr-3 py-2 text-xs rounded-xl text-slate-900 dark:text-slate-100 placeholder:text-slate-400"
              />
            </div>

            <div className="segmented-3d-track flex items-center gap-1 p-1 rounded-xl">
              {(
                [
                  { id: 'all', label: 'All' },
                  { id: 'unread', label: 'Unread' },
                  { id: 'replied', label: 'Customer Replied' },
                ] as Array<{ id: ChatListFilter; label: string }>
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setListFilter(tab.id)}
                  className={`flex-1 px-2.5 py-1.5 text-[11px] font-semibold rounded-lg transition-all whitespace-nowrap cursor-pointer ${
                    listFilter === tab.id ? 'segmented-3d-tab-active' : 'segmented-3d-tab'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/80">
            {filteredConversations.length === 0 ? (
              <div className="p-8 text-center space-y-2">
                <MessageSquare className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto" />
                <p className="text-xs font-medium text-slate-700 dark:text-slate-300">
                  No matching chats yet
                </p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Incoming customer replies and outbound app messages appear here automatically in real time.
                </p>
              </div>
            ) : (
              filteredConversations.map(({ conv }) => {
                const isSelected = conv.id === activeConversation?.id;
                const convMsgs = messagesByConvId.get(conv.id) || [];
                const lastMsg = convMsgs[convMsgs.length - 1];
                const lastPreview = lastMsg
                  ? isGenericExternalPlaceholderMsg(lastMsg)
                    ? `Sent by ${
                        lastMsg.senderName &&
                        lastMsg.senderName !== 'External App / Device' &&
                        lastMsg.senderName !== 'External App / Template'
                          ? lastMsg.senderName.replace(/\s*\(Connected App\)\s*$/i, '')
                          : fallbackAppLabel
                      }`
                    : lastMsg.body
                  : conv.lastMessagePreview || 'No messages yet';

                return (
                  <button
                    key={conv.id}
                    type="button"
                    onClick={() => setSelectedConvId(conv.id)}
                    className={`w-full text-left px-3.5 py-3 flex items-start gap-3 transition-colors cursor-pointer ${
                      isSelected
                        ? 'bg-emerald-50/90 dark:bg-emerald-950/40'
                        : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'
                    }`}
                  >
                    <div className="w-10 h-10 rounded-full bg-emerald-600 text-white font-semibold text-xs flex items-center justify-center shrink-0">
                      {getInitials(conv.contactName, conv.contactPhone)}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                          {conv.contactName || conv.contactPhone}
                        </span>
                        <span className="font-mono tabular-nums text-[10px] text-slate-400 shrink-0">
                          {formatChatListTime(lastMsg?.timestamp || conv.lastMessageAt)}
                        </span>
                      </div>
                      <div className="text-[11px] font-mono tabular-nums text-slate-400 truncate">
                        {conv.contactPhone}
                      </div>
                      <div className="flex items-center justify-between gap-2 mt-1">
                        <p className="text-xs text-slate-600 dark:text-slate-300 truncate flex items-center gap-1 min-w-0">
                          {lastMsg?.direction === 'outbound' && (
                            <span className="shrink-0">
                              {lastMsg.status === 'read' ? (
                                <CheckCheck className="w-3.5 h-3.5 text-sky-500 inline" />
                              ) : lastMsg.status === 'delivered' ? (
                                <CheckCheck className="w-3.5 h-3.5 text-slate-400 inline" />
                              ) : lastMsg.status === 'failed' ? (
                                <AlertCircle className="w-3.5 h-3.5 text-rose-500 inline" />
                              ) : (
                                <Check className="w-3.5 h-3.5 text-slate-400 inline" />
                              )}
                            </span>
                          )}
                          <span className="truncate">{lastPreview}</span>
                        </p>
                        {(conv.unreadCount || 0) > 0 && (
                          <span className="min-w-[18px] h-[18px] px-1 rounded-full bg-emerald-600 text-white font-mono tabular-nums text-[10px] font-semibold flex items-center justify-center shrink-0">
                            {conv.unreadCount}
                          </span>
                        )}
                      </div>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </aside>

        {/* Right Pane: Authentic WhatsApp Web Thread + Live Intervention Composer */}
        <section
          className={`${
            activeConversation ? 'flex' : 'hidden md:flex'
          } flex-1 flex-col min-w-0 min-h-0 bg-[#EFEAE2] dark:bg-[#0B141A]`}
        >
          {!activeConversation ? (
            <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
              <div className="w-14 h-14 rounded-2xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 flex items-center justify-center mb-4">
                <MessageSquare className="w-7 h-7 text-emerald-600" />
              </div>
              <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                {selectedApp ? `${selectedApp.name} WhatsApp Web` : 'Connected Apps WhatsApp Web'}
              </h3>
              <p className="text-xs text-slate-600 dark:text-slate-400 max-w-sm mt-1">
                Select any customer chat from the left list to read every message in real time and reply directly whenever you want to intervene.
              </p>
            </div>
          ) : (
            <>
              {/* Chat Header */}
              <div className="px-4 py-3 bg-[#F0F2F5] dark:bg-[#202C33] border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 shrink-0">
                <div className="flex items-center gap-3 min-w-0">
                  <button
                    type="button"
                    onClick={() => setSelectedConvId(null)}
                    className="md:hidden p-1.5 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 cursor-pointer"
                    aria-label="Back to chat list"
                  >
                    <ArrowLeft className="w-4 h-4" />
                  </button>
                  <div className="w-10 h-10 rounded-full bg-emerald-600 text-white font-semibold text-xs flex items-center justify-center shrink-0">
                    {getInitials(activeConversation.contactName, activeConversation.contactPhone)}
                  </div>
                  <div className="min-w-0">
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                      {activeConversation.contactName || activeConversation.contactPhone}
                    </h3>
                    <div className="flex items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400 truncate">
                      <span className="font-mono tabular-nums">{activeConversation.contactPhone}</span>
                      <span aria-hidden="true">·</span>
                      <span className={windowInfo?.expired ? 'text-amber-600 dark:text-amber-400 font-medium' : 'text-emerald-700 dark:text-emerald-400'}>
                        {windowInfo?.text}
                      </span>
                      {activeContact?.leadStage && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="capitalize">{activeContact.leadStage}</span>
                        </>
                      )}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => setTemplateDrawerOpen((v) => !v)}
                    className={`px-3 py-1.5 rounded-xl text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer flex items-center gap-1.5 ${
                      templateDrawerOpen ? 'btn-4d-emerald' : 'btn-4d-white'
                    }`}
                  >
                    <FileText className="w-3.5 h-3.5" />
                    Template
                  </button>
                  {onOpenInInbox && (
                    <button
                      type="button"
                      onClick={() => onOpenInInbox(activeConversation.id)}
                      className="btn-4d-white px-3 py-1.5 rounded-xl text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer flex items-center gap-1.5"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      Main Inbox
                    </button>
                  )}
                </div>
              </div>

              {/* Message Thread Canvas */}
              <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-4 space-y-2.5">
                {activeMessages.length === 0 ? (
                  <div className="text-center py-12 text-xs text-slate-500 dark:text-slate-400">
                    No messages in this thread yet. Send a WhatsApp reply or template below to start chatting.
                  </div>
                ) : (
                  activeMessages.map((msg, idx) => {
                    const prevMsg = idx > 0 ? activeMessages[idx - 1] : null;
                    const currentDay = formatDayDivider(msg.timestamp || Date.now());
                    const prevDay = prevMsg ? formatDayDivider(prevMsg.timestamp || Date.now()) : '';
                    const showDayDivider = idx === 0 || currentDay !== prevDay;

                    if (msg.direction === 'internal_note') {
                      return (
                        <React.Fragment key={msg.id}>
                          {showDayDivider && (
                            <div className="flex justify-center py-1">
                              <span className="px-3 py-1 rounded-lg bg-white/90 dark:bg-[#182229] text-[11px] font-medium text-slate-600 dark:text-slate-300 shadow-xs">
                                {currentDay}
                              </span>
                            </div>
                          )}
                          <div className="flex justify-center">
                            <div className="max-w-lg rounded-xl bg-amber-50 dark:bg-amber-950/60 border border-amber-200 dark:border-amber-800 px-3.5 py-2 text-xs text-amber-950 dark:text-amber-100">
                              <div className="flex items-center justify-between gap-4 text-[11px] font-semibold text-amber-800 dark:text-amber-300 mb-0.5">
                                <span className="flex items-center gap-1">
                                  <Lock className="w-3 h-3" />
                                  Private Note · {msg.senderName}
                                </span>
                                <span className="font-mono tabular-nums font-normal">
                                  {formatClock(msg.timestamp)}
                                </span>
                              </div>
                              <p className="whitespace-pre-wrap break-words">{msg.body}</p>
                            </div>
                          </div>
                        </React.Fragment>
                      );
                    }

                    const isOutbound = msg.direction === 'outbound';
                    const isMedia =
                      msg.type === 'image' ||
                      msg.type === 'video' ||
                      msg.type === 'document' ||
                      msg.type === 'audio';
                    const isPlaceholder = isGenericExternalPlaceholderMsg(msg);
                    const senderHasAppName =
                      Boolean(msg.senderName) &&
                      msg.senderName !== 'External App / Device' &&
                      msg.senderName !== 'External App / Template';
                    const displaySender =
                      isPlaceholder && !senderHasAppName
                        ? `${fallbackAppLabel} (Connected App)`
                        : msg.senderName || (isOutbound ? 'Agent' : activeConversation.contactName);
                    const placeholderAppName = senderHasAppName
                      ? msg.senderName.replace(/\s*\(Connected App\)\s*$/i, '').trim()
                      : fallbackAppLabel;

                    return (
                      <React.Fragment key={msg.id}>
                        {showDayDivider && (
                          <div className="flex justify-center py-1">
                            <span className="px-3 py-1 rounded-lg bg-white/90 dark:bg-[#182229] text-[11px] font-medium text-slate-600 dark:text-slate-300 shadow-xs">
                              {currentDay}
                            </span>
                          </div>
                        )}
                        <div className={`flex ${isOutbound ? 'justify-end' : 'justify-start'}`}>
                          <div
                            className={`max-w-[85%] sm:max-w-[70%] rounded-xl px-3.5 py-2 shadow-xs ${
                              msg.status === 'failed'
                                ? 'bg-rose-50 dark:bg-rose-950/70 border border-rose-200 dark:border-rose-800 text-slate-900 dark:text-rose-100'
                                : isOutbound
                                ? 'bg-[#D9FDD3] dark:bg-[#005C4B] text-slate-900 dark:text-emerald-50 rounded-tr-xs'
                                : 'bg-white dark:bg-[#202C33] text-slate-900 dark:text-slate-100 rounded-tl-xs'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-4 mb-1 text-[11px]">
                              <span
                                className={`font-semibold truncate ${
                                  isOutbound
                                    ? 'text-emerald-800 dark:text-emerald-200'
                                    : 'text-teal-700 dark:text-teal-300'
                                }`}
                              >
                                {displaySender}
                              </span>
                              {msg.type !== 'text' && (
                                <span className="text-[10px] text-slate-500 dark:text-slate-400 capitalize shrink-0">
                                  {msg.type.replace('_', ' ')}
                                </span>
                              )}
                            </div>

                            {msg.interactiveData?.replyToBody &&
                              !msg.interactiveData.replyToBody.includes(
                                'Meta status webhook does not include message text'
                              ) && (
                              <div className="mb-1.5 px-2.5 py-1.5 rounded-lg bg-black/5 dark:bg-black/25 text-[11px]">
                                <p className="font-semibold text-emerald-700 dark:text-emerald-300 truncate">
                                  In reply to {msg.interactiveData.replyToSender || 'Sent Message'}
                                </p>
                                <p className="text-slate-600 dark:text-slate-300 line-clamp-2 break-words">
                                  {msg.interactiveData.replyToBody}
                                </p>
                              </div>
                            )}

                            {isMedia && (
                              <ChatMediaAttachment msg={msg} onOpenPreview={setMediaPreview} />
                            )}

                            {isPlaceholder ? (
                              <div className="space-y-1">
                                <p className="text-xs font-medium text-emerald-950 dark:text-emerald-100 inline-flex items-center gap-1.5">
                                  <LayoutTemplate className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                                  {msg.type === 'template'
                                    ? `Automated template via ${placeholderAppName}`
                                    : `Automated message via ${placeholderAppName}`}
                                </p>
                                <button
                                  type="button"
                                  onClick={() => {
                                    const slug = placeholderAppName
                                      .split('/')[0]
                                      .trim()
                                      .toLowerCase()
                                      .replace(/[^a-z0-9_-]+/g, '-') || 'oms';
                                    const proxyBase = `${window.location.origin}/api/hub/proxy/${slug}`;
                                    void navigator.clipboard
                                      .writeText(proxyBase)
                                      .then(() =>
                                        showToast(
                                          `Copied Auto-Capture Proxy URL (${proxyBase}) — replace https://graph.facebook.com in your app.`,
                                          'success'
                                        )
                                      )
                                      .catch(() => showToast('Unable to copy URL', 'error'));
                                  }}
                                  className="block text-[10px] font-medium text-emerald-700/80 dark:text-emerald-300/80 hover:underline cursor-pointer"
                                >
                                  Copy capture URL
                                </button>
                              </div>
                            ) : msg.body === 'Received WhatsApp edit message' ? (
                              <p className="text-xs italic text-slate-500 dark:text-slate-400">
                                Customer edited their previous message
                              </p>
                            ) : (
                              msg.body && (() => {
                                const tplMatch = msg.body.match(/^\[Template:\s*([^\]]+)\]\s*\n([\s\S]*)$/);
                                const tplLabel = tplMatch ? tplMatch[1].trim() : '';
                                const displayBody = tplMatch ? tplMatch[2] : msg.body;
                                return (
                                  <div className="space-y-1.5">
                                    {tplLabel && (
                                      <div className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-500/15 dark:bg-emerald-400/15 border border-emerald-500/30 text-[10px] font-mono font-semibold text-emerald-800 dark:text-emerald-300">
                                        <LayoutTemplate className="w-3 h-3 shrink-0" />
                                        <span className="truncate">{tplLabel}</span>
                                      </div>
                                    )}
                                    <p className="text-[13px] leading-relaxed whitespace-pre-wrap break-words">
                                      {displayBody}
                                    </p>
                                  </div>
                                );
                              })()
                            )}

                            {msg.status === 'failed' && msg.errorMessage && (
                              <p className="mt-1.5 text-[11px] text-rose-600 dark:text-rose-300 break-words">
                                Delivery failed: {msg.errorMessage}
                              </p>
                            )}

                            <div className="mt-1 flex items-center justify-end gap-1 text-[10px] text-slate-500 dark:text-slate-300/80 font-mono tabular-nums">
                              <span>{formatClock(msg.timestamp)}</span>
                              {isOutbound && (
                                <span>
                                  {msg.status === 'read' ? (
                                    <CheckCheck className="w-3.5 h-3.5 text-sky-500" />
                                  ) : msg.status === 'delivered' ? (
                                    <CheckCheck className="w-3.5 h-3.5 text-slate-500 dark:text-slate-300" />
                                  ) : msg.status === 'failed' ? (
                                    <AlertCircle className="w-3.5 h-3.5 text-rose-500" />
                                  ) : (
                                    <Check className="w-3.5 h-3.5 text-slate-500 dark:text-slate-300" />
                                  )}
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                      </React.Fragment>
                    );
                  })
                )}
                <div ref={chatEndRef} />
              </div>

              {/* Optional Inline Approved Template Sender Drawer */}
              {templateDrawerOpen && (
                <div className="px-4 py-3 bg-white dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800 space-y-3 shrink-0">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-900 dark:text-white">
                      Send Approved WhatsApp Template
                    </span>
                    <button
                      type="button"
                      onClick={() => setTemplateDrawerOpen(false)}
                      className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                  {approvedTemplates.length === 0 ? (
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      No approved templates synced yet. Sync your Meta templates in Template Studio first.
                    </p>
                  ) : (
                    <div className="space-y-2.5">
                      <select
                        value={selectedTemplate?.id || ''}
                        onChange={(e) => {
                          setSelectedTemplateId(e.target.value);
                          setTemplateVars({});
                        }}
                        className="w-full px-3 py-2 text-xs rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
                      >
                        {approvedTemplates.map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.name} ({t.language || 'en_US'})
                          </option>
                        ))}
                      </select>

                      {selectedTemplateVarIndices.length > 0 && (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          {selectedTemplateVarIndices.map((varIdx) => (
                            <input
                              key={varIdx}
                              type="text"
                              value={templateVars[varIdx] || ''}
                              onChange={(e) =>
                                setTemplateVars((prev) => ({ ...prev, [varIdx]: e.target.value }))
                              }
                              placeholder={`Variable {{${varIdx}}}`}
                              className="px-3 py-1.5 text-xs rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
                            />
                          ))}
                        </div>
                      )}

                      {selectedTemplate && (
                        <div className="flex items-center justify-between gap-3">
                          <p className="text-[11px] text-slate-600 dark:text-slate-300 line-clamp-2 flex-1">
                            {renderTemplateBody(selectedTemplate.bodyText || '', templateVars)}
                          </p>
                          <button
                            type="button"
                            disabled={sending}
                            onClick={() => void handleSendSelectedTemplate()}
                            className="px-4 py-2 rounded-lg text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                          >
                            {sending ? 'Sending...' : 'Send Template'}
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Live Intervention Composer */}
              <form
                onSubmit={(e) => void handleSendText(e)}
                className="px-4 py-3 bg-[#F0F2F5] dark:bg-[#202C33] border-t border-slate-200 dark:border-slate-800 space-y-2 shrink-0"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1 p-0.5 bg-slate-200/80 dark:bg-slate-800 rounded-lg">
                    <button
                      type="button"
                      onClick={() => setComposerMode('whatsapp')}
                      className={`px-2.5 py-1 rounded-md text-[11px] font-semibold transition-colors cursor-pointer ${
                        composerMode === 'whatsapp'
                          ? 'bg-white dark:bg-slate-900 text-emerald-700 dark:text-emerald-400 shadow-xs'
                          : 'text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      WhatsApp Reply
                    </button>
                    <button
                      type="button"
                      onClick={() => setComposerMode('internal_note')}
                      className={`px-2.5 py-1 rounded-md text-[11px] font-semibold transition-colors cursor-pointer ${
                        composerMode === 'internal_note'
                          ? 'bg-amber-100 dark:bg-amber-900/60 text-amber-800 dark:text-amber-200'
                          : 'text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      Private Note
                    </button>
                  </div>
                  <span className="text-[11px] text-slate-500 dark:text-slate-400 hidden sm:inline">
                    {composerMode === 'whatsapp'
                      ? 'Reply directly to this customer on WhatsApp'
                      : 'Visible only to your internal team'}
                  </span>
                </div>

                <div className="flex items-end gap-2">
                  <textarea
                    rows={1}
                    value={draftText}
                    onChange={(e) => setDraftText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        void handleSendText();
                      }
                    }}
                    placeholder={
                      composerMode === 'whatsapp'
                        ? windowInfo?.expired
                          ? '24h window closed — use Template button above or send a note...'
                          : `Intervene in ${selectedApp ? selectedApp.name : 'app'} chat — type a WhatsApp message...`
                        : 'Write a private team note...'
                    }
                    className="input-3d flex-1 resize-none px-3.5 py-2.5 rounded-xl text-sm text-slate-900 dark:text-white placeholder:text-slate-400 max-h-32"
                  />
                  <button
                    type="submit"
                    disabled={!draftText.trim() || sending}
                    className={`px-4 py-2.5 rounded-xl text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer flex items-center gap-1.5 disabled:opacity-50 ${
                      composerMode === 'internal_note' ? 'btn-4d-amber' : 'btn-4d-emerald'
                    }`}
                  >
                    <Send className="w-4 h-4" />
                    {sending ? 'Sending' : composerMode === 'internal_note' ? 'Save Note' : 'Send'}
                  </button>
                </div>
              </form>
            </>
          )}
        </section>
      </div>

      <MediaPreviewModal preview={mediaPreview} onClose={() => setMediaPreview(null)} />
    </div>
  );
};
