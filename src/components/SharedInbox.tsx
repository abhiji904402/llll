import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Search,
  Send,
  Paperclip,
  Image as ImageIcon,
  Video,
  Mic,
  ListTree,
  StickyNote,
  Check,
  CheckCheck,
  AlertCircle,
  Clock,
  PhoneCall,
  PhoneOutgoing,
  FileText,
  UserCheck,
  CheckCircle2,
  RotateCcw,
  Plus,
  X,
  Shuffle,
  MessageSquarePlus,
  LayoutTemplate,
  Copy,
  Pencil,
  ExternalLink,
  Trash2,
  ArrowRightLeft,
  ShieldCheck,
  ArrowLeft,
  Info,
  RefreshCw,
  Pin,
  PinOff,
  ChevronLeft,
} from 'lucide-react';
import {
  AttachmentModal,
  NewChatModal,
  TemplatePickerModal,
} from './InboxModals';
import {
  ChatMediaAttachment,
  MediaPreviewModal,
  type MediaPreviewPayload,
} from './ChatMediaAttachment';
import { apiFetch } from '../lib/api';
import type {
  AgentProfile,
  Contact,
  Conversation,
  LeadStage,
  Message,
  MessageTemplate,
} from '../types';

type InboxFilter = 'all' | 'mine' | 'unassigned' | 'open' | 'resolved';

interface SharedInboxProps {
  currentUserId: string;
  isAdmin: boolean;
  agents: AgentProfile[];
  contacts: Contact[];
  conversations: Conversation[];
  messages: Message[];
  templates: MessageTemplate[];
  connectedAppNames?: string[];
  selectedConversationId: string | null;
  onSelectConversation: (conversationId: string) => void;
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
  onStartNewChat: (params: {
    phone: string;
    name: string;
    messageMode?: 'template' | 'text';
    textBody?: string;
    template?: MessageTemplate;
    variables?: string[];
    templateHeaderMediaUrl?: string;
    renderedBody: string;
  }) => Promise<void>;
  onSyncTemplates: () => Promise<void>;
  onAssignAgent: (conversationId: string, agentId: string, note?: string) => Promise<void>;
  onAutoAssignRoundRobin: (conversationId: string) => Promise<void>;
  onToggleResolve: (conversation: Conversation) => Promise<void>;
  onDeleteConversation: (conversation: Conversation) => Promise<void>;
  onUpdateContact: (contactId: string, patch: Partial<Contact>) => Promise<void>;
  onRetryMessage: (msg: Message, conversation: Conversation) => Promise<void>;
  onInitiateCall: (phone: string, name: string, contactId?: string) => void;
  onRefreshInbox?: () => Promise<void>;
  onToast: (message: string, tone?: 'info' | 'success' | 'error') => void;
}

function getWindowStatus(
  lastInboundAt: number,
  nowMs: number
): {
  expired: boolean;
  compactLabel: string;
  fullLabel: string;
  urgent: boolean;
} {
  const remainingMs = (lastInboundAt || 0) + 24 * 60 * 60 * 1000 - nowMs;
  if (remainingMs <= 0) {
    return {
      expired: true,
      compactLabel: 'Window Expired',
      fullLabel: 'Window Expired - Template Required',
      urgent: true,
    };
  }
  const hours = Math.floor(remainingMs / (60 * 60 * 1000));
  const mins = Math.floor((remainingMs % (60 * 60 * 1000)) / (60 * 1000));
  const label = `${String(hours).padStart(2, '0')}h ${String(mins).padStart(2, '0')}m left`;
  return {
    expired: false,
    compactLabel: label,
    fullLabel: label,
    urgent: hours < 3,
  };
}

function formatTime(ts: number): string {
  return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

const AVATAR_PALETTES = [
  'bg-gradient-to-br from-emerald-500 to-teal-600 text-white',
  'bg-gradient-to-br from-sky-500 to-blue-600 text-white',
  'bg-gradient-to-br from-indigo-500 to-blue-700 text-white',
  'bg-gradient-to-br from-amber-500 to-orange-600 text-white',
  'bg-gradient-to-br from-rose-500 to-pink-600 text-white',
  'bg-gradient-to-br from-teal-500 to-cyan-600 text-white',
];

function getAvatarTone(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) % AVATAR_PALETTES.length;
  }
  return AVATAR_PALETTES[Math.abs(hash) % AVATAR_PALETTES.length];
}

export const SharedInbox: React.FC<SharedInboxProps> = ({
  currentUserId,
  isAdmin,
  agents,
  contacts,
  conversations,
  messages,
  templates,
  connectedAppNames = [],
  selectedConversationId,
  onSelectConversation,
  onSendMessage,
  onStartNewChat,
  onSyncTemplates,
  onAssignAgent,
  onAutoAssignRoundRobin,
  onToggleResolve,
  onDeleteConversation,
  onUpdateContact,
  onRetryMessage,
  onInitiateCall,
  onRefreshInbox,
  onToast,
}) => {
  const [filter, setFilter] = useState<InboxFilter>('all');
  const [searchTerm, setSearchTerm] = useState('');
  const [composerMode, setComposerMode] = useState<'whatsapp' | 'internal_note'>('whatsapp');
  const [draftText, setDraftText] = useState('');
  const [sending, setSending] = useState(false);
  const [refreshingInbox, setRefreshingInbox] = useState(false);
  const [retryingMsgId, setRetryingMsgId] = useState<string | null>(null);
  const [attachingTplMsgId, setAttachingTplMsgId] = useState<string | null>(null);
  const [openPickerMsgId, setOpenPickerMsgId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [showTransferModal, setShowTransferModal] = useState(false);
  const [transferTargetUid, setTransferTargetUid] = useState('');
  const [transferNote, setTransferNote] = useState('');
  const [transferring, setTransferring] = useState(false);
  const [deletingConv, setDeletingConv] = useState(false);
  const [mobilePane, setMobilePane] = useState<'list' | 'chat' | 'info'>('list');
  const [crmPinned, setCrmPinned] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('voxcloud_crm_panel_pinned') === 'true';
    } catch {
      return false;
    }
  });
  const [crmRevealed, setCrmRevealed] = useState(false);
  const [crmFocused, setCrmFocused] = useState(false);
  const crmHideTimerRef = useRef<number | null>(null);
  const [nowMs, setNowMs] = useState(Date.now());

  // Modals
  const [showNewChatModal, setShowNewChatModal] = useState(false);
  const [showTemplateModal, setShowTemplateModal] = useState(false);
  const [attachmentModalType, setAttachmentModalType] = useState<'image' | 'video' | 'document' | null>(null);
  const [mediaPreview, setMediaPreview] = useState<MediaPreviewPayload | null>(null);

  // Right CRM Inspector state
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState('');
  const [newTagInput, setNewTagInput] = useState('');
  const [newFieldKey, setNewFieldKey] = useState('');
  const [newFieldVal, setNewFieldVal] = useState('');
  const [showAddOrder, setShowAddOrder] = useState(false);
  const [orderTitle, setOrderTitle] = useState('');
  const [orderAmount, setOrderAmount] = useState('');
  const [orderStatus, setOrderStatus] = useState('Open Inquiry');

  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 30000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem('voxcloud_crm_panel_pinned', String(crmPinned));
    } catch {
      // Ignore storage failures
    }
    if (crmPinned) {
      if (crmHideTimerRef.current !== null) {
        window.clearTimeout(crmHideTimerRef.current);
        crmHideTimerRef.current = null;
      }
      setCrmRevealed(false);
    }
  }, [crmPinned]);

  useEffect(() => {
    return () => {
      if (crmHideTimerRef.current !== null) {
        window.clearTimeout(crmHideTimerRef.current);
      }
    };
  }, []);

  const handleCrmEnter = (): void => {
    if (crmHideTimerRef.current !== null) {
      window.clearTimeout(crmHideTimerRef.current);
      crmHideTimerRef.current = null;
    }
    if (!crmPinned) {
      setCrmRevealed(true);
    }
  };

  const handleCrmLeave = (): void => {
    if (crmPinned) return;
    if (crmHideTimerRef.current !== null) {
      window.clearTimeout(crmHideTimerRef.current);
    }
    crmHideTimerRef.current = window.setTimeout(() => {
      setCrmRevealed(false);
      crmHideTimerRef.current = null;
    }, 200);
  };

  const isCrmFloatingVisible = !crmPinned && (crmRevealed || crmFocused);

  const filteredConversations = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return [...conversations]
      .sort((a, b) => b.lastMessageAt - a.lastMessageAt)
      .filter((c) => {
        if (filter === 'mine' && c.assignedAgentId !== currentUserId) return false;
        if (filter === 'unassigned' && Boolean(c.assignedAgentId)) return false;
        if (filter === 'open' && c.status !== 'open') return false;
        if (filter === 'resolved' && c.status !== 'resolved') return false;
        if (!q) return true;
        return (
          c.contactName.toLowerCase().includes(q) ||
          c.contactPhone.toLowerCase().includes(q) ||
          c.lastMessagePreview.toLowerCase().includes(q)
        );
      });
  }, [conversations, filter, searchTerm, currentUserId]);

  const activeConversation =
    conversations.find((c) => c.id === selectedConversationId) || filteredConversations[0] || null;

  const activeContact = useMemo<Contact | null>(() => {
    if (!activeConversation) return null;
    const convDigits = activeConversation.contactPhone.replace(/[^\d]/g, '');
    const matched = contacts.find(
      (ct) =>
        ct.id === activeConversation.contactId ||
        (convDigits && ct.phone.replace(/[^\d]/g, '') === convDigits)
    );
    if (matched) return { ...matched, tags: Array.isArray(matched.tags) ? matched.tags : [] };
    // Synthesize a safe fallback CRM record so the chat stream & delete controls never blank out
    return {
      id: activeConversation.contactId || `ct_${convDigits || 'unknown'}`,
      ownerId: activeConversation.ownerId,
      memberIds: activeConversation.memberIds,
      phone: activeConversation.contactPhone,
      name: activeConversation.contactName,
      tags: [],
      leadStage: 'New',
      callPermissionStatus: 'none',
    };
  }, [activeConversation, contacts]);

  const threadMessages = useMemo(() => {
    if (!activeConversation) return [];
    const activeDigits = activeConversation.contactPhone.replace(/[^\d]/g, '');
    return messages
      .filter((m) => {
        if (m.conversationId === activeConversation.id) return true;
        if (!activeDigits || activeDigits.length < 7) return false;
        const msgConvDigitsMatch = m.conversationId.match(/(\d{7,16})/);
        if (msgConvDigitsMatch && msgConvDigitsMatch[1].endsWith(activeDigits.slice(-10))) {
          return true;
        }
        return false;
      })
      .sort((a, b) => a.timestamp - b.timestamp);
  }, [messages, activeConversation]);

  // Auto-scroll to latest message
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [activeConversation?.id, threadMessages.length]);

  // Reset contact name edit & delete confirm state when switching threads
  useEffect(() => {
    setEditingName(false);
    setConfirmDeleteId(null);
    setNameDraft(activeContact?.name || '');
  }, [activeContact?.id, activeContact?.name, activeConversation?.id]);

  const windowInfo = activeConversation
    ? getWindowStatus(activeConversation.lastInboundAt, nowMs)
    : null;

  const sendCurrentDraft = async (): Promise<void> => {
    if (!activeConversation || !draftText.trim() || sending) return;
    setSending(true);
    try {
      await onSendMessage({
        conversation: activeConversation,
        mode: composerMode,
        type: 'text',
        body: draftText.trim(),
      });
      setDraftText('');
    } finally {
      setSending(false);
    }
  };

  const handleSubmitMessage = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    await sendCurrentDraft();
  };

  const handleQuickAction = async (
    type: 'audio' | 'interactive' | 'call_permission'
  ): Promise<void> => {
    if (!activeConversation || sending) return;
    setSending(true);
    try {
      if (type === 'audio') {
        await onSendMessage({
          conversation: activeConversation,
          mode: 'whatsapp',
          type: 'audio',
          body: 'Voice note recorded by agent (0:18)',
          mediaName: 'agent_voice_note.ogg',
        });
      } else if (type === 'interactive') {
        await onSendMessage({
          conversation: activeConversation,
          mode: 'whatsapp',
          type: 'interactive',
          body: 'Please pick how you would like our team to follow up today:',
        });
      } else if (type === 'call_permission') {
        await onSendMessage({
          conversation: activeConversation,
          mode: 'whatsapp',
          type: 'call_permission',
          body: 'May our specialist call you on WhatsApp to walk through your setup?',
        });
      }
    } finally {
      setSending(false);
    }
  };

  const handleSaveContactName = async (): Promise<void> => {
    if (!activeContact) return;
    const trimmed = nameDraft.trim().slice(0, 120);
    if (!trimmed) {
      setNameDraft(activeContact.name);
      setEditingName(false);
      return;
    }
    if (trimmed !== activeContact.name) {
      await onUpdateContact(activeContact.id, { name: trimmed });
      onToast('Contact name updated.', 'success');
    }
    setEditingName(false);
  };

  const handleCopyPhone = async (phone: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(phone);
      onToast(`Copied ${phone}`, 'info');
    } catch {
      onToast('Unable to access clipboard in this browser.', 'error');
    }
  };

  const handleAddTag = async (): Promise<void> => {
    if (!activeContact || !newTagInput.trim()) return;
    const cleaned = newTagInput.trim().slice(0, 30);
    const currentTags = activeContact.tags || [];
    if (currentTags.includes(cleaned)) {
      setNewTagInput('');
      return;
    }
    await onUpdateContact(activeContact.id, {
      tags: [...currentTags, cleaned].slice(0, 15),
    });
    setNewTagInput('');
  };

  const handleRemoveTag = async (tag: string): Promise<void> => {
    if (!activeContact) return;
    await onUpdateContact(activeContact.id, {
      tags: (activeContact.tags || []).filter((t) => t !== tag),
    });
  };

  const handleAddCustomField = async (): Promise<void> => {
    if (!activeContact || !newFieldKey.trim() || !newFieldVal.trim()) return;
    await onUpdateContact(activeContact.id, {
      customFields: {
        ...(activeContact.customFields || {}),
        [newFieldKey.trim()]: newFieldVal.trim(),
      },
    });
    setNewFieldKey('');
    setNewFieldVal('');
  };

  const handleAddOrderRecord = async (): Promise<void> => {
    if (!activeContact || !orderTitle.trim()) return;
    const existing = activeContact.orderHistory || [];
    const nextRecord = {
      id: `INQ-${String(Date.now()).slice(-5)}`,
      title: orderTitle.trim().slice(0, 120),
      amount: orderAmount.trim() || '—',
      status: orderStatus.trim() || 'Open Inquiry',
      date: new Date().toLocaleDateString([], { month: 'short', day: '2-digit', year: 'numeric' }),
    };
    await onUpdateContact(activeContact.id, {
      orderHistory: [nextRecord, ...existing].slice(0, 25),
    });
    setOrderTitle('');
    setOrderAmount('');
    setOrderStatus('Open Inquiry');
    setShowAddOrder(false);
    onToast('Order / inquiry logged to customer profile.', 'success');
  };

  const handleRemoveOrderRecord = async (orderId: string): Promise<void> => {
    if (!activeContact) return;
    await onUpdateContact(activeContact.id, {
      orderHistory: (activeContact.orderHistory || []).filter((o) => o.id !== orderId),
    });
  };

  const handleRetryFailed = async (msg: Message): Promise<void> => {
    if (!activeConversation || retryingMsgId) return;
    setRetryingMsgId(msg.id);
    try {
      await onRetryMessage(msg, activeConversation);
    } finally {
      setRetryingMsgId(null);
    }
  };

  const handleAttachTemplateToPlaceholder = async (
    msg: Message,
    templateName: string
  ): Promise<void> => {
    if (!templateName || attachingTplMsgId) return;
    const matched = templates.find((t) => t.name === templateName);
    setAttachingTplMsgId(msg.id);
    try {
      await apiFetch(`/api/workspace/messages/${encodeURIComponent(msg.id)}/template`, {
        method: 'PATCH',
        body: JSON.stringify({
          templateName,
          languageCode: matched?.language,
        }),
      });
      await onRefreshInbox?.();
      onToast(`Full template "${templateName}" attached to message.`, 'success');
    } catch (err) {
      onToast(
        err instanceof Error ? err.message : 'Unable to attach template text.',
        'error'
      );
    } finally {
      setAttachingTplMsgId(null);
    }
  };

  return (
    <>
      <div className="relative h-full flex flex-col lg:grid lg:grid-cols-12 card-3d rounded-2xl overflow-hidden">
        {/* LEFT PANE: Conversation Queue & New Chat */}
        <aside
          className={`${
            mobilePane === 'list' ? 'flex' : 'hidden lg:flex'
          } flex-1 lg:flex-none lg:col-span-3 lg:border-r border-[#E2EBF6] dark:border-slate-800/80 flex-col min-h-0 bg-[#F7FAFE] dark:bg-[#0B1222]`}
        >
          <div className="p-3 sm:p-3.5 border-b border-[#E2EBF6] dark:border-slate-800/80 bg-gradient-to-b from-white to-[#F9FBFF] dark:from-[#121C30] dark:to-[#0E1626] space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <span className="text-xs font-bold text-slate-800 dark:text-slate-100 block">
                  All Chats ({filteredConversations.length})
                </span>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  disabled={refreshingInbox}
                  onClick={async () => {
                    if (!onRefreshInbox) return;
                    setRefreshingInbox(true);
                    try {
                      await onRefreshInbox();
                      onToast('Inbox synced with latest messages.', 'info');
                    } finally {
                      setRefreshingInbox(false);
                    }
                  }}
                  className="btn-4d-white p-2 text-slate-600 dark:text-slate-300 rounded-xl cursor-pointer disabled:opacity-60"
                  title="Refresh & Sync All Chats"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${refreshingInbox ? 'animate-spin' : ''}`} />
                </button>
                {isAdmin && (
                  <button
                    type="button"
                    onClick={() => setShowNewChatModal(true)}
                    className="btn-4d-primary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-xl whitespace-nowrap cursor-pointer"
                  >
                    <MessageSquarePlus className="w-3.5 h-3.5" />
                    New Chat
                  </button>
                )}
              </div>
            </div>

            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Search name or phone..."
                className="input-3d w-full pl-8 pr-3 py-2 text-xs rounded-xl"
              />
            </div>

            <div className="segmented-3d-track flex items-center gap-1 p-1 rounded-xl overflow-x-auto">
              {(
                isAdmin
                  ? ([
                      ['all', 'All'],
                      ['mine', 'Mine'],
                      ['unassigned', 'Unassigned'],
                      ['open', 'Open'],
                      ['resolved', 'Resolved'],
                    ] as [InboxFilter, string][])
                  : ([
                      ['all', 'My Chats'],
                      ['open', 'Open'],
                      ['resolved', 'Resolved'],
                    ] as [InboxFilter, string][])
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setFilter(key)}
                  className={`flex-1 px-2 py-1.5 text-[11px] font-medium rounded-lg whitespace-nowrap cursor-pointer ${
                    filter === key
                      ? 'segmented-3d-tab-active'
                      : 'segmented-3d-tab'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-2 space-y-1.5">
            {filteredConversations.length === 0 ? (
              <div className="p-6 text-center space-y-2.5">
                <p className="text-xs font-medium text-slate-700 dark:text-slate-200">No conversations match</p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  {isAdmin
                    ? 'Start a new WhatsApp chat or adjust your queue filter.'
                    : 'No chats assigned to you match this filter yet.'}
                </p>
                {isAdmin && (
                  <button
                    type="button"
                    onClick={() => setShowNewChatModal(true)}
                    className="btn-4d-white inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-sky-700 dark:text-sky-300 rounded-xl cursor-pointer"
                  >
                    <MessageSquarePlus className="w-3.5 h-3.5" />
                    Start New Chat
                  </button>
                )}
              </div>
            ) : (
              filteredConversations.map((conv) => {
                const isSelected = activeConversation?.id === conv.id;
                const win = getWindowStatus(conv.lastInboundAt, nowMs);
                const convDigits = conv.contactPhone.replace(/[^\d]/g, '');
                const contact = contacts.find(
                  (c) =>
                    c.id === conv.contactId ||
                    (convDigits && c.phone.replace(/[^\d]/g, '') === convDigits)
                );

                return (
                  <button
                    key={conv.id}
                    type="button"
                    onClick={() => {
                      onSelectConversation(conv.id);
                      setMobilePane('chat');
                    }}
                    className={`w-full text-left px-3 py-3 rounded-xl cursor-pointer transition-all ${
                      isSelected
                        ? 'bg-emerald-50/90 dark:bg-emerald-950/60 border border-emerald-200/90 dark:border-emerald-500/45 shadow-xs dark:shadow-[inset_0_1px_0_rgba(52,211,153,0.22),0_3px_0_#022c22,0_8px_16px_-6px_rgba(0,0,0,0.6)]'
                        : 'card-3d hover:border-sky-200 dark:hover:border-sky-500/40 hover:-translate-y-0.5'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2 mb-1">
                      <div className="flex items-center gap-2.5 min-w-0">
                        {contact?.avatarUrl ? (
                          <img
                            src={contact.avatarUrl}
                            alt={conv.contactName}
                            referrerPolicy="no-referrer"
                            className="w-9 h-9 rounded-full object-cover border border-[#E2EBF5] dark:border-slate-700 shrink-0"
                          />
                        ) : (
                          <div
                            className={`w-9 h-9 rounded-full font-bold text-xs flex items-center justify-center shrink-0 shadow-xs ${getAvatarTone(
                              conv.contactPhone || conv.contactName
                            )}`}
                          >
                            {conv.contactName.slice(0, 2).toUpperCase()}
                          </div>
                        )}
                        <div className="min-w-0">
                          <p className="text-xs font-bold text-slate-900 dark:text-slate-100 truncate">
                            {conv.contactName}
                          </p>
                          <p className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                            {conv.contactPhone}
                          </p>
                        </div>
                      </div>
                      <div className="text-right shrink-0">
                        <p className="text-[10px] font-mono tabular-nums text-slate-400 dark:text-slate-500">
                          {formatTime(conv.lastMessageAt)}
                        </p>
                        {conv.unreadCount > 0 && (
                          <span className="inline-block mt-1 px-1.5 py-0.5 text-[10px] font-mono font-bold text-white bg-emerald-600 rounded-md tabular-nums">
                            {conv.unreadCount}
                          </span>
                        )}
                      </div>
                    </div>

                    <p className="text-xs text-slate-600 dark:text-slate-300 truncate mt-1.5">
                      {conv.lastMessagePreview}
                    </p>

                    <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400 mt-2 gap-2">
                      <span className="truncate">
                        {conv.assignedAgentName ? conv.assignedAgentName : 'Unassigned'} ·{' '}
                        {conv.assignedTeam}
                      </span>
                      <span
                        className={`font-mono tabular-nums shrink-0 ${
                          win.expired
                            ? 'text-amber-700 dark:text-amber-400'
                            : win.urgent
                            ? 'text-amber-600 dark:text-amber-300'
                            : 'text-emerald-700 dark:text-emerald-400'
                        }`}
                      >
                        {win.compactLabel}
                      </span>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </aside>

        {/* CENTER PANE: Real-Time Chat Stream & Smart Composer */}
        <section
          className={`${
            mobilePane === 'chat' ? 'flex' : 'hidden lg:flex'
          } flex-1 lg:flex-none ${
            crmPinned ? 'lg:col-span-6' : 'lg:col-span-9'
          } flex-col min-h-0 bg-[#F4F8FC] dark:bg-[#080D18] transition-all duration-200`}
        >
          {activeConversation && activeContact ? (
            <>
              {/* Conversation Top Bar */}
              <header className="px-3 sm:px-5 py-2.5 sm:py-3 bg-white dark:bg-[#11192A] border-b border-[#E2EBF6] dark:border-slate-800/80 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 sm:gap-4">
                <div className="flex items-center justify-between gap-2 min-w-0">
                  <div className="flex items-center gap-2 min-w-0">
                    <button
                      type="button"
                      onClick={() => setMobilePane('list')}
                      aria-label="Back to chat list"
                      className="lg:hidden btn-4d-icon min-h-[38px] min-w-[38px] flex items-center justify-center rounded-xl text-slate-700 dark:text-slate-200 cursor-pointer shrink-0"
                    >
                      <ArrowLeft className="w-4 h-4" />
                    </button>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 sm:gap-2">
                        <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100 truncate">
                          {activeConversation.contactName}
                        </h2>
                        <span className="hidden sm:inline text-xs text-slate-400 dark:text-slate-600">·</span>
                        <span className="hidden sm:inline text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                          {activeConversation.contactPhone}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                        <Clock className="w-3 h-3 text-slate-400 dark:text-slate-500 shrink-0" />
                        <span
                          className={`font-mono tabular-nums font-medium truncate ${
                            windowInfo?.expired
                              ? 'text-amber-700 dark:text-amber-400'
                              : windowInfo?.urgent
                              ? 'text-amber-600 dark:text-amber-300'
                              : 'text-emerald-700 dark:text-emerald-400'
                          }`}
                        >
                          {windowInfo?.fullLabel}
                        </span>
                      </div>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => setMobilePane('info')}
                    aria-label="Open customer CRM details"
                    className="lg:hidden btn-4d-icon min-h-[38px] min-w-[38px] flex items-center justify-center rounded-xl text-sky-700 dark:text-sky-300 cursor-pointer shrink-0"
                    title="Customer CRM Info"
                  >
                    <Info className="w-4 h-4" />
                  </button>
                </div>

                <div className="flex items-center gap-1.5 shrink-0 overflow-x-auto no-scrollbar pb-0.5 sm:pb-0 sm:flex-wrap sm:justify-end">
                  <button
                    type="button"
                    onClick={() =>
                      onInitiateCall(
                        activeConversation.contactPhone,
                        activeConversation.contactName,
                        activeContact.id
                      )
                    }
                    className="btn-4d-emerald inline-flex items-center gap-1.5 px-2.5 py-1.5 min-h-[36px] text-xs font-semibold rounded-xl whitespace-nowrap cursor-pointer shrink-0"
                    title="Call customer on WhatsApp WebRTC"
                  >
                    <PhoneCall className="w-3.5 h-3.5" />
                    Call
                  </button>

                  {activeContact.callPermissionStatus !== 'granted' && (
                    <button
                      type="button"
                      onClick={() =>
                        void onSendMessage({
                          conversation: activeConversation,
                          mode: 'whatsapp',
                          type: 'call_permission',
                          body: 'Sent WhatsApp Call Permission Request',
                        })
                      }
                      className="btn-4d-white inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-sky-700 dark:text-sky-300 rounded-xl whitespace-nowrap cursor-pointer"
                      title="Ask customer for WhatsApp calling permission"
                    >
                      <PhoneOutgoing className="w-3.5 h-3.5" />
                      Call Perm
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      const otherAgent = agents.find((a) => a.uid !== activeConversation.assignedAgentId);
                      setTransferTargetUid(otherAgent?.uid || '');
                      setTransferNote('');
                      setShowTransferModal(true);
                    }}
                    className="btn-4d-white inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold text-indigo-700 dark:text-indigo-300 rounded-xl whitespace-nowrap cursor-pointer"
                    title="Transfer / assign this chat to another employee"
                  >
                    <ArrowRightLeft className="w-3.5 h-3.5" />
                    Transfer
                  </button>

                  {isAdmin && !activeConversation.assignedAgentId && (
                    <button
                      type="button"
                      onClick={() => void onAutoAssignRoundRobin(activeConversation.id)}
                      className="btn-4d-white inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold text-sky-700 dark:text-sky-300 rounded-xl whitespace-nowrap cursor-pointer"
                    >
                      <Shuffle className="w-3.5 h-3.5" />
                      Auto-Assign
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => void onToggleResolve(activeConversation)}
                    className={`btn-4d-white inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold rounded-xl whitespace-nowrap cursor-pointer ${
                      activeConversation.status === 'resolved'
                        ? 'text-slate-700 dark:text-slate-200'
                        : 'text-emerald-700 dark:text-emerald-300'
                    }`}
                  >
                    {activeConversation.status === 'resolved' ? (
                      <>
                        <RotateCcw className="w-3.5 h-3.5" />
                        Reopen
                      </>
                    ) : (
                      <>
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Resolve
                      </>
                    )}
                  </button>

                  {isAdmin &&
                    (confirmDeleteId === activeConversation.id ? (
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          disabled={deletingConv}
                          onClick={async () => {
                            setDeletingConv(true);
                            try {
                              await onDeleteConversation(activeConversation);
                              setConfirmDeleteId(null);
                            } finally {
                              setDeletingConv(false);
                            }
                          }}
                          className="btn-4d-danger px-2.5 py-1.5 text-xs font-semibold rounded-xl whitespace-nowrap cursor-pointer disabled:opacity-50"
                        >
                          {deletingConv ? 'Deleting...' : 'Delete'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="btn-4d-icon p-1.5 text-slate-500 rounded-xl cursor-pointer"
                          title="Cancel delete"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(activeConversation.id)}
                        className="btn-4d-icon p-1.5 text-slate-400 hover:text-red-600 rounded-xl cursor-pointer"
                        title="Delete Chat (Admin Only)"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    ))}
                </div>
              </header>

              {/* Message Feed */}
              <div className="flex-1 overflow-y-auto p-5 space-y-3">
                {threadMessages.map((msg) => {
                  if (msg.direction === 'internal_note') {
                    return (
                      <div key={msg.id} className="flex justify-center">
                        <div className="max-w-lg w-full bg-[#FEFCE8] dark:bg-amber-950/50 border border-amber-200 dark:border-amber-500/40 rounded-xl px-4 py-2.5 shadow-xs">
                          <div className="flex items-center justify-between text-[11px] text-amber-800 dark:text-amber-300 mb-1">
                            <span className="inline-flex items-center gap-1.5 font-semibold">
                              <StickyNote className="w-3.5 h-3.5" />
                              Private Agent Note · {msg.senderName}
                            </span>
                            <span className="font-mono tabular-nums">
                              {formatTime(msg.timestamp)}
                            </span>
                          </div>
                          <p className="text-xs text-amber-950 dark:text-amber-100 leading-relaxed whitespace-pre-wrap">
                            {msg.body}
                          </p>
                        </div>
                      </div>
                    );
                  }

                  if (msg.direction === 'call_event') {
                    return (
                      <div key={msg.id} className="flex justify-center">
                        <div className="card-3d inline-flex items-center gap-2 px-3.5 py-1.5 rounded-xl text-xs text-slate-600 dark:text-slate-300">
                          <PhoneCall className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400" />
                          <span>{msg.body}</span>
                          <span className="text-slate-400 dark:text-slate-600">·</span>
                          <span className="font-mono tabular-nums text-[11px] text-slate-400 dark:text-slate-500">
                            {formatTime(msg.timestamp)}
                          </span>
                        </div>
                      </div>
                    );
                  }

                  const isOutbound = msg.direction === 'outbound';
                  const isMediaMessage =
                    msg.type === 'image' ||
                    msg.type === 'video' ||
                    msg.type === 'document' ||
                    msg.type === 'audio';
                  const isGenericExternalPlaceholder =
                    isOutbound &&
                    (msg.senderId === 'external_device' ||
                      msg.senderName === 'External App / Device' ||
                      msg.senderName === 'External App / Template' ||
                      msg.body.startsWith('Message sent from connected app') ||
                      msg.body.startsWith('External API ') ||
                      msg.body.includes('Meta status webhook does not include message text'));
                  const fallbackAppName =
                    connectedAppNames.length === 1
                      ? connectedAppNames[0]
                      : connectedAppNames.length > 1
                      ? connectedAppNames.join(' / ')
                      : '';
                  const senderAlreadyHasAppName =
                    Boolean(msg.senderName) &&
                    msg.senderName !== 'External App / Device' &&
                    msg.senderName !== 'External App / Template';
                  const displaySenderName =
                    isGenericExternalPlaceholder && !senderAlreadyHasAppName && fallbackAppName
                      ? `${fallbackAppName} (Connected App)`
                      : msg.senderName;
                  const placeholderAppLabel = senderAlreadyHasAppName
                    ? msg.senderName.replace(/\s*\(Connected App\)\s*$/i, '').trim()
                    : fallbackAppName || 'Connected App';

                  return (
                    <div
                      key={msg.id}
                      className={`flex ${isOutbound ? 'justify-end' : 'justify-start'}`}
                    >
                      <div
                        className={`max-w-[85%] sm:max-w-md rounded-2xl px-3.5 sm:px-4 py-2.5 ${
                          msg.status === 'failed'
                            ? 'bg-red-50/90 dark:bg-rose-950/60 border border-red-200 dark:border-rose-500/50 shadow-xs text-slate-900 dark:text-rose-100'
                            : isOutbound
                            ? 'bg-gradient-to-b from-[#ECFDF5] to-[#D1FAE5] dark:from-[#064E3B] dark:to-[#04392B] border border-emerald-200/90 dark:border-emerald-500/40 shadow-[inset_0_1.5px_0_#ffffff,0_2px_0_rgba(167,243,208,0.75),0_8px_16px_-8px_rgba(5,150,105,0.2)] dark:shadow-[inset_0_1px_0_rgba(52,211,153,0.28),0_3px_0_#022c22,0_10px_20px_-8px_rgba(0,0,0,0.65)] text-slate-900 dark:text-emerald-50'
                            : 'card-3d text-slate-900 dark:text-slate-100'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-4 mb-1">
                          <span className="text-[11px] font-semibold text-slate-700 dark:text-slate-200">
                            {displaySenderName}
                          </span>
                          <span className="text-[10px] text-slate-500 dark:text-slate-400 capitalize">
                            {msg.type !== 'text' ? msg.type.replace('_', ' ') : ''}
                          </span>
                        </div>

                        {isMediaMessage && (
                          <ChatMediaAttachment msg={msg} onOpenPreview={setMediaPreview} />
                        )}

                        {msg.type === 'call_permission' && (
                          <div className="mb-2 p-2.5 bg-white dark:bg-sky-950/60 border border-sky-200 dark:border-sky-500/40 rounded-lg">
                            <p className="text-[11px] font-semibold text-sky-700 dark:text-sky-300 flex items-center gap-1.5">
                              <PhoneOutgoing className="w-3.5 h-3.5" />
                              Meta Call Permission Request
                            </p>
                          </div>
                        )}

                        {msg.interactiveData?.replyToBody &&
                          !msg.interactiveData.replyToBody.includes(
                            'Meta status webhook does not include message text'
                          ) && (
                          <div className="mb-2 pl-2.5 pr-2 py-1.5 rounded-lg bg-slate-100/90 dark:bg-slate-900/70 border-l-3 border-emerald-500 text-[11px] text-slate-600 dark:text-slate-300">
                            <p className="font-semibold text-emerald-700 dark:text-emerald-400 truncate">
                              In reply to {msg.interactiveData.replyToSender || 'Sent Message'}
                            </p>
                            <p className="line-clamp-2 text-slate-600 dark:text-slate-300 break-words">
                              {msg.interactiveData.replyToBody}
                            </p>
                          </div>
                        )}

                        {isGenericExternalPlaceholder ? (
                          <div className="space-y-1.5">
                            <p className="text-xs font-medium text-emerald-950 dark:text-emerald-100 inline-flex items-center gap-1.5">
                              <LayoutTemplate className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                              {msg.type === 'template'
                                ? `Automated template via ${placeholderAppLabel}`
                                : `Automated message via ${placeholderAppLabel}`}
                            </p>
                            <div className="flex flex-wrap items-center gap-2 text-[10px]">
                              {isAdmin && templates.length > 0 && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setOpenPickerMsgId((prev) => (prev === msg.id ? null : msg.id))
                                  }
                                  className="text-emerald-700 dark:text-emerald-300 hover:underline font-medium cursor-pointer"
                                >
                                  {openPickerMsgId === msg.id ? 'Hide picker' : 'Select template'}
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => {
                                  const slug = (connectedAppNames[0] || 'oms')
                                    .trim()
                                    .toLowerCase()
                                    .replace(/[^a-z0-9_-]+/g, '-');
                                  const proxyBase = `${window.location.origin}/api/hub/proxy/${slug}`;
                                  void navigator.clipboard
                                    .writeText(proxyBase)
                                    .then(() =>
                                      onToast(
                                        `Copied Auto-Capture Proxy URL (${proxyBase}) — replace https://graph.facebook.com in ${slug}.`,
                                        'success'
                                      )
                                    )
                                    .catch(() => onToast('Unable to copy URL', 'error'));
                                }}
                                className="inline-flex items-center gap-1 text-emerald-700/80 dark:text-emerald-300/80 hover:text-emerald-900 dark:hover:text-emerald-200 cursor-pointer"
                                title="Copy VoxCloud Proxy Base URL to auto-capture full template text from external apps"
                              >
                                <Copy className="w-2.5 h-2.5" />
                                Copy capture URL
                              </button>
                            </div>
                            {isAdmin && openPickerMsgId === msg.id && templates.length > 0 && (
                              <select
                                disabled={attachingTplMsgId === msg.id}
                                defaultValue=""
                                onChange={(e) => {
                                  const val = e.target.value;
                                  if (val) {
                                    setOpenPickerMsgId(null);
                                    void handleAttachTemplateToPlaceholder(msg, val);
                                  }
                                }}
                                className="input-3d w-full px-2 py-1 text-[11px] rounded-lg"
                              >
                                <option value="">
                                  {attachingTplMsgId === msg.id
                                    ? 'Loading template...'
                                    : 'Choose approved template...'}
                                </option>
                                {templates
                                  .filter((t) => t.status === 'APPROVED')
                                  .map((t) => (
                                    <option key={t.id} value={t.name}>
                                      {t.name} ({t.language})
                                    </option>
                                  ))}
                              </select>
                            )}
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
                                  <div className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-emerald-500/15 dark:bg-emerald-400/15 border border-emerald-500/30 text-[10px] font-mono font-semibold text-emerald-800 dark:text-emerald-300">
                                    <LayoutTemplate className="w-3 h-3 shrink-0" />
                                    <span className="truncate">{tplLabel}</span>
                                  </div>
                                )}
                                <p className="text-xs leading-relaxed whitespace-pre-wrap break-words">
                                  {displayBody.split(/(https?:\/\/[^\s]+)/gi).map((part, idx) => {
                                    if (/^https?:\/\//i.test(part)) {
                                      const cleaned = part.replace(/[),.;!?]+$/, '');
                                      const trailing = part.slice(cleaned.length);
                                      return (
                                        <React.Fragment key={idx}>
                                          <a
                                            href={cleaned}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            className="text-sky-700 dark:text-sky-300 underline decoration-sky-400 underline-offset-2 hover:text-sky-900 dark:hover:text-sky-200 font-medium break-all"
                                          >
                                            {cleaned}
                                          </a>
                                          {trailing}
                                        </React.Fragment>
                                      );
                                    }
                                    return <React.Fragment key={idx}>{part}</React.Fragment>;
                                  })}
                                </p>
                              </div>
                            );
                          })()
                        )}

                        {msg.interactiveData?.buttons && msg.interactiveData.buttons.length > 0 && (
                          <div className="mt-2.5 pt-2 border-t border-sky-200/70 dark:border-sky-500/30 space-y-1.5">
                            {msg.interactiveData.buttons.map((btn) => (
                              <div
                                key={btn.id}
                                className="text-center py-1.5 px-3 bg-white dark:bg-slate-900/70 border border-sky-200 dark:border-sky-500/40 rounded-md text-xs font-medium text-sky-700 dark:text-sky-300"
                              >
                                {btn.title}
                              </div>
                            ))}
                          </div>
                        )}

                        {msg.interactiveData?.rows && msg.interactiveData.rows.length > 0 && (
                          <div className="mt-2.5 pt-2 border-t border-sky-200/70 dark:border-sky-500/30 space-y-1">
                            {msg.interactiveData.rows.map((row) => (
                              <div
                                key={row.id}
                                className="px-2.5 py-1.5 bg-white dark:bg-slate-900/70 border border-sky-200 dark:border-sky-500/40 rounded-md"
                              >
                                <p className="text-xs font-medium text-sky-700 dark:text-sky-300">{row.title}</p>
                                {row.description && (
                                  <p className="text-[10px] text-slate-500 dark:text-slate-400">{row.description}</p>
                                )}
                              </div>
                            ))}
                          </div>
                        )}

                        {msg.status === 'failed' && (
                          <div className="mt-2 px-2.5 py-2 bg-red-100/80 dark:bg-rose-950/70 border border-red-200 dark:border-rose-500/40 rounded-md space-y-1.5">
                            {msg.errorMessage && (
                              <p className="text-[11px] text-red-800 dark:text-rose-200 leading-snug">
                                {msg.errorMessage}
                              </p>
                            )}
                            {isOutbound && !isGenericExternalPlaceholder ? (
                              <button
                                type="button"
                                disabled={retryingMsgId === msg.id}
                                onClick={() => void handleRetryFailed(msg)}
                                className="btn-4d-white inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-red-700 dark:text-rose-300 rounded-lg cursor-pointer disabled:opacity-50"
                              >
                                <RotateCcw
                                  className={`w-3 h-3 ${retryingMsgId === msg.id ? 'animate-spin' : ''}`}
                                />
                                {retryingMsgId === msg.id ? 'Retrying...' : 'Retry Send'}
                              </button>
                            ) : isGenericExternalPlaceholder ? (
                              <p className="text-[10px] text-red-700/90 dark:text-rose-300/90">
                                Retry from {placeholderAppLabel} directly (original message text was not sent through VoxCloud).
                              </p>
                            ) : null}
                          </div>
                        )}

                        <div className="flex items-center justify-end gap-1.5 mt-1.5 text-[10px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                          <span>{formatTime(msg.timestamp)}</span>
                          {isOutbound && (
                            <>
                              {msg.status === 'failed' ? (
                                <span
                                  title={msg.errorMessage || 'Meta delivery failed'}
                                  className="inline-flex items-center gap-0.5 text-red-600 dark:text-rose-400 cursor-help"
                                >
                                  <AlertCircle className="w-3.5 h-3.5" />
                                </span>
                              ) : msg.status === 'read' ? (
                                <span title="Read by recipient">
                                  <CheckCheck className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400" />
                                </span>
                              ) : msg.status === 'delivered' ? (
                                <span title="Delivered">
                                  <CheckCheck className="w-3.5 h-3.5 text-slate-400 dark:text-slate-400" />
                                </span>
                              ) : (
                                <span title="Sent to Meta Cloud API">
                                  <Check className="w-3.5 h-3.5 text-slate-400 dark:text-slate-400" />
                                </span>
                              )}
                            </>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
                <div ref={messagesEndRef} />
              </div>

              {/* Smart Message Composer */}
              <div className="bg-white dark:bg-[#11192A] border-t border-[#E2EBF6] dark:border-slate-800/80 p-2.5 sm:p-3.5">
                {windowInfo?.expired && composerMode === 'whatsapp' && (
                  <div className="mb-2.5 px-3 py-2 bg-amber-50/90 dark:bg-amber-950/45 border border-amber-200/90 dark:border-amber-500/40 rounded-xl flex items-center justify-between gap-2.5 shadow-xs">
                    <p className="text-[11px] sm:text-xs text-amber-900 dark:text-amber-200">
                      Use an approved template for first outreach, or reply directly if the customer
                      already messaged you.
                    </p>
                    <button
                      type="button"
                      onClick={() => setShowTemplateModal(true)}
                      className="btn-4d-white px-2.5 py-1.5 text-xs font-semibold text-amber-900 dark:text-amber-300 rounded-xl whitespace-nowrap cursor-pointer shrink-0"
                    >
                      Templates
                    </button>
                  </div>
                )}

                <div className="flex items-center justify-between gap-2 mb-2 overflow-x-auto no-scrollbar">
                  <div className="segmented-3d-track flex items-center gap-1 p-1 rounded-xl shrink-0">
                    <button
                      type="button"
                      onClick={() => setComposerMode('whatsapp')}
                      className={`px-2.5 sm:px-3 py-1 text-xs font-medium rounded-lg cursor-pointer whitespace-nowrap ${
                        composerMode === 'whatsapp'
                          ? 'bg-emerald-600 text-white font-semibold shadow-xs'
                          : 'segmented-3d-tab'
                      }`}
                    >
                      WhatsApp
                    </button>
                    <button
                      type="button"
                      onClick={() => setComposerMode('internal_note')}
                      className={`px-2.5 sm:px-3 py-1 text-xs font-medium rounded-lg cursor-pointer whitespace-nowrap ${
                        composerMode === 'internal_note'
                          ? 'bg-[#FEFCE8] dark:bg-amber-950/80 text-amber-900 dark:text-amber-200 font-semibold border border-amber-200 dark:border-amber-500/40 shadow-[inset_0_1px_0_#fff,0_2px_0_#fde68a] dark:shadow-none'
                          : 'segmented-3d-tab'
                      }`}
                    >
                      Note
                    </button>
                  </div>

                  {composerMode === 'whatsapp' && (
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => setAttachmentModalType('document')}
                        className="btn-4d-icon p-2 text-indigo-600 dark:text-indigo-400 rounded-lg cursor-pointer"
                        title="Attach PDF Document (Upload or URL)"
                      >
                        <Paperclip className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setAttachmentModalType('image')}
                        className="btn-4d-icon p-2 text-emerald-600 dark:text-emerald-400 rounded-lg cursor-pointer"
                        title="Attach Image (Upload or URL)"
                      >
                        <ImageIcon className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setAttachmentModalType('video')}
                        className="btn-4d-icon p-2 text-rose-600 dark:text-rose-400 rounded-lg cursor-pointer"
                        title="Attach Video (MP4/3GP Upload or URL)"
                      >
                        <Video className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowTemplateModal(true)}
                        className="btn-4d-white inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-semibold text-amber-700 dark:text-amber-300 rounded-lg whitespace-nowrap cursor-pointer"
                        title="Send Approved Meta Template"
                      >
                        <LayoutTemplate className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                        <span className="hidden sm:inline">Templates</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleQuickAction('audio')}
                        className="btn-4d-icon p-2 text-teal-600 dark:text-teal-400 rounded-lg cursor-pointer"
                        title="Send Voice Note"
                      >
                        <Mic className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleQuickAction('interactive')}
                        className="btn-4d-icon p-2 text-sky-600 dark:text-sky-400 rounded-lg cursor-pointer"
                        title="Send Interactive Reply Buttons"
                      >
                        <ListTree className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}
                </div>

                <form
                  onSubmit={(e) => void handleSubmitMessage(e)}
                  className="flex items-end gap-2"
                >
                  <textarea
                    rows={1}
                    value={draftText}
                    onChange={(e) => setDraftText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        void sendCurrentDraft();
                      }
                    }}
                    placeholder={
                      composerMode === 'internal_note'
                        ? 'Write a private agent note... (Enter to post, Shift+Enter for newline)'
                        : 'Type a WhatsApp message... (Enter to send, Shift+Enter for newline)'
                    }
                    className={`flex-1 px-3.5 py-2.5 text-xs rounded-xl resize-none max-h-32 leading-relaxed ${
                      composerMode === 'internal_note'
                        ? 'bg-[#FEFCE8] dark:bg-amber-950/60 border border-amber-300 dark:border-amber-500/40 text-amber-950 dark:text-amber-100 placeholder:text-amber-700/60 dark:placeholder:text-amber-300/60 focus:outline-none'
                        : 'input-3d text-slate-900 dark:text-slate-100'
                    }`}
                  />
                  <button
                    type="submit"
                    disabled={!draftText.trim() || sending}
                    className={`inline-flex items-center gap-1.5 px-4 py-2.5 text-xs font-semibold rounded-xl whitespace-nowrap cursor-pointer disabled:opacity-40 ${
                      composerMode === 'internal_note'
                        ? 'btn-4d-amber'
                        : 'btn-4d-primary'
                    }`}
                  >
                    <Send className="w-3.5 h-3.5" />
                    {sending ? 'Sending...' : composerMode === 'internal_note' ? 'Add Note' : 'Send'}
                  </button>
                </form>
              </div>
            </>
          ) : (
            <div className="flex-1 flex items-center justify-center p-8 text-center">
              <div className="card-3d rounded-2xl p-8 max-w-sm space-y-3">
                <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">
                  Select a WhatsApp Conversation
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Pick a thread on the left or start a new WhatsApp chat with any phone number.
                </p>
                <button
                  type="button"
                  onClick={() => setShowNewChatModal(true)}
                  className="btn-4d-primary inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-xl cursor-pointer"
                >
                  <MessageSquarePlus className="w-3.5 h-3.5" />
                  New WhatsApp Chat
                </button>
              </div>
            </div>
          )}
        </section>

        {/* Desktop Right-Edge Auto-Hide Trigger Strip (when CRM Inspector is unpinned) */}
        {!crmPinned && (
          <div
            onMouseEnter={handleCrmEnter}
            onClick={handleCrmEnter}
            title="Hover or click to reveal Contact CRM"
            className={`hidden lg:flex lg:absolute top-0 right-0 bottom-0 w-7 z-20 items-center justify-end cursor-pointer transition-opacity duration-200 ${
              isCrmFloatingVisible ? 'opacity-0 pointer-events-none' : 'opacity-100'
            }`}
          >
            <div className="btn-4d-white flex flex-col items-center justify-center gap-1 py-3 px-1 rounded-l-xl border-r-0 text-slate-500 dark:text-slate-300 shadow-md">
              <ChevronLeft className="w-3.5 h-3.5" />
              <span className="text-[9px] font-bold tracking-wider uppercase [writing-mode:vertical-rl] rotate-180">
                CRM
              </span>
            </div>
          </div>
        )}

        {/* RIGHT PANE: Customer CRM Inspector (Auto-hide by default on desktop; pinnable) */}
        <aside
          onMouseEnter={handleCrmEnter}
          onMouseLeave={handleCrmLeave}
          onFocusCapture={() => setCrmFocused(true)}
          onBlurCapture={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
              setCrmFocused(false);
            }
          }}
          className={`${
            mobilePane === 'info' ? 'block' : 'hidden lg:block'
          } ${
            crmPinned
              ? 'flex-1 lg:flex-none lg:col-span-3 lg:static lg:translate-x-0 lg:opacity-100'
              : `flex-1 lg:flex-none lg:w-[320px] lg:max-w-[85vw] lg:absolute lg:top-0 lg:right-0 lg:bottom-0 lg:z-30 lg:shadow-[-14px_0_36px_-10px_rgba(2,6,23,0.45)] dark:lg:shadow-[-18px_0_44px_-8px_rgba(0,0,0,0.85)] ${
                  isCrmFloatingVisible
                    ? 'lg:translate-x-0 lg:opacity-100 lg:pointer-events-auto'
                    : 'lg:translate-x-full lg:opacity-0 lg:pointer-events-none'
                }`
          } lg:border-l border-[#E2EBF6] dark:border-slate-800/80 bg-white dark:bg-[#0E1626] overflow-y-auto p-4 space-y-5 transition-all duration-200 ease-out`}
        >
          <div className="lg:hidden flex items-center justify-between pb-3 border-b border-[#E2EBF6] dark:border-slate-800/80">
            <button
              type="button"
              onClick={() => setMobilePane('chat')}
              className="btn-4d-white inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[38px] text-xs font-semibold text-slate-700 dark:text-slate-200 rounded-xl cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Back to Chat
            </button>
            <span className="text-xs font-bold text-slate-800 dark:text-slate-100">Contact CRM</span>
          </div>

          {/* Desktop Pin / Auto-Hide Header Bar */}
          <div className="hidden lg:flex items-center justify-between pb-2.5 border-b border-[#E6EDF6] dark:border-slate-800/80">
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="text-xs font-bold text-slate-800 dark:text-slate-100 truncate">
                Contact CRM
              </span>
              <span className="text-[10px] font-medium text-slate-400 dark:text-slate-500">
                {crmPinned ? '· Pinned' : '· Auto-hide'}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setCrmPinned((prev) => !prev)}
              aria-pressed={crmPinned}
              title={crmPinned ? 'Unpin panel (Auto-hide)' : 'Pin panel open'}
              className={`p-1.5 rounded-lg cursor-pointer transition-all ${
                crmPinned
                  ? 'btn-4d-primary text-white'
                  : 'btn-4d-icon text-slate-500 dark:text-slate-400 hover:text-sky-600 dark:hover:text-sky-400'
              }`}
            >
              {crmPinned ? <PinOff className="w-3.5 h-3.5" /> : <Pin className="w-3.5 h-3.5" />}
            </button>
          </div>

          {activeConversation && activeContact ? (
            <>
              <div className="flex items-start gap-3 pb-4 border-b border-[#E6EDF6] dark:border-slate-800/80">
                {activeContact.avatarUrl ? (
                  <img
                    src={activeContact.avatarUrl}
                    alt={activeContact.name}
                    referrerPolicy="no-referrer"
                    className="w-11 h-11 rounded-full object-cover border border-[#E2EBF5] dark:border-slate-700 shadow-xs shrink-0"
                  />
                ) : (
                  <div
                    className={`w-11 h-11 rounded-full font-bold text-sm flex items-center justify-center shrink-0 shadow-xs ${getAvatarTone(
                      activeContact.phone || activeContact.name
                    )}`}
                  >
                    {activeContact.name.slice(0, 2).toUpperCase()}
                  </div>
                )}
                <div className="min-w-0 flex-1">
                  {editingName ? (
                    <div className="flex items-center gap-1">
                      <input
                        type="text"
                        value={nameDraft}
                        onChange={(e) => setNameDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            void handleSaveContactName();
                          } else if (e.key === 'Escape') {
                            setNameDraft(activeContact.name);
                            setEditingName(false);
                          }
                        }}
                        autoFocus
                        className="input-3d w-full px-2 py-1 text-xs font-semibold rounded-lg"
                      />
                      <button
                        type="button"
                        onClick={() => void handleSaveContactName()}
                        className="btn-4d-icon p-1 text-emerald-700 dark:text-emerald-400 rounded-lg cursor-pointer"
                        title="Save Name"
                      >
                        <Check className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setNameDraft(activeContact.name);
                          setEditingName(false);
                        }}
                        className="btn-4d-icon p-1 text-slate-500 dark:text-slate-400 rounded-lg cursor-pointer"
                        title="Cancel"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ) : (
                    <div className="flex items-center gap-1.5">
                      <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 truncate">
                        {activeContact.name}
                      </h3>
                      <button
                        type="button"
                        onClick={() => {
                          setNameDraft(activeContact.name);
                          setEditingName(true);
                        }}
                        className="btn-4d-icon p-1 text-slate-400 rounded-lg cursor-pointer shrink-0"
                        title="Edit Contact Name"
                      >
                        <Pencil className="w-3 h-3" />
                      </button>
                    </div>
                  )}

                  <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                    {activeContact.company || 'WhatsApp Contact'}
                  </p>

                  <div className="flex items-center gap-1.5 mt-1">
                    <p className="text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-300 truncate">
                      {activeContact.phone}
                    </p>
                    <button
                      type="button"
                      onClick={() => void handleCopyPhone(activeContact.phone)}
                      className="btn-4d-icon p-1 text-slate-400 rounded-lg cursor-pointer shrink-0"
                      title="Copy Phone Number"
                    >
                      <Copy className="w-3 h-3" />
                    </button>
                  </div>
                </div>
              </div>

              {/* Conversation Status Action */}
              <div>
                <button
                  type="button"
                  onClick={() => void onToggleResolve(activeConversation)}
                  className={`w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-xl cursor-pointer ${
                    activeConversation.status === 'resolved'
                      ? 'btn-4d-white text-slate-700 dark:text-slate-200'
                      : 'btn-4d-white text-emerald-700 dark:text-emerald-300'
                  }`}
                >
                  {activeConversation.status === 'resolved' ? (
                    <>
                      <RotateCcw className="w-3.5 h-3.5" />
                      Reopen Conversation
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      Mark Conversation Resolved
                    </>
                  )}
                </button>
              </div>

              {/* Agent Assignment / Chat Transfer */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                    <UserCheck className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400" />
                    Assigned Employee
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      const otherAgent = agents.find(
                        (a) => a.uid !== activeConversation.assignedAgentId
                      );
                      setTransferTargetUid(otherAgent?.uid || '');
                      setTransferNote('');
                      setShowTransferModal(true);
                    }}
                    className="text-[11px] font-semibold text-indigo-700 dark:text-indigo-400 hover:underline inline-flex items-center gap-1 cursor-pointer"
                  >
                    <ArrowRightLeft className="w-3 h-3" />
                    Transfer
                  </button>
                </div>
                {isAdmin ? (
                  <select
                    value={activeConversation.assignedAgentId || ''}
                    onChange={(e) => void onAssignAgent(activeConversation.id, e.target.value)}
                    className="input-3d w-full px-3 py-2 text-xs rounded-xl"
                  >
                    <option value="">Unassigned (Admin Queue)</option>
                    {agents.map((ag) => (
                      <option key={ag.uid} value={ag.uid}>
                        {ag.displayName} ({ag.team} · {ag.status})
                      </option>
                    ))}
                  </select>
                ) : (
                  <div className="well-3d px-3 py-2 rounded-xl text-xs text-slate-700 dark:text-slate-200 flex items-center justify-between gap-2">
                    <span className="font-semibold truncate">
                      {activeConversation.assignedAgentName || 'Assigned to You'}
                    </span>
                    <span className="text-[10px] text-slate-400 shrink-0">
                      {activeConversation.assignedTeam}
                    </span>
                  </div>
                )}
              </div>

              {/* Lead Stage */}
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">Lead Pipeline Stage</label>
                <select
                  value={activeContact.leadStage}
                  onChange={(e) =>
                    void onUpdateContact(activeContact.id, {
                      leadStage: e.target.value as LeadStage,
                    })
                  }
                  className="input-3d w-full px-3 py-2 text-xs rounded-xl"
                >
                  {(['New', 'Qualified', 'Proposal', 'Won', 'Lost'] as LeadStage[]).map((stage) => (
                    <option key={stage} value={stage}>
                      {stage}
                    </option>
                  ))}
                </select>
              </div>

              {/* Contact Tags */}
              <div className="space-y-2 pt-3 border-t border-[#E6EDF6] dark:border-slate-800/80">
                <p className="text-xs font-semibold text-slate-700 dark:text-slate-300">CRM Tags</p>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-700 dark:text-slate-300">
                  {activeContact.tags.length === 0 ? (
                    <span className="text-slate-400 dark:text-slate-500">No tags yet</span>
                  ) : (
                    activeContact.tags.map((tag, idx) => (
                      <span key={tag} className="inline-flex items-center gap-1">
                        {idx > 0 && <span className="text-slate-300 dark:text-slate-600">·</span>}
                        <span>{tag}</span>
                        <button
                          type="button"
                          onClick={() => void handleRemoveTag(tag)}
                          className="text-slate-400 hover:text-red-600 dark:hover:text-rose-400 cursor-pointer"
                          title={`Remove ${tag}`}
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </span>
                    ))
                  )}
                </div>
                <div className="flex gap-1.5">
                  <input
                    type="text"
                    value={newTagInput}
                    onChange={(e) => setNewTagInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void handleAddTag();
                      }
                    }}
                    placeholder="Add tag..."
                    className="input-3d flex-1 px-2.5 py-1.5 text-xs rounded-xl"
                  />
                  <button
                    type="button"
                    onClick={() => void handleAddTag()}
                    className="btn-4d-white px-2.5 py-1.5 text-xs font-semibold text-sky-700 dark:text-sky-300 rounded-xl cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {/* Custom CRM Fields */}
              <div className="space-y-2 pt-3 border-t border-[#E6EDF6] dark:border-slate-800/80">
                <p className="text-xs font-semibold text-slate-700 dark:text-slate-300">Custom Attributes</p>
                <dl className="space-y-1.5 text-xs">
                  {Object.entries(activeContact.customFields || {}).map(([k, v]) => (
                    <div key={k} className="flex items-center justify-between gap-2">
                      <dt className="text-slate-500 dark:text-slate-400">{k}</dt>
                      <dd className="font-medium text-slate-900 dark:text-slate-100 text-right">{v}</dd>
                    </div>
                  ))}
                </dl>
                <div className="grid grid-cols-5 gap-1.5 pt-1">
                  <input
                    type="text"
                    value={newFieldKey}
                    onChange={(e) => setNewFieldKey(e.target.value)}
                    placeholder="Field"
                    className="input-3d col-span-2 px-2 py-1.5 text-[11px] rounded-lg"
                  />
                  <input
                    type="text"
                    value={newFieldVal}
                    onChange={(e) => setNewFieldVal(e.target.value)}
                    placeholder="Value"
                    className="input-3d col-span-2 px-2 py-1.5 text-[11px] rounded-lg"
                  />
                  <button
                    type="button"
                    onClick={() => void handleAddCustomField()}
                    className="btn-4d-white col-span-1 text-[11px] font-semibold text-sky-700 dark:text-sky-300 rounded-lg cursor-pointer"
                  >
                    Add
                  </button>
                </div>
              </div>

              {/* Order / Inquiry History */}
              <div className="space-y-2 pt-3 border-t border-[#E6EDF6] dark:border-slate-800/80">
                <div className="flex items-center justify-between">
                  <p className="text-xs font-semibold text-slate-700 dark:text-slate-300">Order &amp; Inquiry History</p>
                  <button
                    type="button"
                    onClick={() => setShowAddOrder((prev) => !prev)}
                    className="btn-4d-white inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold text-sky-700 dark:text-sky-300 rounded-lg cursor-pointer"
                  >
                    <Plus className="w-3 h-3" />
                    {showAddOrder ? 'Cancel' : 'Log Item'}
                  </button>
                </div>

                {showAddOrder && (
                  <div className="well-3d p-3 rounded-xl space-y-2">
                    <input
                      type="text"
                      value={orderTitle}
                      onChange={(e) => setOrderTitle(e.target.value)}
                      placeholder="Order or inquiry title..."
                      className="input-3d w-full px-2.5 py-1.5 text-xs rounded-lg"
                    />
                    <div className="grid grid-cols-2 gap-1.5">
                      <input
                        type="text"
                        value={orderAmount}
                        onChange={(e) => setOrderAmount(e.target.value)}
                        placeholder="Amount (e.g., $499)"
                        className="input-3d px-2 py-1.5 text-[11px] font-mono rounded-lg"
                      />
                      <select
                        value={orderStatus}
                        onChange={(e) => setOrderStatus(e.target.value)}
                        className="input-3d px-2 py-1.5 text-[11px] rounded-lg"
                      >
                        <option value="Open Inquiry">Open Inquiry</option>
                        <option value="Quoted">Quoted</option>
                        <option value="Paid">Paid</option>
                        <option value="Fulfilled">Fulfilled</option>
                        <option value="Cancelled">Cancelled</option>
                      </select>
                    </div>
                    <button
                      type="button"
                      disabled={!orderTitle.trim()}
                      onClick={() => void handleAddOrderRecord()}
                      className="btn-4d-primary w-full py-1.5 text-xs font-semibold disabled:opacity-40 rounded-xl cursor-pointer"
                    >
                      Save to History
                    </button>
                  </div>
                )}

                <div className="divide-y divide-[#E6EDF6] dark:divide-slate-800/80">
                  {(activeContact.orderHistory || []).length === 0 ? (
                    <p className="text-xs text-slate-400 dark:text-slate-500">No inquiries logged yet.</p>
                  ) : (
                    (activeContact.orderHistory || []).map((ord) => (
                      <div key={ord.id} className="py-2 group">
                        <div className="flex items-center justify-between text-xs gap-2">
                          <span className="font-mono font-medium text-slate-800 dark:text-slate-200">{ord.id}</span>
                          <div className="flex items-center gap-1.5">
                            <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                              {ord.amount}
                            </span>
                            <button
                              type="button"
                              onClick={() => void handleRemoveOrderRecord(ord.id)}
                              className="opacity-0 group-hover:opacity-100 text-slate-400 hover:text-red-600 dark:hover:text-rose-400 cursor-pointer"
                              title="Remove entry"
                            >
                              <X className="w-3 h-3" />
                            </button>
                          </div>
                        </div>
                        <p className="text-[11px] text-slate-600 dark:text-slate-300 mt-0.5">{ord.title}</p>
                        <p className="text-[11px] text-slate-400 dark:text-slate-500 mt-0.5">
                          {ord.status} · {ord.date}
                        </p>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </>
          ) : (
            <p className="text-xs text-slate-400 dark:text-slate-500">No contact selected.</p>
          )}
        </aside>
      </div>

      {/* Modals */}
      <NewChatModal
        open={showNewChatModal}
        templates={templates}
        onClose={() => setShowNewChatModal(false)}
        onSyncTemplates={onSyncTemplates}
        onSubmit={onStartNewChat}
      />

      {activeConversation && (
        <TemplatePickerModal
          open={showTemplateModal}
          contactName={activeConversation.contactName}
          templates={templates}
          onClose={() => setShowTemplateModal(false)}
          onSyncTemplates={onSyncTemplates}
          onSendTemplate={async ({
            template,
            variables,
            templateHeaderMediaUrl,
            renderedBody,
          }) => {
            await onSendMessage({
              conversation: activeConversation,
              mode: 'whatsapp',
              type: 'template',
              templateName: template.name,
              templateLanguage: template.language,
              templateVariables: variables,
              templateHeaderMediaUrl,
              body: renderedBody,
              throwOnError: true,
            });
          }}
        />
      )}

      {activeConversation && attachmentModalType && (
        <AttachmentModal
          open={Boolean(attachmentModalType)}
          initialType={attachmentModalType}
          onClose={() => setAttachmentModalType(null)}
          onSendAttachment={async ({ type, caption, mediaName, mediaUrl, mediaId }) => {
            await onSendMessage({
              conversation: activeConversation,
              mode: 'whatsapp',
              type,
              body: caption,
              mediaName,
              mediaUrl,
              mediaId,
              throwOnError: true,
            });
          }}
        />
      )}

      {/* Chat Transfer Modal (Available to both Admin and Employees) */}
      {activeConversation && showTransferModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 dark:bg-black/70 backdrop-blur-[3px] p-4">
          <div className="w-full max-w-md modal-3d rounded-2xl overflow-hidden animate-modal-pop">
            <div className="px-5 py-4 border-b border-[#E6EDF6] dark:border-slate-800/80 flex items-center justify-between bg-gradient-to-b from-white to-[#FAFBFD] dark:from-[#162036] dark:to-[#11192A]">
              <div className="flex items-center gap-2">
                <ArrowRightLeft className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">Transfer Chat to Employee</h3>
              </div>
              <button
                type="button"
                onClick={() => setShowTransferModal(false)}
                className="btn-4d-icon p-1.5 text-slate-500 dark:text-slate-400 rounded-lg cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 bg-white dark:bg-[#11192A]">
              <div className="well-3d p-3 rounded-xl text-xs">
                <p className="font-semibold text-slate-900 dark:text-slate-100">{activeConversation.contactName}</p>
                <p className="font-mono text-slate-500 dark:text-slate-400">{activeConversation.contactPhone}</p>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                  Select Target Employee
                </label>
                <select
                  value={transferTargetUid}
                  onChange={(e) => setTransferTargetUid(e.target.value)}
                  className="input-3d w-full px-3 py-2 text-xs rounded-xl"
                >
                  {isAdmin && <option value="">Unassign (Move to Admin Queue)</option>}
                  {!isAdmin && <option value="">Choose a teammate...</option>}
                  {agents
                    .filter((ag) => ag.uid !== activeConversation.assignedAgentId)
                    .map((ag) => (
                      <option key={ag.uid} value={ag.uid}>
                        {ag.displayName} ({ag.team} · {ag.status})
                      </option>
                    ))}
                </select>
                {!isAdmin && (
                  <p className="text-[11px] text-amber-700 dark:text-amber-400 mt-1.5">
                    Once transferred, this chat moves immediately to the selected employee&apos;s
                    private inbox and disappears from yours.
                  </p>
                )}
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                  Internal Handoff Note (Optional)
                </label>
                <textarea
                  rows={2}
                  value={transferNote}
                  onChange={(e) => setTransferNote(e.target.value)}
                  placeholder="Add context for the receiving teammate (not visible to customer)..."
                  className="input-3d w-full px-3 py-2 text-xs rounded-xl resize-none"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowTransferModal(false)}
                  className="btn-4d-white px-4 py-2 text-xs font-semibold text-slate-600 dark:text-slate-300 rounded-xl cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={transferring || (!isAdmin && !transferTargetUid)}
                  onClick={async () => {
                    setTransferring(true);
                    try {
                      await onAssignAgent(
                        activeConversation.id,
                        transferTargetUid,
                        transferNote.trim() || undefined
                      );
                      setShowTransferModal(false);
                    } finally {
                      setTransferring(false);
                    }
                  }}
                  className="btn-4d-primary inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-xl cursor-pointer disabled:opacity-50"
                >
                  <ArrowRightLeft className="w-3.5 h-3.5" />
                  {transferring ? 'Transferring...' : 'Confirm Transfer'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      <MediaPreviewModal
        preview={mediaPreview}
        onClose={() => setMediaPreview(null)}
      />
    </>
  );
};
