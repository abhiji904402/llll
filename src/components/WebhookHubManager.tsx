import React, { useCallback, useEffect, useState } from 'react';
import {
  Webhook,
  Plus,
  Trash2,
  Play,
  CheckCircle2,
  XCircle,
  RefreshCw,
  Copy,
  Check,
  Settings2,
  Activity,
  Layers,
  ArrowRightLeft,
  MessageSquare,
  Send,
  CornerDownRight,
  CheckCheck,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { subscribeRtdbWebhookHubPulse, subscribeRtdbWorkspacePulse } from '../lib/realtimeDb';
import { WebhookAppWhatsAppView } from './WebhookAppWhatsAppView';
import type { Contact, Conversation, Message, MessageTemplate } from '../types';

type HubEventFilter = 'all' | 'messages' | 'statuses' | 'media' | 'calls';
type LiveFeedTab = 'all' | 'responses' | 'outbound' | 'statuses';
type HubViewMode = 'chats' | 'manage';

interface ConnectedApp {
  id: string;
  name: string;
  webhookUrl: string;
  secretToken?: string;
  active: boolean;
  eventFilter: HubEventFilter;
  createdAt: number;
  lastDispatchedAt?: number;
  lastStatus?: 'success' | 'failed';
  lastStatusCode?: number;
  lastError?: string;
  totalDispatched?: number;
  totalFailed?: number;
}

interface WebhookDispatchLog {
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

interface WebhookLiveEvent {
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
  buttonTitle?: string;
  buttonPayload?: string;
  templateName?: string;
  phoneNumberId?: string;
  timestamp: number;
}

interface WebhookHubManagerProps {
  showToast: (msg: string, tone?: 'info' | 'success' | 'error') => void;
  conversations?: Conversation[];
  messages?: Message[];
  contacts?: Contact[];
  templates?: MessageTemplate[];
  onSendMessage?: (params: {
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
}

export function WebhookHubManager({
  showToast,
  conversations = [],
  messages = [],
  contacts = [],
  templates = [],
  onSendMessage,
  onOpenInInbox,
}: WebhookHubManagerProps) {
  const [apps, setApps] = useState<ConnectedApp[]>([]);
  const [logs, setLogs] = useState<WebhookDispatchLog[]>([]);
  const [liveEvents, setLiveEvents] = useState<WebhookLiveEvent[]>([]);
  const [hubViewMode, setHubViewMode] = useState<HubViewMode>('chats');
  const [selectedAppChatTab, setSelectedAppChatTab] = useState<string>('all');
  const [liveFeedTab, setLiveFeedTab] = useState<LiveFeedTab>('all');
  const [loading, setLoading] = useState(true);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [editingApp, setEditingApp] = useState<ConnectedApp | null>(null);
  const [appName, setAppName] = useState('');
  const [webhookUrl, setWebhookUrl] = useState('');
  const [secretToken, setSecretToken] = useState('');
  const [eventFilter, setEventFilter] = useState<HubEventFilter>('all');
  const [copiedUrl, setCopiedUrl] = useState(false);

  const webhookEndpointUrl = `${window.location.origin}/webhook`;

  const loadHubData = useCallback(async (fresh = false) => {
    try {
      const suffix = fresh ? '?fresh=1' : '';
      const [appsRes, logsRes, eventsRes] = await Promise.all([
        apiFetch<{ ok: boolean; apps: ConnectedApp[] }>(`/api/hub/apps${suffix}`),
        apiFetch<{ ok: boolean; logs: WebhookDispatchLog[] }>(`/api/hub/logs${suffix}`),
        apiFetch<{ ok: boolean; events: WebhookLiveEvent[] }>(`/api/hub/events${suffix}`),
      ]);
      if (appsRes.ok) setApps(appsRes.apps || []);
      if (logsRes.ok) setLogs(logsRes.logs || []);
      if (eventsRes.ok) setLiveEvents(eventsRes.events || []);
    } catch (err) {
      console.error('Failed to load webhook hub data:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadHubData(true);
    let pulseDebounce: number | null = null;
    const scheduleRefresh = () => {
      if (pulseDebounce !== null) window.clearTimeout(pulseDebounce);
      pulseDebounce = window.setTimeout(() => {
        void loadHubData(true);
      }, 100);
    };
    const unsubHubPulse = subscribeRtdbWebhookHubPulse(scheduleRefresh);
    const unsubWorkspacePulse = subscribeRtdbWorkspacePulse(scheduleRefresh);
    const interval = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void loadHubData(true);
      }
    }, 5000);
    return () => {
      unsubHubPulse();
      unsubWorkspacePulse();
      if (pulseDebounce !== null) window.clearTimeout(pulseDebounce);
      window.clearInterval(interval);
    };
  }, [loadHubData]);

  const handleOpenAddModal = () => {
    setEditingApp(null);
    setAppName('');
    setWebhookUrl('');
    setSecretToken('');
    setEventFilter('all');
    setModalOpen(true);
  };

  const handleOpenEditModal = (app: ConnectedApp) => {
    setEditingApp(app);
    setAppName(app.name);
    setWebhookUrl(app.webhookUrl);
    setSecretToken(app.secretToken || '');
    setEventFilter(app.eventFilter || 'all');
    setModalOpen(true);
  };

  const handleSaveApp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!appName.trim() || !webhookUrl.trim()) {
      showToast('App Name and Webhook URL are required.', 'error');
      return;
    }

    try {
      if (editingApp) {
        const res = await apiFetch<{ ok: boolean; app: ConnectedApp; persistedToRtdb?: boolean }>(
          `/api/hub/apps/${editingApp.id}`,
          {
            method: 'PUT',
            body: JSON.stringify({
              name: appName.trim(),
              webhookUrl: webhookUrl.trim(),
              secretToken: secretToken.trim(),
              eventFilter,
            }),
          }
        );
        if (res.ok) {
          if (res.persistedToRtdb === false) {
            showToast(
              `Updated "${res.app.name}" locally, but Realtime Database sync failed. Check RTDB rules.`,
              'error'
            );
          } else {
            showToast(`Updated connected app "${res.app.name}" and synced to Realtime Database.`, 'success');
          }
        }
      } else {
        const res = await apiFetch<{ ok: boolean; app: ConnectedApp; persistedToRtdb?: boolean }>('/api/hub/apps', {
          method: 'POST',
          body: JSON.stringify({
            name: appName.trim(),
            webhookUrl: webhookUrl.trim(),
            secretToken: secretToken.trim(),
            eventFilter,
            active: true,
          }),
        });
        if (res.ok) {
          if (res.persistedToRtdb === false) {
            showToast(
              `Connected "${res.app.name}" locally, but Realtime Database sync failed. Check RTDB rules.`,
              'error'
            );
          } else {
            showToast(`Connected app "${res.app.name}" saved to Realtime Database.`, 'success');
          }
        }
      }
      setModalOpen(false);
      void loadHubData(true);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to save connected app', 'error');
    }
  };

  const handleConfirmDeleteApp = async (id: string) => {
    try {
      await apiFetch(`/api/hub/apps/${id}`, { method: 'DELETE' });
      setConfirmDeleteId(null);
      showToast('Connected app removed.', 'success');
      void loadHubData(true);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to remove app', 'error');
    }
  };

  const handleToggleActive = async (app: ConnectedApp) => {
    try {
      await apiFetch(`/api/hub/apps/${app.id}`, {
        method: 'PUT',
        body: JSON.stringify({ active: !app.active }),
      });
      void loadHubData(true);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to toggle app status', 'error');
    }
  };

  const handleTestApp = async (id: string) => {
    setTestingId(id);
    try {
      const res = await apiFetch<{ ok: boolean; log: WebhookDispatchLog }>(
        `/api/hub/apps/${id}/test`,
        { method: 'POST' }
      );
      if (res.ok && res.log?.ok) {
        showToast(
          `Test dispatch successful! (HTTP ${res.log.statusCode} in ${res.log.durationMs}ms)`,
          'success'
        );
      } else {
        const detail = res.log?.error || (res.log?.statusCode ? `HTTP ${res.log.statusCode}` : 'Network error');
        showToast(`Test dispatch failed (${detail})`, 'error');
      }
      void loadHubData(true);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Test dispatch failed', 'error');
    } finally {
      setTestingId(null);
    }
  };

  const handleCopyEndpoint = () => {
    void navigator.clipboard.writeText(webhookEndpointUrl);
    setCopiedUrl(true);
    showToast('Copied WhatsApp webhook URL to clipboard.', 'success');
    window.setTimeout(() => setCopiedUrl(false), 2000);
  };

  return (
    <div className="p-4 sm:p-6 max-w-[1440px] mx-auto space-y-6 animate-fadeIn">
      {/* Top Bar: Hub Title + Mode Tabs (App Live Chats WhatsApp Web vs Manage Apps & Logs) */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-4 border-b border-slate-200 dark:border-slate-800">
        <div className="min-w-0">
          <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-white">
            WhatsApp Webhook Hub
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            {apps.length} connected app{apps.length === 1 ? '' : 's'} · Watch every app&apos;s WhatsApp chats live and reply anytime
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 shrink-0">
          <div className="segmented-3d-track flex items-center gap-1 p-1 rounded-xl">
            <button
              type="button"
              onClick={() => setHubViewMode('chats')}
              className={`px-3.5 py-2 rounded-lg text-xs font-semibold transition-all whitespace-nowrap shrink-0 cursor-pointer flex items-center gap-2 ${
                hubViewMode === 'chats'
                  ? 'segmented-3d-tab-active text-emerald-700 dark:text-emerald-300'
                  : 'segmented-3d-tab'
              }`}
            >
              <MessageSquare className="w-3.5 h-3.5" />
              App Live Chats ({apps.length})
            </button>
            <button
              type="button"
              onClick={() => setHubViewMode('manage')}
              className={`px-3.5 py-2 rounded-lg text-xs font-semibold transition-all whitespace-nowrap shrink-0 cursor-pointer flex items-center gap-2 ${
                hubViewMode === 'manage'
                  ? 'segmented-3d-tab-active text-emerald-700 dark:text-emerald-300'
                  : 'segmented-3d-tab'
              }`}
            >
              <Webhook className="w-3.5 h-3.5" />
              Connected Apps &amp; Logs
            </button>
          </div>

          <button
            type="button"
            onClick={handleOpenAddModal}
            className="btn-4d-emerald flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-xl whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            Connect New App
          </button>
        </div>
      </div>

      {hubViewMode === 'chats' && onSendMessage ? (
        <WebhookAppWhatsAppView
          apps={apps}
          logs={logs}
          liveEvents={liveEvents}
          conversations={conversations}
          messages={messages}
          contacts={contacts}
          templates={templates}
          selectedAppTab={selectedAppChatTab}
          onSelectAppTab={setSelectedAppChatTab}
          onConnectNewApp={handleOpenAddModal}
          onSendMessage={onSendMessage}
          onOpenInInbox={onOpenInInbox}
          showToast={showToast}
        />
      ) : (
        <div className="space-y-8">
      {/* Meta Webhook Setup Box */}
      <div className="card-3d rounded-2xl p-6 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-emerald-100 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-400 rounded-lg border border-emerald-200/80 dark:border-emerald-700/50">
              <ArrowRightLeft className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-lg font-semibold text-slate-900 dark:text-white">Your Single WhatsApp Webhook URL</h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Paste your public URL + <span className="font-mono">/webhook</span> into Meta Developer Portal → WhatsApp → Configuration → Callback URL
              </p>
            </div>
          </div>
          <button
            onClick={handleCopyEndpoint}
            className="btn-4d-white flex items-center gap-2 px-3.5 py-2 font-semibold text-xs rounded-xl cursor-pointer"
          >
            {copiedUrl ? <Check className="w-4 h-4 text-emerald-500" /> : <Copy className="w-4 h-4" />}
            {copiedUrl ? 'Copied URL' : 'Copy Webhook URL'}
          </button>
        </div>
        <div className="well-3d flex items-center gap-3 p-3 rounded-xl font-mono text-sm text-slate-800 dark:text-slate-200 overflow-x-auto">
          <span className="text-emerald-600 dark:text-emerald-400 font-bold shrink-0">GET / POST</span>
          <span className="select-all flex-1">{webhookEndpointUrl}</span>
        </div>
        <p className="text-xs text-slate-500 dark:text-slate-400">
          Set your Verify Token and Phone Number ID in <strong>Meta API Settings</strong>. All incoming WhatsApp events sync in real time across every connected app and published instance.
        </p>
      </div>

      {/* Connected Apps Grid */}
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <Layers className="w-5 h-5 text-emerald-500" />
            Connected Apps & Destinations ({apps.length})
          </h2>
          <span className="text-xs text-slate-500 dark:text-slate-400">
            {apps.filter((a) => a.active).length} Active Dispatch Targets
          </span>
        </div>

        {loading ? (
          <div className="text-center py-12 text-slate-400">Loading connected apps...</div>
        ) : apps.length === 0 ? (
          <div className="card-3d rounded-2xl p-12 text-center">
            <Webhook className="w-12 h-12 text-slate-300 dark:text-slate-600 mx-auto mb-3" />
            <h3 className="text-base font-medium text-slate-700 dark:text-slate-200">No connected apps yet</h3>
            <p className="text-sm text-slate-500 dark:text-slate-400 mb-4">
              Connect an external public HTTPS endpoint to forward WhatsApp webhooks automatically.
            </p>
            <button
              onClick={handleOpenAddModal}
              className="btn-4d-emerald px-4 py-2 text-sm font-semibold rounded-xl cursor-pointer"
            >
              Add Connected App
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {apps.map((app) => (
              <div
                key={app.id}
                className={`card-3d-lift rounded-2xl p-6 flex flex-col justify-between ${
                  app.active
                    ? 'ring-1 ring-emerald-500/25'
                    : 'opacity-75'
                }`}
              >
                <div>
                  <div className="flex items-start justify-between gap-3 mb-3">
                    <div className="min-w-0">
                      <h3 className="font-semibold text-slate-900 dark:text-white text-base truncate">{app.name}</h3>
                      <span className="inline-block mt-1 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                        Filter: {app.eventFilter}
                      </span>
                    </div>
                    <label className="relative inline-flex items-center cursor-pointer shrink-0">
                      <input
                        type="checkbox"
                        checked={app.active}
                        onChange={() => void handleToggleActive(app)}
                        className="sr-only peer"
                      />
                      <div className="w-9 h-5 bg-slate-200 peer-focus:outline-none rounded-full peer dark:bg-slate-700 peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-emerald-600"></div>
                    </label>
                  </div>

                  <div className="well-3d mb-3 p-2.5 rounded-xl">
                    <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500 mb-0.5">
                      Inbound Forward Target
                    </p>
                    <p className="text-xs text-slate-600 dark:text-slate-300 font-mono break-all line-clamp-2">
                      {app.webhookUrl}
                    </p>
                  </div>

                  {(() => {
                    const appSlug = app.name
                      .trim()
                      .toLowerCase()
                      .replace(/[^a-z0-9_-]+/g, '-');
                    const proxyBase = `${window.location.origin}/api/hub/proxy/${appSlug}`;
                    return (
                      <div className="well-3d mb-4 p-2.5 rounded-xl space-y-1.5 border border-emerald-500/20">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[10px] font-semibold uppercase tracking-wider text-emerald-600 dark:text-emerald-400">
                            Full Template Capture Proxy
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              void navigator.clipboard
                                .writeText(proxyBase)
                                .then(() =>
                                  showToast(`Copied ${app.name} Proxy Base URL to clipboard.`, 'success')
                                )
                                .catch(() => showToast('Unable to copy URL', 'error'));
                            }}
                            className="btn-4d-white inline-flex items-center gap-1 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300 rounded-md cursor-pointer"
                            title="Copy drop-in Meta Graph API proxy base URL"
                          >
                            <Copy className="w-2.5 h-2.5" />
                            Copy
                          </button>
                        </div>
                        <p className="text-[11px] text-slate-700 dark:text-slate-200 font-mono break-all">
                          {proxyBase}
                        </p>
                        <p className="text-[10px] text-slate-500 dark:text-slate-400 leading-snug">
                          Replace <span className="font-mono">https://graph.facebook.com</span> with this base URL in {app.name} to capture full template text &amp; variables in Inbox.
                        </p>
                      </div>
                    );
                  })()}

                  <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 mb-2">
                    <span>Last Status:</span>
                    <span
                      className={`font-semibold px-2 py-0.5 rounded ${
                        !app.lastStatus
                          ? 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                          : app.lastStatus === 'success'
                          ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-400'
                          : 'bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-400'
                      }`}
                    >
                      {!app.lastStatus
                        ? 'No dispatches yet'
                        : app.lastStatusCode
                        ? `HTTP ${app.lastStatusCode}`
                        : app.lastStatus === 'success'
                        ? 'Delivered'
                        : 'Failed'}
                    </span>
                  </div>
                  {(app.totalDispatched || 0) > 0 && (
                    <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-400 mb-3">
                      <span>Sent: {app.totalDispatched}</span>
                      <span>Failed: {app.totalFailed || 0}</span>
                    </div>
                  )}
                  {app.lastError && app.lastStatus === 'failed' && (
                    <p className="text-[11px] text-rose-500 dark:text-rose-400 break-words leading-snug mb-3" title={app.lastError}>
                      {app.lastError}
                    </p>
                  )}
                </div>

                <div className="flex items-center justify-between pt-4 border-t border-slate-100 dark:border-slate-800">
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedAppChatTab(app.id);
                        setHubViewMode('chats');
                      }}
                      className="btn-4d-emerald flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg cursor-pointer whitespace-nowrap"
                    >
                      <MessageSquare className="w-3.5 h-3.5" />
                      Live Chats
                    </button>
                    <button
                      onClick={() => void handleTestApp(app.id)}
                      disabled={testingId === app.id}
                      className="btn-4d-white flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg cursor-pointer disabled:opacity-60"
                    >
                      {testingId === app.id ? (
                        <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Play className="w-3.5 h-3.5" />
                      )}
                      Test
                    </button>
                    <button
                      onClick={() => handleOpenEditModal(app)}
                      className="btn-4d-icon p-1.5 rounded-lg cursor-pointer"
                      title="Edit App Settings"
                    >
                      <Settings2 className="w-4 h-4" />
                    </button>
                  </div>

                  {confirmDeleteId === app.id ? (
                    <div className="flex items-center gap-1.5">
                      <button
                        onClick={() => void handleConfirmDeleteApp(app.id)}
                        className="btn-4d-danger px-2.5 py-1 text-xs font-semibold rounded-lg cursor-pointer"
                      >
                        Remove
                      </button>
                      <button
                        onClick={() => setConfirmDeleteId(null)}
                        className="btn-4d-white px-2 py-1 text-xs font-medium rounded-lg cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      onClick={() => setConfirmDeleteId(app.id)}
                      className="btn-4d-icon p-1.5 text-rose-600 dark:text-rose-400 rounded-lg cursor-pointer"
                      title="Disconnect App"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Live Customer Responses & All-Device Outbound Feed */}
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <MessageSquare className="w-5 h-5 text-emerald-500" />
              Live Customer Responses &amp; Sent Messages ({liveEvents.length})
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Watch outbound messages &amp; templates from any device/app and see how customers respond in real time.
            </p>
          </div>
          <div className="segmented-3d-track flex items-center gap-1 p-1 rounded-xl">
            {(
              [
                { id: 'all', label: 'All Live' },
                { id: 'responses', label: 'Customer Replies' },
                { id: 'outbound', label: 'Sent & Templates' },
                { id: 'statuses', label: 'Statuses' },
              ] as Array<{ id: LiveFeedTab; label: string }>
            ).map((tab) => (
              <button
                key={tab.id}
                onClick={() => setLiveFeedTab(tab.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                  liveFeedTab === tab.id
                    ? 'segmented-3d-tab-active text-emerald-700 dark:text-emerald-300'
                    : 'segmented-3d-tab'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        <div className="card-3d rounded-2xl overflow-hidden">
          {(() => {
            const filteredEvents = liveEvents.filter((evt) => {
              if (liveFeedTab === 'responses') return evt.kind === 'customer_response';
              if (liveFeedTab === 'outbound') return evt.kind === 'outbound_message';
              if (liveFeedTab === 'statuses') return evt.kind === 'status_update';
              return true;
            });

            if (filteredEvents.length === 0) {
              return (
                <div className="p-10 text-center text-slate-400 text-sm">
                  No live customer responses or outbound messages yet. Send a message/template from any device or reply from WhatsApp to watch it appear here instantaneously.
                </div>
              );
            }

            return (
              <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-[420px] overflow-y-auto">
                {filteredEvents.slice(0, 40).map((evt) => {
                  const isResponse = evt.kind === 'customer_response';
                  const isOutbound = evt.kind === 'outbound_message';
                  return (
                    <div
                      key={evt.id}
                      className="p-4 hover:bg-slate-50/70 dark:hover:bg-slate-800/30 transition flex flex-col gap-2"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          {isResponse ? (
                            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-md text-[11px] font-semibold bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-400">
                              <CornerDownRight className="w-3 h-3" />
                              Customer Response
                            </span>
                          ) : isOutbound ? (
                            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-md text-[11px] font-semibold bg-sky-100 text-sky-700 dark:bg-sky-950/60 dark:text-sky-400">
                              <Send className="w-3 h-3" />
                              {evt.source}
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-md text-[11px] font-semibold bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                              <CheckCheck className="w-3 h-3" />
                              Status
                            </span>
                          )}
                          <span className="font-semibold text-sm text-slate-900 dark:text-white truncate">
                            {evt.contactName}
                          </span>
                          <span className="font-mono text-xs text-slate-500 dark:text-slate-400">
                            {evt.contactPhone}
                          </span>
                          {evt.messageType && evt.messageType !== 'text' && (
                            <span className="px-1.5 py-0.5 text-[10px] font-medium uppercase bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 rounded">
                              {evt.messageType}
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-2 text-xs text-slate-400 shrink-0">
                          {evt.status && isOutbound && (
                            <span
                              className={`px-2 py-0.5 rounded text-[11px] font-semibold uppercase ${
                                evt.status === 'read'
                                  ? 'bg-sky-100 text-sky-700 dark:bg-sky-950/60 dark:text-sky-400'
                                  : evt.status === 'delivered'
                                  ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-400'
                                  : evt.status === 'failed'
                                  ? 'bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-400'
                                  : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                              }`}
                            >
                              {evt.status}
                            </span>
                          )}
                          <span>{new Date(evt.timestamp).toLocaleTimeString()}</span>
                        </div>
                      </div>

                      {evt.replyToBody && (
                        <div className="pl-3 pr-2 py-1.5 bg-slate-50 dark:bg-slate-800/60 border-l-2 border-emerald-500 rounded-r-lg text-xs text-slate-500 dark:text-slate-400">
                          <span className="font-semibold text-slate-700 dark:text-slate-300">
                            Sent ({evt.replyToSender || 'Message'}):{' '}
                          </span>
                          <span className="break-words">{evt.replyToBody}</span>
                        </div>
                      )}

                      <p className="text-sm text-slate-800 dark:text-slate-200 whitespace-pre-wrap break-words">
                        {evt.body}
                      </p>

                      {evt.errorMessage && (
                        <p className="text-xs text-rose-500 break-words">{evt.errorMessage}</p>
                      )}
                    </div>
                  );
                })}
              </div>
            );
          })()}
        </div>
      </div>

      {/* Recent Dispatch Logs */}
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <Activity className="w-5 h-5 text-teal-500" />
            Live Webhook Dispatch Logs
          </h2>
          <span className="text-xs text-slate-500 dark:text-slate-400">
            Showing last {logs.length} dispatches
          </span>
        </div>

        <div className="card-3d rounded-2xl overflow-hidden">
          {logs.length === 0 ? (
            <div className="p-12 text-center text-slate-400 text-sm">
              No webhook dispatches recorded yet. Connect an app and click Test or send a WhatsApp message.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="bg-slate-50 dark:bg-slate-900/80 text-slate-500 dark:text-slate-400 text-xs font-semibold uppercase tracking-wider border-b border-slate-200 dark:border-slate-800">
                    <th className="p-4">Status</th>
                    <th className="p-4">App Name</th>
                    <th className="p-4">Event &amp; Customer Response</th>
                    <th className="p-4">Target URL</th>
                    <th className="p-4">Latency</th>
                    <th className="p-4">Timestamp</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {logs.slice(0, 20).map((log) => (
                    <tr key={log.id} className="hover:bg-slate-50/50 dark:hover:bg-slate-800/40 transition">
                      <td className="p-4 whitespace-nowrap">
                        {log.ok ? (
                          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-400">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            {log.statusCode}
                          </span>
                        ) : (
                          <span
                            title={log.error || 'Dispatch failed'}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-400"
                          >
                            <XCircle className="w-3.5 h-3.5" />
                            {log.statusCode || 'Err'}
                          </span>
                        )}
                      </td>
                      <td className="p-4 font-medium text-slate-900 dark:text-white whitespace-nowrap">
                        <div>{log.appName}</div>
                        {log.phoneNumberId && (
                          <div className="text-[11px] font-mono text-slate-400">PNID: {log.phoneNumberId}</div>
                        )}
                      </td>
                      <td className="p-4 max-w-sm">
                        <div className="font-mono text-xs text-slate-600 dark:text-slate-300">
                          {log.eventType}
                          {log.contactPhone ? ` · ${log.contactName ? `${log.contactName} (${log.contactPhone})` : log.contactPhone}` : ''}
                        </div>
                        {log.preview && (
                          <div className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5" title={log.preview}>
                            {log.preview}
                          </div>
                        )}
                      </td>
                      <td className="p-4 font-mono text-xs text-slate-500 dark:text-slate-400 max-w-xs truncate" title={log.webhookUrl}>
                        {log.webhookUrl}
                      </td>
                      <td className="p-4 font-mono tabular-nums text-xs text-slate-500 dark:text-slate-400 whitespace-nowrap">
                        {log.durationMs}ms
                      </td>
                      <td className="p-4 font-mono tabular-nums text-xs text-slate-400 whitespace-nowrap">
                        {new Date(log.timestamp).toLocaleTimeString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
        </div>
      )}

      {/* Add / Edit Connected App Modal */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/75 backdrop-blur-sm animate-fadeIn">
          <div className="modal-3d rounded-2xl max-w-lg w-full p-6 space-y-6 animate-modal-pop">
            <div className="flex items-center justify-between">
              <h3 className="text-xl font-bold text-slate-900 dark:text-white">
                {editingApp ? 'Edit Connected App' : 'Connect New App Endpoint'}
              </h3>
              <button
                onClick={() => setModalOpen(false)}
                className="btn-4d-icon w-8 h-8 rounded-lg flex items-center justify-center text-slate-500 dark:text-slate-300 cursor-pointer"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleSaveApp} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 uppercase mb-1">
                  App Name
                </label>
                <input
                  type="text"
                  value={appName}
                  onChange={(e) => setAppName(e.target.value)}
                  placeholder="e.g., Sales CRM, AI Bot Service, ERP"
                  className="input-3d w-full px-4 py-2.5 rounded-xl text-slate-900 dark:text-white text-sm"
                  required
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 uppercase mb-1">
                  Webhook Target URL
                </label>
                <input
                  type="url"
                  value={webhookUrl}
                  onChange={(e) => setWebhookUrl(e.target.value)}
                  placeholder="https://your-app-domain.com/api/incoming-webhook"
                  className="input-3d w-full px-4 py-2.5 rounded-xl text-slate-900 dark:text-white text-sm"
                  required
                />
                <p className="text-[11px] text-slate-400 mt-1">
                  Must be a public HTTP/HTTPS URL (localhost and private IPs are blocked).
                </p>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 uppercase mb-1">
                  Target App Secret / Meta App Secret (Optional)
                </label>
                <input
                  type="text"
                  value={secretToken}
                  onChange={(e) => setSecretToken(e.target.value)}
                  placeholder="Leave blank to use your Meta App Secret automatically"
                  className="input-3d w-full px-4 py-2.5 rounded-xl text-slate-900 dark:text-white text-sm font-mono"
                />
                <p className="text-[11px] text-slate-400 mt-1">
                  Used to sign <code className="text-emerald-500">X-Hub-Signature-256</code>. For another WhatsApp CRM, paste its Meta App Secret or leave blank to forward Meta&apos;s signature automatically.
                </p>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 uppercase mb-1">
                  Event Filter
                </label>
                <select
                  value={eventFilter}
                  onChange={(e) => setEventFilter(e.target.value as HubEventFilter)}
                  className="input-3d w-full px-4 py-2.5 rounded-xl text-slate-900 dark:text-white text-sm"
                >
                  <option value="all">All Webhook Events</option>
                  <option value="messages">Incoming Messages Only</option>
                  <option value="statuses">Delivery Statuses Only</option>
                  <option value="media">Media Uploads / Attachments</option>
                  <option value="calls">Voice Calls Only</option>
                </select>
              </div>

              <div className="flex justify-end gap-3 pt-4 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="btn-4d-white px-4 py-2.5 rounded-xl text-sm font-semibold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn-4d-emerald px-5 py-2.5 rounded-xl text-sm font-semibold cursor-pointer"
                >
                  {editingApp ? 'Save Changes' : 'Connect App'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
