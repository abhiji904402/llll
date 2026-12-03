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
  ExternalLink,
} from 'lucide-react';
import { apiFetch } from '../lib/api';

interface ConnectedApp {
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

interface WebhookDispatchLog {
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

interface WebhookHubManagerProps {
  showToast: (msg: string, tone?: 'info' | 'success' | 'error') => void;
}

export function WebhookHubManager({ showToast }: WebhookHubManagerProps) {
  const [apps, setApps] = useState<ConnectedApp[]>([]);
  const [logs, setLogs] = useState<WebhookDispatchLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [testingId, setTestingId] = useState<string | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [editingApp, setEditingApp] = useState<ConnectedApp | null>(null);
  const [appName, setAppName] = useState('');
  const [webhookUrl, setWebhookUrl] = useState('');
  const [secretToken, setSecretToken] = useState('');
  const [eventFilter, setEventFilter] = useState<'all' | 'messages' | 'statuses' | 'media'>('all');
  const [copiedUrl, setCopiedUrl] = useState(false);

  const webhookEndpointUrl = `${window.location.origin}/webhook`;

  const loadHubData = useCallback(async () => {
    try {
      const [appsRes, logsRes] = await Promise.all([
        apiFetch<{ ok: boolean; apps: ConnectedApp[] }>('/api/hub/apps'),
        apiFetch<{ ok: boolean; logs: WebhookDispatchLog[] }>('/api/hub/logs'),
      ]);
      if (appsRes.ok) setApps(appsRes.apps || []);
      if (logsRes.ok) setLogs(logsRes.logs || []);
    } catch (err) {
      console.error('Failed to load webhook hub data:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadHubData();
    const interval = window.setInterval(() => {
      void loadHubData();
    }, 5000);
    return () => window.clearInterval(interval);
  }, [loadHubData]);

  const handleOpenAddModal = () => {
    setEditingApp(null);
    setAppName('');
    setWebhookUrl('');
    setSecretToken('whsec_' + Math.random().toString(36).substring(2, 12));
    setEventFilter('all');
    setModalOpen(true);
  };

  const handleOpenEditModal = (app: ConnectedApp) => {
    setEditingApp(app);
    setAppName(app.name);
    setWebhookUrl(app.webhookUrl);
    setSecretToken(app.secretToken);
    setEventFilter(app.eventFilter);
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
        const res = await apiFetch<{ ok: boolean; app: ConnectedApp }>(
          `/api/hub/apps/${editingApp.id}`,
          {
            method: 'PUT',
            body: JSON.stringify({
              name: appName,
              webhookUrl,
              secretToken,
              eventFilter,
            }),
          }
        );
        if (res.ok) {
          showToast(`Updated connected app "${res.app.name}".`, 'success');
        }
      } else {
        const res = await apiFetch<{ ok: boolean; app: ConnectedApp }>('/api/hub/apps', {
          method: 'POST',
          body: JSON.stringify({
            name: appName,
            webhookUrl,
            secretToken,
            eventFilter,
            active: true,
          }),
        });
        if (res.ok) {
          showToast(`Connected app "${res.app.name}" registered successfully.`, 'success');
        }
      }
      setModalOpen(false);
      void loadHubData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to save connected app', 'error');
    }
  };

  const handleDeleteApp = async (id: string) => {
    if (!window.confirm('Are you sure you want to disconnect this app?')) return;
    try {
      await apiFetch(`/api/hub/apps/${id}`, { method: 'DELETE' });
      showToast('Connected app removed.', 'success');
      void loadHubData();
    } catch (err) {
      showToast('Failed to remove app', 'error');
    }
  };

  const handleToggleActive = async (app: ConnectedApp) => {
    try {
      await apiFetch(`/api/hub/apps/${app.id}`, {
        method: 'PUT',
        body: JSON.stringify({ active: !app.active }),
      });
      void loadHubData();
    } catch {
      showToast('Failed to toggle app status', 'error');
    }
  };

  const handleTestApp = async (id: string) => {
    setTestingId(id);
    try {
      const res = await apiFetch<{ ok: boolean; log: WebhookDispatchLog }>(
        `/api/hub/apps/${id}/test`,
        { method: 'POST' }
      );
      if (res.ok && res.log.success) {
        showToast(`Test dispatch successful! (HTTP ${res.log.statusCode} in ${res.log.durationMs}ms)`, 'success');
      } else {
        showToast(`Test dispatch failed with HTTP ${res.log?.statusCode || 'Error'}`, 'error');
      }
      void loadHubData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Test dispatch failed', 'error');
    } finally {
      setTestingId(null);
    }
  };

  const handleCopyEndpoint = () => {
    navigator.clipboard.writeText(webhookEndpointUrl);
    setCopiedUrl(true);
    showToast('Copied single WhatsApp webhook URL to clipboard.', 'success');
    setTimeout(() => setCopiedUrl(false), 2000);
  };

  return (
    <div className="p-6 max-w-7xl mx-auto space-y-8 animate-fadeIn">
      {/* Header Banner */}
      <div className="bg-gradient-to-r from-emerald-600 via-teal-600 to-cyan-700 rounded-2xl p-6 text-white shadow-xl relative overflow-hidden">
        <div className="absolute right-0 top-0 translate-x-8 -translate-y-8 w-64 h-64 bg-white/10 rounded-full blur-2xl pointer-events-none" />
        <div className="relative z-10 flex flex-col md:flex-row items-start md:items-center justify-between gap-6">
          <div>
            <div className="flex items-center gap-3 mb-2">
              <div className="p-2.5 bg-white/20 rounded-xl backdrop-blur-md">
                <Webhook className="w-7 h-7 text-white" />
              </div>
              <h1 className="text-2xl font-bold tracking-tight">WhatsApp Webhook Hub & Multi-App Dispatcher</h1>
            </div>
            <p className="text-emerald-100 max-w-2xl text-sm leading-relaxed">
              Connect your Meta WhatsApp Cloud API to this single webhook URL. The Hub automatically receives incoming messages and dispatches them in real-time to all your connected apps and workflows simultaneously.
            </p>
          </div>
          <button
            onClick={handleOpenAddModal}
            className="flex items-center gap-2 px-5 py-3 bg-white text-emerald-800 font-semibold rounded-xl shadow-lg hover:bg-emerald-50 transition-all transform hover:-translate-y-0.5 active:translate-y-0"
          >
            <Plus className="w-5 h-5" />
            Connect New App
          </button>
        </div>
      </div>

      {/* Meta Webhook Setup Box */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 shadow-sm">
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-emerald-100 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-400 rounded-lg">
              <ArrowRightLeft className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-lg font-semibold text-slate-900 dark:text-white">Your Single WhatsApp Webhook URL</h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">Paste this URL into Meta Developer Portal → WhatsApp → Configuration → Callback URL</p>
            </div>
          </div>
          <button
            onClick={handleCopyEndpoint}
            className="flex items-center gap-2 px-3.5 py-2 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 font-medium text-sm rounded-lg transition"
          >
            {copiedUrl ? <Check className="w-4 h-4 text-emerald-500" /> : <Copy className="w-4 h-4" />}
            {copiedUrl ? 'Copied URL' : 'Copy Webhook URL'}
          </button>
        </div>
        <div className="flex items-center gap-3 p-3 bg-slate-50 dark:bg-slate-800/60 rounded-xl border border-slate-200 dark:border-slate-700 font-mono text-sm text-slate-800 dark:text-slate-200 overflow-x-auto">
          <span className="text-emerald-600 dark:text-emerald-400 font-bold">POST</span>
          <span className="select-all flex-1">{webhookEndpointUrl}</span>
        </div>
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
          <div className="bg-white dark:bg-slate-900 border border-dashed border-slate-300 dark:border-slate-700 rounded-2xl p-12 text-center">
            <Webhook className="w-12 h-12 text-slate-300 dark:text-slate-600 mx-auto mb-3" />
            <h3 className="text-base font-medium text-slate-700 dark:text-slate-300">No connected apps yet</h3>
            <p className="text-sm text-slate-500 dark:text-slate-400 mb-4">Connect your first app endpoint to start forwarding WhatsApp webhooks.</p>
            <button
              onClick={handleOpenAddModal}
              className="px-4 py-2 bg-emerald-600 text-white text-sm font-medium rounded-lg hover:bg-emerald-700 transition"
            >
              Add Connected App
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {apps.map((app) => (
              <div
                key={app.id}
                className={`bg-white dark:bg-slate-900 border rounded-2xl p-6 shadow-sm flex flex-col justify-between transition-all ${
                  app.active
                    ? 'border-emerald-500/40 dark:border-emerald-500/30 ring-1 ring-emerald-500/10'
                    : 'border-slate-200 dark:border-slate-800 opacity-75'
                }`}
              >
                <div>
                  <div className="flex items-start justify-between gap-3 mb-3">
                    <div>
                      <h3 className="font-semibold text-slate-900 dark:text-white text-base truncate">{app.name}</h3>
                      <span className="inline-block mt-1 px-2 py-0.5 text-[11px] font-medium bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 rounded-md uppercase tracking-wider">
                        Filter: {app.eventFilter}
                      </span>
                    </div>
                    <label className="relative inline-flex items-center cursor-pointer">
                      <input
                        type="checkbox"
                        checked={app.active}
                        onChange={() => handleToggleActive(app)}
                        className="sr-only peer"
                      />
                      <div className="w-9 h-5 bg-slate-200 peer-focus:outline-none rounded-full peer dark:bg-slate-700 peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-emerald-600"></div>
                    </label>
                  </div>

                  <div className="mb-4 p-2.5 bg-slate-50 dark:bg-slate-800/50 rounded-xl border border-slate-100 dark:border-slate-800">
                    <p className="text-xs text-slate-500 dark:text-slate-400 font-mono break-all line-clamp-2">
                      {app.webhookUrl}
                    </p>
                  </div>

                  <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 mb-4">
                    <span>Last Status:</span>
                    <span
                      className={`font-semibold px-2 py-0.5 rounded ${
                        !app.lastStatus
                          ? 'bg-slate-100 dark:bg-slate-800 text-slate-600'
                          : app.lastStatus >= 200 && app.lastStatus < 300
                          ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-400'
                          : 'bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-400'
                      }`}
                    >
                      {app.lastStatus ? `HTTP ${app.lastStatus}` : 'No dispatches yet'}
                    </span>
                  </div>
                </div>

                <div className="flex items-center justify-between pt-4 border-t border-slate-100 dark:border-slate-800">
                  <div className="flex items-center gap-1">
                    <button
                      onClick={() => handleTestApp(app.id)}
                      disabled={testingId === app.id}
                      className="flex items-center gap-1.5 px-3 py-1.5 bg-emerald-50 hover:bg-emerald-100 dark:bg-emerald-950/50 dark:hover:bg-emerald-900/50 text-emerald-700 dark:text-emerald-300 text-xs font-semibold rounded-lg transition"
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
                      className="p-1.5 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-400 rounded-lg transition"
                      title="Edit App Settings"
                    >
                      <Settings2 className="w-4 h-4" />
                    </button>
                  </div>
                  <button
                    onClick={() => handleDeleteApp(app.id)}
                    className="p-1.5 hover:bg-rose-50 dark:hover:bg-rose-950/50 text-rose-600 dark:text-rose-400 rounded-lg transition"
                    title="Disconnect App"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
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

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-sm overflow-hidden">
          {logs.length === 0 ? (
            <div className="p-12 text-center text-slate-400 text-sm">
              No webhook dispatches recorded yet. Send a message to your WhatsApp number to test!
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="bg-slate-50 dark:bg-slate-800/50 text-slate-500 dark:text-slate-400 text-xs font-semibold uppercase tracking-wider border-b border-slate-200 dark:border-slate-800">
                    <th className="p-4">Status</th>
                    <th className="p-4">App Name</th>
                    <th className="p-4">Event</th>
                    <th className="p-4">Target URL</th>
                    <th className="p-4">Latency</th>
                    <th className="p-4">Timestamp</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {logs.slice(0, 20).map((log) => (
                    <tr key={log.id} className="hover:bg-slate-50/50 dark:hover:bg-slate-800/30 transition">
                      <td className="p-4 whitespace-nowrap">
                        {log.success ? (
                          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-400">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            {log.statusCode}
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-400">
                            <XCircle className="w-3.5 h-3.5" />
                            {log.statusCode || 'Err'}
                          </span>
                        )}
                      </td>
                      <td className="p-4 font-medium text-slate-900 dark:text-white whitespace-nowrap">
                        {log.appName}
                      </td>
                      <td className="p-4 font-mono text-xs text-slate-600 dark:text-slate-300 whitespace-nowrap">
                        {log.eventType}
                      </td>
                      <td className="p-4 font-mono text-xs text-slate-500 max-w-xs truncate">
                        {log.targetUrl}
                      </td>
                      <td className="p-4 text-xs text-slate-500 dark:text-slate-400 whitespace-nowrap">
                        {log.durationMs}ms
                      </td>
                      <td className="p-4 text-xs text-slate-400 whitespace-nowrap">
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

      {/* Add / Edit Connected App Modal */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm animate-fadeIn">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl max-w-lg w-full p-6 shadow-2xl space-y-6">
            <div className="flex items-center justify-between">
              <h3 className="text-xl font-bold text-slate-900 dark:text-white">
                {editingApp ? 'Edit Connected App' : 'Connect New App Endpoint'}
              </h3>
              <button
                onClick={() => setModalOpen(false)}
                className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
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
                  className="w-full px-4 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-xl text-slate-900 dark:text-white text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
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
                  className="w-full px-4 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-xl text-slate-900 dark:text-white text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  required
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 uppercase mb-1">
                  Secret Token (HMAC Signature)
                </label>
                <input
                  type="text"
                  value={secretToken}
                  onChange={(e) => setSecretToken(e.target.value)}
                  placeholder="whsec_..."
                  className="w-full px-4 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-xl text-slate-900 dark:text-white text-sm font-mono focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
                <p className="text-[11px] text-slate-400 mt-1">
                  Sent in <code className="text-emerald-500">X-VoxCloud-Signature</code> header.
                </p>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 uppercase mb-1">
                  Event Filter
                </label>
                <select
                  value={eventFilter}
                  onChange={(e) => setEventFilter(e.target.value as 'all' | 'messages' | 'statuses' | 'media')}
                  className="w-full px-4 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-xl text-slate-900 dark:text-white text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
                >
                  <option value="all">All Webhook Events</option>
                  <option value="messages">Incoming Messages Only</option>
                  <option value="statuses">Delivery Statuses Only</option>
                  <option value="media">Media Uploads / Attachments</option>
                </select>
              </div>

              <div className="flex justify-end gap-3 pt-4 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="px-4 py-2.5 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-xl text-sm font-medium transition"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-5 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-sm font-semibold shadow-lg transition"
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
