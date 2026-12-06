import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Copy,
  KeyRound,
  RefreshCw,
  Save,
  ShieldCheck,
  AlertCircle,
  Building2,
  Globe,
  Activity,
  Database,
  Eye,
  EyeOff,
  Pencil,
  X,
  Stethoscope,
  Send,
  PhoneCall,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { rtdbFirebaseConfig, type RtdbSyncState } from '../lib/realtimeDb';
import type { MetaServerStatus, WhatsAppBusinessProfile, WorkspaceSettings } from '../types';

interface MetaSettingsViewProps {
  settings: WorkspaceSettings | null;
  serverStatus: MetaServerStatus | null;
  rtdbSyncState?: RtdbSyncState;
  rtdbSyncError?: string;
  onServerStatusChange: (next: MetaServerStatus) => void;
  onRefreshServerStatus: () => Promise<MetaServerStatus | null>;
  onUpdateWorkspaceSettings: (patch: Partial<WorkspaceSettings>) => Promise<void>;
  onToast: (message: string, tone?: 'info' | 'success' | 'error') => void;
}

export const MetaSettingsView: React.FC<MetaSettingsViewProps> = ({
  settings,
  serverStatus,
  rtdbSyncState = 'connecting',
  rtdbSyncError = '',
  onServerStatusChange,
  onRefreshServerStatus,
  onUpdateWorkspaceSettings,
  onToast,
}) => {
  const isConfigured = serverStatus?.mode === 'live';

  const [showCredentialsForm, setShowCredentialsForm] = useState(!isConfigured);
  const [userOpenedForm, setUserOpenedForm] = useState(false);
  const [loadingReveal, setLoadingReveal] = useState(false);

  const [phoneNumberId, setPhoneNumberId] = useState(
    serverStatus?.phoneNumberId || settings?.phoneNumberId || ''
  );
  const [wabaId, setWabaId] = useState(serverStatus?.wabaId || settings?.wabaId || '');
  const [accessToken, setAccessToken] = useState('');
  const [webhookVerifyToken, setWebhookVerifyToken] = useState('');
  const [appSecret, setAppSecret] = useState('');

  const [showAccessToken, setShowAccessToken] = useState(false);
  const [showVerifyToken, setShowVerifyToken] = useState(false);
  const [showAppSecret, setShowAppSecret] = useState(false);

  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    mode: string;
    verifiedName: string;
    displayPhoneNumber: string;
    qualityRating: string;
    status: string;
    message: string;
  } | null>(null);
  const [profileLoading, setProfileLoading] = useState(false);
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileForm, setProfileForm] = useState<WhatsAppBusinessProfile>({
    about: '',
    description: '',
    address: '',
    email: '',
    vertical: 'OTHER',
    websites: [],
  });
  const [websiteDraft, setWebsiteDraft] = useState('');
  const [webhookLog, setWebhookLog] = useState<{
    connectedAgentSockets: number;
    logs: Array<{
      id: string;
      method: string;
      statusCode: number;
      field: string;
      phoneNumberId?: string;
      signatureStatus: string;
      summary: string;
      timestamp: number;
    }>;
    reachability?: {
      reachable: boolean;
      blockedByAuthProxy: boolean;
      httpStatus: number;
      detail: string;
      fix?: string;
    };
  }>({ connectedAgentSockets: 0, logs: [] });
  const [diagPhone, setDiagPhone] = useState('919266424088');
  const [diagRunning, setDiagRunning] = useState(false);
  const [diagResult, setDiagResult] = useState<{
    mode: string;
    normalizedTarget: string;
    checks: Array<{
      id: string;
      title: string;
      status: 'pass' | 'warn' | 'fail';
      detail: string;
      fix?: string;
    }>;
  } | null>(null);

  const [callingStatus, setCallingStatus] = useState<{
    ok: boolean;
    mode: string;
    callingStatus: string;
    callIconVisibility: string;
    callbackPermissionStatus: string;
    message: string;
  } | null>(null);
  const [callingLoading, setCallingLoading] = useState(false);
  const [callingToggling, setCallingToggling] = useState(false);

  const loadCallingStatus = async (): Promise<void> => {
    setCallingLoading(true);
    try {
      const res = await apiFetch<{
        ok: boolean;
        mode: string;
        callingStatus: string;
        callIconVisibility: string;
        callbackPermissionStatus: string;
        message: string;
      }>('/api/meta/calling/status');
      setCallingStatus(res);
    } catch {
      // Non-fatal
    } finally {
      setCallingLoading(false);
    }
  };

  const handleToggleCalling = async (enable: boolean): Promise<void> => {
    setCallingToggling(true);
    try {
      const res = await apiFetch<{
        ok: boolean;
        mode: string;
        callingStatus: string;
        message: string;
      }>('/api/meta/calling/enable', {
        method: 'POST',
        body: JSON.stringify({ enabled: enable }),
      });
      setCallingStatus((prev) =>
        prev ? { ...prev, callingStatus: res.callingStatus, message: res.message } : null
      );
      onToast(res.message, res.ok ? 'success' : 'error');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to update calling status', 'error');
    } finally {
      setCallingToggling(false);
    }
  };

  const loadDiagnostics = async (): Promise<void> => {
    try {
      const whData = await apiFetch<{
        connectedAgentSockets: number;
        logs: Array<{
          id: string;
          method: string;
          statusCode: number;
          field: string;
          signatureStatus: string;
          summary: string;
          timestamp: number;
        }>;
        reachability?: {
          reachable: boolean;
          blockedByAuthProxy: boolean;
          httpStatus: number;
          detail: string;
          fix?: string;
        };
      }>('/api/meta/webhooks/log');
      setWebhookLog(whData);
    } catch {
      // Ignore transient diagnostic errors
    }
  };

  const prefillCredentialsFromServer = async (): Promise<void> => {
    setLoadingReveal(true);
    try {
      const res = await apiFetch<{
        ok: boolean;
        credentials: {
          phoneNumberId: string;
          wabaId: string;
          accessToken: string;
          webhookVerifyToken: string;
          appSecret: string;
        };
      }>('/api/meta/config/reveal', { method: 'POST' });

      if (res.ok && res.credentials) {
        setPhoneNumberId(res.credentials.phoneNumberId || '');
        setWabaId(res.credentials.wabaId || '');
        setAccessToken(res.credentials.accessToken || '');
        setWebhookVerifyToken(res.credentials.webhookVerifyToken || '');
        setAppSecret(res.credentials.appSecret || '');
      }
    } catch (err) {
      onToast(
        err instanceof Error ? err.message : 'Unable to load saved credentials for editing',
        'error'
      );
    } finally {
      setLoadingReveal(false);
    }
  };

  const handleOpenEditCredentials = async (): Promise<void> => {
    setUserOpenedForm(true);
    setShowCredentialsForm(true);
    setShowAccessToken(false);
    setShowVerifyToken(false);
    setShowAppSecret(false);
    await prefillCredentialsFromServer();
  };

  const handleCloseEditCredentials = (): void => {
    setUserOpenedForm(false);
    setShowCredentialsForm(false);
    setAccessToken('');
    setWebhookVerifyToken('');
    setAppSecret('');
    setShowAccessToken(false);
    setShowVerifyToken(false);
    setShowAppSecret(false);
  };

  const loadBusinessProfile = async (): Promise<void> => {
    setProfileLoading(true);
    try {
      const res = await apiFetch<{ ok: boolean; profile?: WhatsAppBusinessProfile }>('/api/meta/profile');
      if (res.ok && res.profile) {
        setProfileForm({
          about: res.profile.about || '',
          description: res.profile.description || '',
          address: res.profile.address || '',
          email: res.profile.email || '',
          vertical: res.profile.vertical || 'OTHER',
          websites: res.profile.websites || [],
          profilePictureUrl: res.profile.profilePictureUrl,
        });
        setWebsiteDraft((res.profile.websites || [])[0] || '');
      }
    } catch {
      // Non-fatal if credentials not yet connected
    } finally {
      setProfileLoading(false);
    }
  };

  const handleSaveBusinessProfile = async (): Promise<void> => {
    setProfileSaving(true);
    try {
      const websites = websiteDraft
        .split(',')
        .map((w) => w.trim())
        .filter((w) => w.startsWith('https://') || w.startsWith('http://'))
        .slice(0, 2);

      const res = await apiFetch<{ ok: boolean; mode: string; message?: string }>(
        '/api/meta/profile',
        {
          method: 'POST',
          body: JSON.stringify({
            about: profileForm.about.trim().slice(0, 139),
            description: profileForm.description.trim().slice(0, 512),
            address: profileForm.address.trim().slice(0, 256),
            email: profileForm.email.trim().slice(0, 128),
            vertical: profileForm.vertical || 'OTHER',
            websites,
          }),
        }
      );
      setProfileForm((prev) => ({ ...prev, websites }));
      onToast(
        res.message || `WhatsApp Business Profile updated on Meta (${res.mode} mode).`,
        'success'
      );
    } catch (err) {
      onToast(
        err instanceof Error ? err.message : 'Unable to update WhatsApp Business Profile',
        'error'
      );
    } finally {
      setProfileSaving(false);
    }
  };

  const loadConfig = async (): Promise<void> => {
    try {
      const data = await onRefreshServerStatus();
      if (data) {
        setPhoneNumberId(data.phoneNumberId || settings?.phoneNumberId || '');
        setWabaId(data.wabaId || settings?.wabaId || '');
        if (data.mode === 'live') {
          if (!userOpenedForm) {
            setShowCredentialsForm(false);
          }
        } else {
          setShowCredentialsForm(true);
          await prefillCredentialsFromServer();
        }
      }
      await Promise.all([loadDiagnostics(), loadBusinessProfile(), loadCallingStatus()]);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to load Meta API configuration', 'error');
    }
  };

  useEffect(() => {
    if (serverStatus?.phoneNumberId) {
      setPhoneNumberId((prev) => prev || serverStatus.phoneNumberId);
    }
    if (serverStatus?.wabaId) {
      setWabaId((prev) => prev || serverStatus.wabaId);
    }
    if (serverStatus?.mode === 'live' && !userOpenedForm) {
      setShowCredentialsForm(false);
    }
  }, [serverStatus?.phoneNumberId, serverStatus?.wabaId, serverStatus?.mode, userOpenedForm]);

  useEffect(() => {
    void loadConfig();
    return () => {
      setAccessToken('');
      setWebhookVerifyToken('');
      setAppSecret('');
    };
  }, []);

  const handleSave = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await apiFetch<{ ok: boolean; status: MetaServerStatus }>('/api/meta/config', {
        method: 'POST',
        body: JSON.stringify({
          phoneNumberId,
          wabaId,
          accessToken,
          webhookVerifyToken,
          appSecret,
        }),
      });
      onServerStatusChange(res.status);
      setPhoneNumberId(res.status.phoneNumberId);
      setWabaId(res.status.wabaId);
      setAccessToken('');
      setWebhookVerifyToken('');
      setAppSecret('');
      setShowAccessToken(false);
      setShowVerifyToken(false);
      setShowAppSecret(false);

      if (res.status.mode === 'live') {
        setUserOpenedForm(false);
        setShowCredentialsForm(false);
      }

      const rating =
        res.status.qualityRating === 'GREEN' ||
        res.status.qualityRating === 'YELLOW' ||
        res.status.qualityRating === 'RED'
          ? res.status.qualityRating
          : 'UNKNOWN';

      await onUpdateWorkspaceSettings({
        phoneNumberId: res.status.phoneNumberId,
        wabaId: res.status.wabaId,
        displayPhoneNumber:
          res.status.displayPhoneNumber ||
          (res.status.mode === 'live' ? '' : settings?.displayPhoneNumber || ''),
        verifiedName:
          res.status.verifiedName ||
          (res.status.mode === 'live' ? 'Connected Business' : settings?.verifiedName || ''),
        qualityRating: rating,
        connectionStatus: res.status.mode === 'live' ? 'connected' : 'simulator',
      });
      await loadDiagnostics();
      onToast('Meta Cloud API credentials saved and synced across the workspace.', 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to save credentials', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleTestConnection = async (): Promise<void> => {
    setTesting(true);
    try {
      const result = await apiFetch<{
        ok: boolean;
        mode: 'live' | 'simulator';
        verifiedName: string;
        displayPhoneNumber: string;
        qualityRating: 'GREEN' | 'YELLOW' | 'RED' | 'UNKNOWN';
        status: string;
        message: string;
      }>('/api/meta/test', { method: 'POST' });

      setTestResult(result);
      await onRefreshServerStatus();
      await onUpdateWorkspaceSettings({
        verifiedName: result.verifiedName || settings?.verifiedName || 'VoxCloud Desk',
        displayPhoneNumber: result.displayPhoneNumber || settings?.displayPhoneNumber || '',
        qualityRating: result.qualityRating,
        connectionStatus: result.ok
          ? result.mode === 'live'
            ? 'connected'
            : 'simulator'
          : 'error',
      });
      onToast(result.message, result.ok ? 'success' : 'error');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Connection test failed', 'error');
    } finally {
      setTesting(false);
    }
  };

  const handleRunDiagnostics = async (sendTestTemplate: boolean): Promise<void> => {
    setDiagRunning(true);
    try {
      const res = await apiFetch<{
        ok: boolean;
        mode: string;
        normalizedTarget: string;
        checks: Array<{
          id: string;
          title: string;
          status: 'pass' | 'warn' | 'fail';
          detail: string;
          fix?: string;
        }>;
      }>('/api/meta/diagnose', {
        method: 'POST',
        body: JSON.stringify({
          testPhone: diagPhone.trim(),
          sendTestTemplate,
        }),
      });
      setDiagResult(res);
      await loadDiagnostics();
      const failedCount = res.checks.filter((c) => c.status === 'fail').length;
      if (failedCount === 0) {
        onToast(
          sendTestTemplate
            ? 'Live test template accepted by Meta! Check WhatsApp on the target phone.'
            : 'All Meta checks passed.',
          'success'
        );
      } else {
        onToast(`Found ${failedCount} issue(s) blocking messages/calls. See details below.`, 'error');
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Diagnostic check failed', 'error');
    } finally {
      setDiagRunning(false);
    }
  };

  const publicWebhookUrl = `${window.location.origin}/webhook`;

  const handleCopyWebhook = async (customUrl?: string): Promise<void> => {
    const url = customUrl || publicWebhookUrl;
    try {
      await navigator.clipboard.writeText(url);
      onToast('Webhook Callback URL copied to clipboard.', 'success');
    } catch {
      onToast('Copy the URL directly from the Webhook Callback box.', 'info');
    }
  };

  return (
    <div className="space-y-5">
      {/* Prominent Public Meta Webhook Callback URL Banner */}
      <div className="card-3d-lift rounded-2xl px-6 py-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="min-w-0">
            <p className="text-xs font-bold text-sky-900 dark:text-sky-200">
              Meta Webhook Callback URL
            </p>
            <p className="text-sm font-mono text-slate-900 dark:text-slate-100 mt-1 break-all">{publicWebhookUrl}</p>
          </div>
          <button
            type="button"
            onClick={() => void handleCopyWebhook(publicWebhookUrl)}
            className="btn-4d-primary inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-xl whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Copy className="w-3.5 h-3.5" />
            Copy Webhook URL
          </button>
        </div>
        {webhookLog.reachability && !webhookLog.reachability.reachable && (
          <div className="px-3.5 py-2.5 bg-red-50 dark:bg-rose-950/45 border border-red-200 dark:border-rose-500/40 rounded-xl text-xs text-red-900 dark:text-rose-200 space-y-1">
            <p className="font-bold flex items-center gap-1.5">
              <AlertCircle className="w-4 h-4 text-red-600 dark:text-rose-400 shrink-0" />
              Incoming Messages Blocked on This Preview URL (HTTP {webhookLog.reachability.httpStatus || 'Blocked'})
            </p>
            <p className="text-[11px] leading-relaxed">{webhookLog.reachability.detail}</p>
            {webhookLog.reachability.fix && (
              <p className="text-[11px] font-semibold text-red-950 dark:text-rose-100">{webhookLog.reachability.fix}</p>
            )}
          </div>
        )}
        {serverStatus?.mode === 'live' &&
          serverStatus.nameStatus &&
          serverStatus.nameStatus !== 'APPROVED' &&
          serverStatus.nameStatus !== 'AVAILABLE_WITHOUT_REVIEW' && (
            <div className="px-3.5 py-2.5 bg-amber-50 dark:bg-amber-950/45 border border-amber-200 dark:border-amber-500/40 rounded-xl text-xs text-amber-950 dark:text-amber-100 space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-bold flex items-center gap-1.5">
                  <AlertCircle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                  Meta Display Name Approval Required ({serverStatus.nameStatus})
                </p>
                <button
                  type="button"
                  onClick={() => void handleOpenEditCredentials()}
                  className="btn-4d-white px-2.5 py-1 text-[11px] font-semibold text-amber-900 dark:text-amber-200 rounded-lg cursor-pointer whitespace-nowrap"
                >
                  Switch Phone Number ID
                </button>
              </div>
              <p className="text-[11px] leading-relaxed">
                Meta is currently blocking outbound messages from{' '}
                <strong className="font-mono">
                  {serverStatus.displayPhoneNumber || serverStatus.phoneNumberId}
                </strong>{' '}
                because its WhatsApp Display Name (<strong>{serverStatus.verifiedName || 'Pending'}</strong>)
                is still <strong>{serverStatus.nameStatus}</strong>. Wait for Meta approval in{' '}
                <strong>WhatsApp Manager → Phone Numbers</strong>, or switch to your Meta Test
                Number / approved live number to send immediately.
              </p>
            </div>
          )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
      {/* Left: Meta API Configuration + WhatsApp Business Profile Manager */}
      <div className="lg:col-span-7 space-y-6">
      <form
        onSubmit={(e) => void handleSave(e)}
        className="card-3d rounded-2xl p-6 space-y-5"
      >
        <div className="flex items-start justify-between gap-4 border-b border-[#E6EDF6] dark:border-slate-800/80 pb-4">
          <div>
            <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
              Meta WhatsApp Cloud API Configuration
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Connect directly to Meta Graph API <span className="font-mono">v21.0</span> with zero
              third-party BSP middleware. Secrets remain strictly server-side.
            </p>
          </div>
          <span
            className={`text-xs font-mono font-semibold shrink-0 ${
              serverStatus?.mode === 'live' ? 'text-emerald-700 dark:text-emerald-300' : 'text-sky-700 dark:text-sky-300'
            }`}
          >
            {serverStatus?.mode === 'live' ? 'LIVE META API' : 'SIMULATOR MODE'}
          </span>
        </div>

        {/* Auto-Synced Server Secrets Status Strip */}
        {serverStatus && (
          <div
            className={`p-3.5 rounded-xl border text-xs space-y-2 ${
              serverStatus.mode === 'live'
                ? 'bg-emerald-50/70 dark:bg-emerald-950/45 border-emerald-200 dark:border-emerald-500/35 text-emerald-950 dark:text-emerald-100'
                : 'well-3d text-slate-700 dark:text-slate-300'
            }`}
          >
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span className="font-semibold flex items-center gap-1.5">
                {serverStatus.mode === 'live' ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                ) : (
                  <KeyRound className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0" />
                )}
                {serverStatus.source === 'env'
                  ? 'Auto-loaded from Server Secrets (.env) & synced across all tabs'
                  : serverStatus.source === 'runtime'
                  ? 'Active via saved server configuration & synced across all tabs'
                  : 'Waiting for Server Secrets or manual configuration'}
              </span>
              {serverStatus.displayPhoneNumber && (
                <span className="font-mono text-[11px] font-semibold text-emerald-800 dark:text-emerald-200">
                  {serverStatus.displayPhoneNumber}
                  {serverStatus.verifiedName ? ` · ${serverStatus.verifiedName}` : ''}
                </span>
              )}
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 pt-1 text-[11px] font-mono">
              {[
                { label: 'Phone ID', ok: Boolean(serverStatus.phoneNumberId) },
                { label: 'WABA ID', ok: Boolean(serverStatus.wabaId) },
                { label: 'Access Token', ok: serverStatus.hasAccessToken },
                { label: 'Verify Token', ok: serverStatus.hasVerifyToken },
                { label: 'App Secret', ok: serverStatus.hasAppSecret },
              ].map((item) => (
                <div
                  key={item.label}
                  className="flex items-center gap-1.5 bg-white dark:bg-[#11192A] border border-[#E6EDF6] dark:border-slate-800/80 rounded-lg px-2 py-1 shadow-[inset_0_1px_0_#fff] dark:shadow-none"
                >
                  <span className={item.ok ? 'text-emerald-600 dark:text-emerald-400 font-bold' : 'text-slate-400 dark:text-slate-500'}>
                    {item.ok ? '✓' : '—'}
                  </span>
                  <span className={item.ok ? 'text-slate-800 dark:text-slate-200' : 'text-slate-400 dark:text-slate-500'}>
                    {item.label}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Either Compact Connected Summary (when already configured) OR Pre-filled Editable Credentials Form */}
        {isConfigured && !showCredentialsForm ? (
          <div className="space-y-4">
            <div className="well-3d grid grid-cols-1 sm:grid-cols-2 gap-3 p-4 rounded-xl text-xs">
              <div>
                <span className="text-[11px] text-slate-500 dark:text-slate-400 block">Phone Number ID</span>
                <span className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                  {serverStatus?.phoneNumberId || '—'}
                </span>
              </div>
              <div>
                <span className="text-[11px] text-slate-500 dark:text-slate-400 block">WABA ID</span>
                <span className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                  {serverStatus?.wabaId || '—'}
                </span>
              </div>
              <div>
                <span className="text-[11px] text-slate-500 dark:text-slate-400 block">Access Token</span>
                <span className="font-mono text-emerald-700 dark:text-emerald-300 font-semibold">
                  {serverStatus?.maskedAccessToken || 'Configured'}
                </span>
              </div>
              <div>
                <span className="text-[11px] text-slate-500 dark:text-slate-400 block">Verify Token &amp; App Secret</span>
                <span className="font-mono text-slate-800 dark:text-slate-200">
                  {serverStatus?.maskedVerifyToken || 'Active'} ·{' '}
                  {serverStatus?.hasAppSecret ? serverStatus.maskedAppSecret : 'Optional'}
                </span>
              </div>
            </div>

            {/* Round-Robin Routing Setting */}
            <div className="pt-3 border-t border-[#E2EBF5] dark:border-slate-800/80 flex items-center justify-between">
              <div>
                <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                  Smart Round-Robin Auto-Assignment
                </p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Automatically route incoming unassigned WhatsApp chats to online agents.
                </p>
              </div>
              <input
                type="checkbox"
                checked={settings?.roundRobinEnabled ?? true}
                onChange={(e) =>
                  void onUpdateWorkspaceSettings({ roundRobinEnabled: e.target.checked })
                }
                className="w-4 h-4 accent-sky-600 cursor-pointer"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-[#E6EDF6] dark:border-slate-800/80">
              <button
                type="button"
                disabled={testing}
                onClick={() => void handleTestConnection()}
                className="btn-4d-white inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-sky-700 dark:text-sky-300 rounded-xl cursor-pointer whitespace-nowrap"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${testing ? 'animate-spin' : ''}`} />
                {testing ? 'Querying Graph API v21.0...' : 'Test Connection'}
              </button>

              <button
                type="button"
                disabled={loadingReveal}
                onClick={() => void handleOpenEditCredentials()}
                className="btn-4d-white inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-slate-700 dark:text-slate-300 rounded-xl cursor-pointer whitespace-nowrap"
              >
                <Pencil className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400" />
                {loadingReveal ? 'Loading saved values...' : 'View / Edit Credentials'}
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            {isConfigured && (
              <div className="flex items-center justify-between gap-2 pb-1">
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  All active values are pre-filled below. Click the eye icon to reveal any secret.
                </p>
                <button
                  type="button"
                  onClick={handleCloseEditCredentials}
                  className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                  Hide Form
                </button>
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                  Phone Number ID
                </label>
                <input
                  type="text"
                  value={phoneNumberId}
                  onChange={(e) => setPhoneNumberId(e.target.value)}
                  placeholder="e.g., 458920144120987"
                  className="input-3d w-full px-3 py-2 text-xs font-mono rounded-xl"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                  WhatsApp Business Account (WABA) ID
                </label>
                <input
                  type="text"
                  value={wabaId}
                  onChange={(e) => setWabaId(e.target.value)}
                  placeholder="e.g., 389102938475612"
                  className="input-3d w-full px-3 py-2 text-xs font-mono rounded-xl"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                Permanent System User Access Token
              </label>
              <div className="relative">
                <input
                  type={showAccessToken ? 'text' : 'password'}
                  value={accessToken}
                  onChange={(e) => setAccessToken(e.target.value)}
                  placeholder="EAAGm0PX4ZCps..."
                  className="input-3d w-full pl-3 pr-10 py-2 text-xs font-mono rounded-xl"
                />
                <button
                  type="button"
                  onClick={() => setShowAccessToken((v) => !v)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 dark:text-slate-500 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                  title={showAccessToken ? 'Hide Access Token' : 'Show Access Token'}
                >
                  {showAccessToken ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                  Webhook Verify Token
                </label>
                <div className="relative">
                  <input
                    type={showVerifyToken ? 'text' : 'password'}
                    value={webhookVerifyToken}
                    onChange={(e) => setWebhookVerifyToken(e.target.value)}
                    placeholder="voxcloud_verify_token"
                    className="input-3d w-full pl-3 pr-10 py-2 text-xs font-mono rounded-xl"
                  />
                  <button
                    type="button"
                    onClick={() => setShowVerifyToken((v) => !v)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 dark:text-slate-500 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                    title={showVerifyToken ? 'Hide Verify Token' : 'Show Verify Token'}
                  >
                    {showVerifyToken ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                  App Secret (<span className="font-mono">X-Hub-Signature-256</span>)
                </label>
                <div className="relative">
                  <input
                    type={showAppSecret ? 'text' : 'password'}
                    value={appSecret}
                    onChange={(e) => setAppSecret(e.target.value)}
                    placeholder="Meta App Secret for HMAC verification"
                    className="input-3d w-full pl-3 pr-10 py-2 text-xs font-mono rounded-xl"
                  />
                  <button
                    type="button"
                    onClick={() => setShowAppSecret((v) => !v)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 dark:text-slate-500 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                    title={showAppSecret ? 'Hide App Secret' : 'Show App Secret'}
                  >
                    {showAppSecret ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>
            </div>

            {/* Round-Robin Routing Setting */}
            <div className="pt-3 border-t border-[#E6EDF6] dark:border-slate-800/80 flex items-center justify-between">
              <div>
                <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                  Smart Round-Robin Auto-Assignment
                </p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Automatically route incoming unassigned WhatsApp chats to online agents.
                </p>
              </div>
              <input
                type="checkbox"
                checked={settings?.roundRobinEnabled ?? true}
                onChange={(e) =>
                  void onUpdateWorkspaceSettings({ roundRobinEnabled: e.target.checked })
                }
                className="w-4 h-4 accent-sky-600 cursor-pointer"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-[#E6EDF6] dark:border-slate-800/80">
              <button
                type="button"
                disabled={testing}
                onClick={() => void handleTestConnection()}
                className="btn-4d-white inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-sky-700 dark:text-sky-300 rounded-xl cursor-pointer whitespace-nowrap"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${testing ? 'animate-spin' : ''}`} />
                {testing ? 'Querying Graph API v21.0...' : 'Test Connection'}
              </button>

              <div className="flex items-center gap-2.5">
                {isConfigured && (
                  <button
                    type="button"
                    onClick={handleCloseEditCredentials}
                    className="btn-4d-white px-4 py-2 text-xs font-semibold text-slate-700 dark:text-slate-300 rounded-xl cursor-pointer"
                  >
                    Cancel
                  </button>
                )}
                <button
                  type="submit"
                  disabled={saving}
                  className="btn-4d-primary inline-flex items-center gap-2 px-5 py-2 text-xs font-semibold disabled:opacity-50 rounded-xl cursor-pointer whitespace-nowrap"
                >
                  <Save className="w-3.5 h-3.5" />
                  {saving ? 'Saving...' : 'Save Configuration'}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Live Test Connection Diagnostics */}
        {testResult && (
          <div
            className={`p-4 rounded-xl border text-xs space-y-2 ${
              testResult.ok
                ? 'bg-emerald-50/70 dark:bg-emerald-950/45 border-emerald-200 dark:border-emerald-500/35 text-emerald-950 dark:text-emerald-100'
                : 'bg-red-50 dark:bg-rose-950/45 border-red-200 dark:border-rose-500/40 text-red-900 dark:text-rose-200'
            }`}
          >
            <div className="flex items-center gap-2 font-semibold">
              {testResult.ok ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
              ) : (
                <AlertCircle className="w-4 h-4 text-red-600 dark:text-rose-400" />
              )}
              <span>{testResult.message}</span>
            </div>
            {testResult.ok && (
              <div className="grid grid-cols-3 gap-3 pt-2 border-t border-emerald-200/70 font-mono text-[11px]">
                <div>
                  <span className="text-slate-500 dark:text-slate-400 block font-sans">Business Number</span>
                  <span className="font-semibold">{testResult.displayPhoneNumber}</span>
                </div>
                <div>
                  <span className="text-slate-500 dark:text-slate-400 block font-sans">Status</span>
                  <span className="font-semibold">{testResult.status}</span>
                </div>
                <div>
                  <span className="text-slate-500 dark:text-slate-400 block font-sans">Quality Rating</span>
                  <span className="font-semibold text-emerald-700 dark:text-emerald-300">{testResult.qualityRating}</span>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Live Message & Call Troubleshooter */}
        <div className="pt-5 border-t border-[#E6EDF6] dark:border-slate-800/80 space-y-3">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2.5">
              <span className="nav-icon-pod text-sky-600 dark:text-sky-400">
                <Stethoscope className="w-4 h-4" />
              </span>
              <div>
                <h3 className="text-xs font-bold text-slate-900 dark:text-slate-100">
                  Live WhatsApp Message Troubleshooter
                </h3>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Checks Meta credentials, recipient format, approved templates, webhook reachability, and sends a real test template.
                </p>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={diagPhone}
              onChange={(e) => setDiagPhone(e.target.value)}
              placeholder="919266424088"
              className="input-3d flex-1 min-w-[160px] px-3 py-2 text-xs font-mono rounded-xl"
            />
            <button
              type="button"
              disabled={diagRunning}
              onClick={() => void handleRunDiagnostics(false)}
              className="btn-4d-white inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-sky-700 dark:text-sky-300 rounded-xl cursor-pointer disabled:opacity-50 whitespace-nowrap"
            >
              <Stethoscope className="w-3.5 h-3.5" />
              {diagRunning ? 'Checking...' : 'Check Setup'}
            </button>
            <button
              type="button"
              disabled={diagRunning || !diagPhone.trim()}
              onClick={() => void handleRunDiagnostics(true)}
              className="btn-4d-primary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-xl cursor-pointer disabled:opacity-50 whitespace-nowrap"
            >
              <Send className="w-3.5 h-3.5" />
              {diagRunning ? 'Testing...' : 'Send Live Test Template'}
            </button>
          </div>

          {diagResult && (
            <div className="space-y-2 pt-1">
              {diagResult.checks.map((chk) => (
                <div
                  key={chk.id}
                  className={`p-3 rounded-xl border text-xs space-y-1 ${
                    chk.status === 'pass'
                      ? 'bg-emerald-50/70 dark:bg-emerald-950/45 border-emerald-200 dark:border-emerald-500/35 text-emerald-950 dark:text-emerald-100'
                      : chk.status === 'warn'
                      ? 'bg-amber-50/80 border-amber-200 dark:border-amber-500/40 text-amber-950 dark:text-amber-100'
                      : 'bg-red-50 dark:bg-rose-950/45 border-red-200 dark:border-rose-500/40 text-red-950 dark:text-rose-100'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 font-semibold">
                    <span>{chk.title}</span>
                    <span className="font-mono text-[10px] uppercase">
                      {chk.status === 'pass' ? 'OK' : chk.status === 'warn' ? 'CHECK' : 'BLOCKED'}
                    </span>
                  </div>
                  <p className="text-[11px] leading-relaxed">{chk.detail}</p>
                  {chk.fix && (
                    <p className="text-[11px] font-semibold pt-1 border-t border-current/15 leading-relaxed">
                      {chk.fix}
                    </p>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </form>

      {/* WhatsApp Business Profile Manager (Meta Graph API Live Sync) */}
      <section className="card-3d rounded-2xl p-6 space-y-4">
        <div className="flex items-start justify-between gap-3 border-b border-[#E6EDF6] dark:border-slate-800/80 pb-3.5">
          <div className="flex items-center gap-2.5">
            <span className="nav-icon-pod text-sky-600 dark:text-sky-400">
              <Building2 className="w-4 h-4" />
            </span>
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                WhatsApp Business Profile (Meta Live)
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Edit your public WhatsApp Business bio, description, address, email, and website directly from VoxCloud.
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={profileLoading}
            onClick={() => void loadBusinessProfile()}
            className="btn-4d-white inline-flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-semibold text-sky-700 dark:text-sky-300 rounded-xl cursor-pointer disabled:opacity-50 shrink-0"
          >
            <RefreshCw className={`w-3 h-3 ${profileLoading ? 'animate-spin' : ''}`} />
            {profileLoading ? 'Loading...' : 'Refresh from Meta'}
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">About (Short Bio)</label>
              <span className="text-[10px] font-mono text-slate-400 dark:text-slate-500">
                {profileForm.about.length}/139
              </span>
            </div>
            <input
              type="text"
              maxLength={139}
              value={profileForm.about}
              onChange={(e) => setProfileForm((prev) => ({ ...prev, about: e.target.value }))}
              placeholder="Official WhatsApp Support & Sales Desk"
              className="input-3d w-full px-3 py-2 text-xs rounded-xl"
            />
          </div>

          <div className="space-y-1">
            <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">Industry Category</label>
            <select
              value={profileForm.vertical || 'OTHER'}
              onChange={(e) => setProfileForm((prev) => ({ ...prev, vertical: e.target.value }))}
              className="input-3d w-full px-3 py-2 text-xs rounded-xl"
            >
              <option value="OTHER">Other</option>
              <option value="RETAIL">Shopping &amp; Retail</option>
              <option value="APPAREL">Clothing &amp; Apparel</option>
              <option value="AUTO">Automotive</option>
              <option value="BEAUTY">Beauty, Spa &amp; Salon</option>
              <option value="EDU">Education</option>
              <option value="ENTERTAIN">Entertainment</option>
              <option value="FINANCE">Finance</option>
              <option value="GROCERY">Grocery</option>
              <option value="HOTEL">Hotel &amp; Lodging</option>
              <option value="HEALTH">Medical &amp; Health</option>
              <option value="NONPROFIT">Non-profit</option>
              <option value="PROF_SERVICES">Professional Services</option>
              <option value="RESTAURANT">Restaurant</option>
              <option value="TRAVEL">Travel &amp; Transportation</option>
            </select>
          </div>
        </div>

        <div className="space-y-1">
          <div className="flex items-center justify-between">
            <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">Business Description</label>
            <span className="text-[10px] font-mono text-slate-400 dark:text-slate-500">
              {profileForm.description.length}/512
            </span>
          </div>
          <textarea
            rows={2}
            maxLength={512}
            value={profileForm.description}
            onChange={(e) => setProfileForm((prev) => ({ ...prev, description: e.target.value }))}
            placeholder="Describe your business, support hours, and services..."
            className="input-3d w-full px-3 py-2 text-xs rounded-xl resize-none"
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          <div className="space-y-1">
            <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">Business Email</label>
            <input
              type="email"
              value={profileForm.email}
              onChange={(e) => setProfileForm((prev) => ({ ...prev, email: e.target.value }))}
              placeholder="support@yourcompany.com"
              className="input-3d w-full px-3 py-2 text-xs rounded-xl"
            />
          </div>

          <div className="space-y-1">
            <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1">
              <Globe className="w-3 h-3 text-slate-400 dark:text-slate-500" />
              Website URL (https://)
            </label>
            <input
              type="url"
              value={websiteDraft}
              onChange={(e) => setWebsiteDraft(e.target.value)}
              placeholder="https://yourcompany.com"
              className="input-3d w-full px-3 py-2 text-xs font-mono rounded-xl"
            />
          </div>
        </div>

        <div className="space-y-1">
          <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">Business Address</label>
          <input
            type="text"
            maxLength={256}
            value={profileForm.address}
            onChange={(e) => setProfileForm((prev) => ({ ...prev, address: e.target.value }))}
            placeholder="Office address shown on your WhatsApp Business profile"
            className="input-3d w-full px-3 py-2 text-xs rounded-xl"
          />
        </div>

        <div className="flex items-center justify-end pt-2 border-t border-[#E6EDF6] dark:border-slate-800/80">
          <button
            type="button"
            disabled={profileSaving}
            onClick={() => void handleSaveBusinessProfile()}
            className="btn-4d-primary inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-xl cursor-pointer disabled:opacity-50"
          >
            <Save className="w-3.5 h-3.5" />
            {profileSaving ? 'Updating Meta Profile...' : 'Save Business Profile to Meta'}
          </button>
        </div>
      </section>

      {/* WhatsApp Business Calling Settings & Toggle (Meta Graph API Live Sync) */}
      <section className="card-3d rounded-2xl p-6 space-y-4">
        <div className="flex items-start justify-between gap-3 border-b border-[#E6EDF6] dark:border-slate-800/80 pb-3.5">
          <div className="flex items-center gap-2.5">
            <span className="nav-icon-pod text-sky-600 dark:text-sky-400">
              <PhoneCall className="w-4 h-4" />
            </span>
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                WhatsApp Business Calling (Meta Live)
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Enable or check Meta WhatsApp Business Calling settings for incoming and outbound WebRTC voice calls.
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={callingLoading}
            onClick={() => void loadCallingStatus()}
            className="btn-4d-white inline-flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-semibold text-sky-700 dark:text-sky-300 rounded-xl cursor-pointer disabled:opacity-50 shrink-0"
          >
            <RefreshCw className={`w-3 h-3 ${callingLoading ? 'animate-spin' : ''}`} />
            {callingLoading ? 'Checking...' : 'Check Meta Calling'}
          </button>
        </div>

        {callingStatus && (
          <div
            className={`p-4 rounded-xl border text-xs space-y-2 ${
              callingStatus.callingStatus === 'ENABLED' || callingStatus.callingStatus === 'SIMULATOR_ENABLED'
                ? 'bg-emerald-50/70 dark:bg-emerald-950/45 border-emerald-200 dark:border-emerald-500/35 text-emerald-950 dark:text-emerald-100'
                : 'well-3d text-slate-700 dark:text-slate-300'
            }`}
          >
            <div className="flex items-center justify-between gap-2 flex-wrap font-semibold">
              <span className="flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                Status: {callingStatus.callingStatus}
              </span>
              <span className="font-mono text-[11px]">
                Icon: {callingStatus.callIconVisibility || 'DEFAULT'} · Permission: {callingStatus.callbackPermissionStatus || 'ENABLED'}
              </span>
            </div>
            <p className="text-[11px] leading-relaxed">{callingStatus.message}</p>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[#E6EDF6] dark:border-slate-800/80">
          <p className="text-[11px] text-slate-500 dark:text-slate-400 max-w-sm">
            To make and receive WhatsApp voice calls in VoxCloud, Meta Calling must be enabled on your Phone Number ID.
          </p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={callingToggling}
              onClick={() => void handleToggleCalling(true)}
              className="btn-4d-emerald inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-xl cursor-pointer disabled:opacity-50"
            >
              <PhoneCall className="w-3.5 h-3.5" />
              {callingToggling ? 'Enabling...' : 'Enable Meta Calling'}
            </button>
            <button
              type="button"
              disabled={callingToggling}
              onClick={() => void handleToggleCalling(false)}
              className="btn-4d-danger inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-xl cursor-pointer disabled:opacity-50"
            >
              Disable Calling
            </button>
          </div>
        </div>
      </section>
      </div>

      {/* Right: Webhook URL & Meta Developer Console Setup Guide */}
      <aside className="lg:col-span-5 card-3d rounded-2xl p-6 space-y-5">
        <div>
          <div className="flex items-center gap-2.5 mb-1">
            <span className="nav-icon-pod text-sky-600 dark:text-sky-400">
              <ShieldCheck className="w-4 h-4" />
            </span>
            <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">Webhook &amp; 24x7 Deployment Guide</h3>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Configure your Meta App Dashboard to stream real-time WhatsApp messages, delivery ticks,
            and template approval updates directly to this server.
          </p>
        </div>

        <div className="well-3d p-3.5 rounded-xl space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-400">
              Meta Webhook Callback URL
            </span>
            <button
              type="button"
              onClick={() => void handleCopyWebhook()}
              className="btn-4d-white inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-sky-700 dark:text-sky-300 rounded-lg cursor-pointer"
            >
              <Copy className="w-3 h-3" />
              Copy URL
            </button>
          </div>
          <p className="text-xs font-mono text-slate-900 dark:text-slate-100 break-all">
            {serverStatus?.webhookUrl || `${window.location.origin}/webhook`}
          </p>
        </div>

        <ol className="space-y-3 text-xs text-slate-600 dark:text-slate-400 list-decimal pl-4 leading-relaxed">
          <li>
            In <strong className="text-slate-900 dark:text-slate-100">Meta Business Settings → System Users</strong>,
            create an Admin System User, assign your WABA asset, and generate a Permanent Token with{' '}
            <span className="font-mono text-slate-800 dark:text-slate-200">whatsapp_business_messaging</span> and{' '}
            <span className="font-mono text-slate-800 dark:text-slate-200">whatsapp_business_management</span> scopes.
          </li>
          <li>
            In <strong className="text-slate-900 dark:text-slate-100">Meta App Dashboard → WhatsApp → Configuration</strong>,
            paste the Callback URL above and matching Verify Token, then click{' '}
            <strong className="text-slate-900 dark:text-slate-100">Verify and Save</strong>.
          </li>
          <li>
            Subscribe to <span className="font-mono text-slate-800 dark:text-slate-200">messages</span>,{' '}
            <span className="font-mono text-slate-800 dark:text-slate-200">calls</span>, and{' '}
            <span className="font-mono text-slate-800 dark:text-slate-200">message_template_status_update</span> webhook
            fields so incoming WhatsApp chats, voice calls, delivery ticks, and template approvals
            stream immediately into VoxCloud.
          </li>
          <li>
            For 24x7 production hosting on <strong className="text-slate-900 dark:text-slate-100">Cloud Run</strong>,{' '}
            <strong className="text-slate-900 dark:text-slate-100">Railway</strong>, or{' '}
            <strong className="text-slate-900 dark:text-slate-100">Render</strong>, copy the keys from{' '}
            <span className="font-mono text-slate-800 dark:text-slate-200">.env.example</span> into your host
            environment variables—environment values automatically hydrate on boot.
          </li>
        </ol>

        {/* Dual-Database Sync (Enterprise Firestore + Firebase Realtime Database) */}
        <div className="card-3d-lift p-4 rounded-2xl space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Database className="w-4 h-4 text-sky-600 dark:text-sky-400" />
              <span className="text-xs font-bold text-slate-900 dark:text-slate-100">
                Dual-Database Live Sync
              </span>
            </div>
            <span
              className={`text-[11px] font-mono font-semibold ${
                rtdbSyncState === 'connected'
                  ? 'text-emerald-700 dark:text-emerald-300'
                  : rtdbSyncState === 'permission_denied' || rtdbSyncState === 'error'
                  ? 'text-amber-700 dark:text-amber-400'
                  : 'text-sky-700 dark:text-sky-300'
              }`}
            >
              {rtdbSyncState === 'connected'
                ? 'FIRESTORE + RTDB SYNCED'
                : rtdbSyncState === 'permission_denied'
                ? 'RTDB RULES NEEDED'
                : rtdbSyncState === 'error'
                ? 'RTDB FALLBACK'
                : 'CONNECTING RTDB'}
            </span>
          </div>
          <div className="space-y-1 text-[11px] text-slate-600 dark:text-slate-400 font-mono">
            <div className="flex items-center justify-between gap-2">
              <span className="font-sans text-slate-500 dark:text-slate-400">Primary Store:</span>
              <span className="text-slate-800 dark:text-slate-200 truncate">Cloud Firestore (Active)</span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="font-sans text-slate-500 dark:text-slate-400">Realtime Mirror:</span>
              <span className="text-slate-800 dark:text-slate-200 truncate">{rtdbFirebaseConfig.projectId} RTDB</span>
            </div>
          </div>
          {rtdbSyncState === 'permission_denied' ? (
            <p className="text-[11px] text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/45 border border-amber-200 dark:border-amber-500/40 rounded-xl p-2.5 leading-relaxed">
              Firestore is active, but <span className="font-mono">{rtdbFirebaseConfig.projectId}</span>{' '}
              Realtime Database returned <span className="font-mono">PERMISSION_DENIED</span>. Allow
              read/write on the <span className="font-mono">/voxcloud</span> path in your Firebase
              Console Realtime Database Rules to enable cross-device mirroring.
            </p>
          ) : rtdbSyncState === 'error' && rtdbSyncError ? (
            <p className="text-[11px] text-amber-800 dark:text-amber-300 leading-relaxed">{rtdbSyncError}</p>
          ) : (
            <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
              Chats, contacts, templates, IVR flows, agent presence, and inbound webhook queue sync
              across Firestore and <span className="font-mono">{rtdbFirebaseConfig.projectId}</span>{' '}
              RTDB with zero secrets stored in client databases.
            </p>
          )}
        </div>

        {/* Live Webhook Diagnostics Feed */}
        <div className="well-3d p-4 rounded-2xl space-y-2.5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Activity className="w-4 h-4 text-sky-600 dark:text-sky-400" />
              <span className="text-xs font-bold text-slate-900 dark:text-slate-100">Live Webhook Diagnostics</span>
            </div>
            <button
              type="button"
              onClick={() => void loadDiagnostics()}
              className="btn-4d-white inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-sky-700 dark:text-sky-300 rounded-lg cursor-pointer"
            >
              <RefreshCw className="w-3 h-3" />
              Refresh
            </button>
          </div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 font-mono">
            Active agent WebSockets: {webhookLog.connectedAgentSockets} · Recent HTTP /webhook hits:{' '}
            {webhookLog.logs.length}
          </p>
          {webhookLog.logs.length === 0 ? (
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              No live Meta webhook hits received yet. Verify your public Callback URL and subscribe
              to <span className="font-mono">messages</span>, <span className="font-mono">calls</span>, and{' '}
              <span className="font-mono">message_template_status_update</span> in Meta Developer Portal.
            </p>
          ) : (
            <div className="divide-y divide-[#E2EBF5] max-h-40 overflow-y-auto">
              {webhookLog.logs.slice(0, 8).map((entry) => (
                <div key={entry.id} className="py-1.5 text-[11px]">
                  <div className="flex items-center justify-between gap-2 font-mono">
                    <span
                      className={
                        entry.statusCode >= 400
                          ? 'text-red-600 dark:text-rose-400 font-semibold'
                          : entry.signatureStatus === 'FILTERED'
                          ? 'text-amber-700 dark:text-amber-400 font-semibold'
                          : 'text-emerald-700 dark:text-emerald-300 font-semibold'
                      }
                    >
                      {entry.method} {entry.statusCode} · {entry.field} ({entry.signatureStatus})
                    </span>
                    <span className="text-slate-400 dark:text-slate-500 shrink-0">
                      {new Date(entry.timestamp).toLocaleTimeString()}
                    </span>
                  </div>
                  {entry.phoneNumberId && (
                    <p className="text-[10px] font-mono text-sky-700 dark:text-sky-300 mt-0.5">
                      Phone Number ID: {entry.phoneNumberId}
                    </p>
                  )}
                  <p className="text-slate-600 dark:text-slate-400 mt-0.5">{entry.summary}</p>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="pt-3 border-t border-[#E2EBF5] dark:border-slate-800/80 flex items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400">
          <KeyRound className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400 shrink-0" />
          <span>
            Credential source:{' '}
            <strong className="font-mono text-slate-700 dark:text-slate-300">
              {serverStatus?.source || 'unconfigured'}
            </strong>
          </span>
        </div>
      </aside>
      </div>
    </div>
  );
};
