import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  Check,
  ChevronDown,
  Eye,
  EyeOff,
  Loader2,
  Pencil,
  Phone,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import type { MetaServerStatus, WhatsAppAccountSummary } from '../types';

interface AccountFormModalProps {
  open: boolean;
  editingAccount: WhatsAppAccountSummary | null;
  onClose: () => void;
  onSaved: (payload: {
    accounts: WhatsAppAccountSummary[];
    activeAccountId: string | null;
    status: MetaServerStatus;
  }) => void;
  onToast: (message: string, tone?: 'info' | 'success' | 'error') => void;
}

export const WhatsAppAccountFormModal: React.FC<AccountFormModalProps> = ({
  open,
  editingAccount,
  onClose,
  onSaved,
  onToast,
}) => {
  const [label, setLabel] = useState('');
  const [phoneNumberId, setPhoneNumberId] = useState('');
  const [wabaId, setWabaId] = useState('');
  const [accessToken, setAccessToken] = useState('');
  const [webhookVerifyToken, setWebhookVerifyToken] = useState('voxcloud_verify_token');
  const [appSecret, setAppSecret] = useState('');
  const [graphApiVersion, setGraphApiVersion] = useState('v21.0');
  const [setActiveNow, setSetActiveNow] = useState(true);

  const [showToken, setShowToken] = useState(false);
  const [showSecret, setShowSecret] = useState(false);
  const [loadingReveal, setLoadingReveal] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setShowToken(false);
    setShowSecret(false);
    if (!editingAccount) {
      setLabel('');
      setPhoneNumberId('');
      setWabaId('');
      setAccessToken('');
      setWebhookVerifyToken('voxcloud_verify_token');
      setAppSecret('');
      setGraphApiVersion('v21.0');
      setSetActiveNow(true);
      return;
    }

    setLabel(editingAccount.label || '');
    setPhoneNumberId(editingAccount.phoneNumberId || '');
    setWabaId(editingAccount.wabaId || '');
    setGraphApiVersion(editingAccount.graphApiVersion || 'v21.0');
    setAccessToken('');
    setWebhookVerifyToken('');
    setAppSecret('');

    let cancelled = false;
    setLoadingReveal(true);
    void apiFetch<{
      ok: boolean;
      credentials?: {
        label: string;
        phoneNumberId: string;
        wabaId: string;
        accessToken: string;
        webhookVerifyToken: string;
        appSecret: string;
        graphApiVersion: string;
      };
    }>(`/api/meta/accounts/${encodeURIComponent(editingAccount.id)}/reveal`, {
      method: 'POST',
    })
      .then((res) => {
        if (cancelled || !res.credentials) return;
        setLabel(res.credentials.label || editingAccount.label);
        setPhoneNumberId(res.credentials.phoneNumberId || '');
        setWabaId(res.credentials.wabaId || '');
        setAccessToken(res.credentials.accessToken || '');
        setWebhookVerifyToken(res.credentials.webhookVerifyToken || 'voxcloud_verify_token');
        setAppSecret(res.credentials.appSecret || '');
        setGraphApiVersion(res.credentials.graphApiVersion || 'v21.0');
      })
      .catch(() => {
        // Keep partial summary values
      })
      .finally(() => {
        if (!cancelled) setLoadingReveal(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, editingAccount]);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      if (editingAccount) {
        const res = await apiFetch<{
          ok: boolean;
          account: WhatsAppAccountSummary;
          testResult?: { ok: boolean; message?: string } | null;
          accounts: WhatsAppAccountSummary[];
          activeAccountId: string | null;
          status: MetaServerStatus;
        }>(`/api/meta/accounts/${encodeURIComponent(editingAccount.id)}`, {
          method: 'PATCH',
          body: JSON.stringify({
            label: label.trim(),
            phoneNumberId: phoneNumberId.trim(),
            wabaId: wabaId.trim(),
            ...(accessToken.trim() ? { accessToken: accessToken.trim() } : {}),
            ...(webhookVerifyToken.trim() ? { webhookVerifyToken: webhookVerifyToken.trim() } : {}),
            appSecret: appSecret.trim(),
            graphApiVersion: graphApiVersion.trim() || 'v21.0',
          }),
        });
        onSaved({
          accounts: res.accounts,
          activeAccountId: res.activeAccountId,
          status: res.status,
        });
        if (res.testResult && !res.testResult.ok) {
          onToast(
            `Updated "${res.account.label}", but Meta verification warned: ${res.testResult.message || 'Check credentials'}`,
            'info'
          );
        } else {
          onToast(`Updated WhatsApp account "${res.account.label}" in real time.`, 'success');
        }
      } else {
        const res = await apiFetch<{
          ok: boolean;
          account: WhatsAppAccountSummary;
          testResult?: { ok: boolean; message?: string } | null;
          accounts: WhatsAppAccountSummary[];
          activeAccountId: string | null;
          status: MetaServerStatus;
        }>('/api/meta/accounts', {
          method: 'POST',
          body: JSON.stringify({
            label: label.trim(),
            phoneNumberId: phoneNumberId.trim(),
            wabaId: wabaId.trim(),
            accessToken: accessToken.trim(),
            webhookVerifyToken: webhookVerifyToken.trim() || 'voxcloud_verify_token',
            appSecret: appSecret.trim(),
            graphApiVersion: graphApiVersion.trim() || 'v21.0',
            setActive: setActiveNow,
          }),
        });
        onSaved({
          accounts: res.accounts,
          activeAccountId: res.activeAccountId,
          status: res.status,
        });
        if (res.testResult && !res.testResult.ok) {
          onToast(
            `Added "${res.account.label}", but Meta check returned: ${res.testResult.message || 'Verify token & Phone Number ID'}`,
            'info'
          );
        } else {
          onToast(
            `Connected "${res.account.label}" (${res.account.displayPhoneNumber || res.account.phoneNumberId})${
              setActiveNow ? ' & switched active.' : '.'
            }`,
            'success'
          );
        }
      }
      onClose();
    } catch (err) {
      onToast(
        err instanceof Error ? err.message : 'Unable to save WhatsApp account',
        'error'
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-lg modal-3d rounded-2xl overflow-hidden animate-modal-pop">
        <div className="px-5 py-4 bg-gradient-to-r from-emerald-50/80 via-sky-50/70 to-white dark:to-[#11192A] border-b border-[#E2EBF6] dark:border-slate-800/80 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="w-9 h-9 rounded-xl bg-gradient-to-b from-emerald-500 to-emerald-600 text-white flex items-center justify-center shrink-0 shadow-sm">
              <Phone className="w-4 h-4" />
            </span>
            <div className="min-w-0">
              <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 truncate">
                {editingAccount ? `Edit "${editingAccount.label}"` : 'Add WhatsApp Business Account'}
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                Connect an Official Meta WhatsApp Cloud API number &amp; switch in real time
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="btn-4d-icon p-2 rounded-xl text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer"
            aria-label="Close modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="p-5 space-y-3.5 max-h-[80vh] overflow-y-auto">
          {loadingReveal && (
            <div className="px-3 py-2 rounded-xl bg-sky-50 dark:bg-sky-950/45 border border-sky-100 dark:border-sky-500/30 text-xs text-sky-700 dark:text-sky-300 flex items-center gap-2">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              Loading saved credentials...
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Account Name / Label *
              </label>
              <input
                type="text"
                required
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="e.g., Sales Desk, Support #2"
                className="input-3d w-full px-3 py-2 text-xs rounded-xl"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Graph API Version
              </label>
              <select
                value={graphApiVersion}
                onChange={(e) => setGraphApiVersion(e.target.value)}
                className="input-3d w-full px-3 py-2 text-xs rounded-xl"
              >
                <option value="v22.0">v22.0 (Latest)</option>
                <option value="v21.0">v21.0 (Recommended)</option>
                <option value="v20.0">v20.0</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Phone Number ID *
              </label>
              <input
                type="text"
                required
                value={phoneNumberId}
                onChange={(e) => setPhoneNumberId(e.target.value)}
                placeholder="e.g., 589210482910421"
                className="input-3d w-full px-3 py-2 text-xs font-mono rounded-xl"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                WABA ID (Business Account ID)
              </label>
              <input
                type="text"
                value={wabaId}
                onChange={(e) => setWabaId(e.target.value)}
                placeholder="e.g., 102938475610293"
                className="input-3d w-full px-3 py-2 text-xs font-mono rounded-xl"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
              Permanent Access Token {editingAccount ? '(leave blank to keep existing)' : '*'}
            </label>
            <div className="relative">
              <input
                type={showToken ? 'text' : 'password'}
                required={!editingAccount}
                value={accessToken}
                onChange={(e) => setAccessToken(e.target.value)}
                placeholder="EAA..."
                className="input-3d w-full px-3 py-2 pr-9 text-xs font-mono rounded-xl"
              />
              <button
                type="button"
                onClick={() => setShowToken((v) => !v)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 dark:text-slate-500 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                tabIndex={-1}
                aria-label={showToken ? 'Hide token' : 'Show token'}
              >
                {showToken ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Webhook Verify Token
              </label>
              <input
                type="text"
                value={webhookVerifyToken}
                onChange={(e) => setWebhookVerifyToken(e.target.value)}
                placeholder="voxcloud_verify_token"
                className="input-3d w-full px-3 py-2 text-xs font-mono rounded-xl"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Meta App Secret (Optional)
              </label>
              <div className="relative">
                <input
                  type={showSecret ? 'text' : 'password'}
                  value={appSecret}
                  onChange={(e) => setAppSecret(e.target.value)}
                  placeholder="Optional HMAC secret"
                  className="input-3d w-full px-3 py-2 pr-9 text-xs font-mono rounded-xl"
                />
                <button
                  type="button"
                  onClick={() => setShowSecret((v) => !v)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 dark:text-slate-500 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                  tabIndex={-1}
                  aria-label={showSecret ? 'Hide secret' : 'Show secret'}
                >
                  {showSecret ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                </button>
              </div>
            </div>
          </div>

          {!editingAccount && (
            <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 pt-1 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={setActiveNow}
                onChange={(e) => setSetActiveNow(e.target.checked)}
                className="rounded border-slate-300 dark:border-slate-700 text-emerald-600 dark:text-emerald-400 focus:ring-emerald-500"
              />
              <span>Switch to this WhatsApp account immediately after adding</span>
            </label>
          )}

          <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-[#E6EDF6] dark:border-slate-800/80">
            <button
              type="button"
              onClick={onClose}
              className="btn-4d-white px-4 py-2 text-xs font-semibold text-slate-700 dark:text-slate-300 rounded-xl cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving || loadingReveal}
              className="btn-4d-emerald inline-flex items-center gap-1.5 px-5 py-2 text-xs font-semibold rounded-xl cursor-pointer disabled:opacity-60"
            >
              {saving ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <ShieldCheck className="w-3.5 h-3.5" />
              )}
              {saving
                ? 'Connecting...'
                : editingAccount
                ? 'Save Changes'
                : 'Add & Connect WhatsApp'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

interface WhatsAppAccountSwitcherProps {
  accounts: WhatsAppAccountSummary[];
  activeAccountId: string | null;
  serverStatus: MetaServerStatus | null;
  isAdmin: boolean;
  onAccountsSynced: (payload: {
    accounts: WhatsAppAccountSummary[];
    activeAccountId: string | null;
    status: MetaServerStatus;
  }) => void;
  onSwitchCompleted?: (account: WhatsAppAccountSummary) => void;
  onOpenSettings?: () => void;
  onToast: (message: string, tone?: 'info' | 'success' | 'error') => void;
}

export const WhatsAppAccountSwitcher: React.FC<WhatsAppAccountSwitcherProps> = ({
  accounts,
  activeAccountId,
  serverStatus,
  isAdmin,
  onAccountsSynced,
  onSwitchCompleted,
  onOpenSettings,
  onToast,
}) => {
  const [open, setOpen] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [editingAccount, setEditingAccount] = useState<WhatsAppAccountSummary | null>(null);
  const [switchingId, setSwitchingId] = useState<string | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const handleClickOutside = (evt: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(evt.target as Node)) {
        setOpen(false);
      }
    };
    const handleEsc = (evt: KeyboardEvent) => {
      if (evt.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [open]);

  const activeAccount =
    accounts.find((a) => a.id === activeAccountId) ||
    accounts.find((a) => a.isActive) ||
    null;

  const isLive = serverStatus?.mode === 'live' || Boolean(activeAccount?.hasAccessToken);
  const triggerTitle =
    activeAccount?.label ||
    serverStatus?.activeAccountLabel ||
    serverStatus?.verifiedName ||
    (isLive ? 'Primary WhatsApp' : 'Sandbox Mode');
  const triggerSubtitle =
    activeAccount?.displayPhoneNumber ||
    serverStatus?.displayPhoneNumber ||
    activeAccount?.phoneNumberId ||
    (isLive ? 'Live Cloud API' : 'Add Account');

  const handleSwitch = async (account: WhatsAppAccountSummary): Promise<void> => {
    if (!isAdmin || switchingId || account.isActive) return;
    setSwitchingId(account.id);
    try {
      const res = await apiFetch<{
        ok: boolean;
        account: WhatsAppAccountSummary;
        accounts: WhatsAppAccountSummary[];
        activeAccountId: string | null;
        status: MetaServerStatus;
      }>(`/api/meta/accounts/${encodeURIComponent(account.id)}/switch`, {
        method: 'POST',
      });
      onAccountsSynced({
        accounts: res.accounts,
        activeAccountId: res.activeAccountId,
        status: res.status,
      });
      onSwitchCompleted?.(res.account || account);
      onToast(
        `Switched live WhatsApp to "${account.label}" (${account.displayPhoneNumber || account.phoneNumberId}).`,
        'success'
      );
      setOpen(false);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to switch WhatsApp account', 'error');
    } finally {
      setSwitchingId(null);
    }
  };

  const handleTest = async (account: WhatsAppAccountSummary): Promise<void> => {
    if (!isAdmin || testingId) return;
    setTestingId(account.id);
    try {
      const res = await apiFetch<{
        ok: boolean;
        result?: { ok: boolean; message: string };
        accounts: WhatsAppAccountSummary[];
        activeAccountId: string | null;
        status: MetaServerStatus;
      }>(`/api/meta/accounts/${encodeURIComponent(account.id)}/test`, {
        method: 'POST',
      });
      onAccountsSynced({
        accounts: res.accounts,
        activeAccountId: res.activeAccountId,
        status: res.status,
      });
      onToast(
        res.result?.message || (res.ok ? `${account.label} is connected.` : 'Connection test failed.'),
        res.ok ? 'success' : 'error'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Connection test failed', 'error');
    } finally {
      setTestingId(null);
    }
  };

  const handleDelete = async (account: WhatsAppAccountSummary): Promise<void> => {
    if (!isAdmin || deletingId) return;
    setDeletingId(account.id);
    try {
      const res = await apiFetch<{
        ok: boolean;
        accounts: WhatsAppAccountSummary[];
        activeAccountId: string | null;
        status: MetaServerStatus;
      }>(`/api/meta/accounts/${encodeURIComponent(account.id)}`, {
        method: 'DELETE',
      });
      onAccountsSynced({
        accounts: res.accounts,
        activeAccountId: res.activeAccountId,
        status: res.status,
      });
      onToast(`Removed WhatsApp account "${account.label}".`, 'info');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to remove account', 'error');
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className={`flex items-center gap-2 px-2.5 sm:px-3 py-1.5 rounded-xl border text-left transition-all cursor-pointer ${
          isLive
            ? 'bg-emerald-50/90 hover:bg-emerald-100/80 border-emerald-200 dark:border-emerald-500/35 text-emerald-900 dark:text-emerald-200 shadow-[0_1px_2px_rgba(16,185,129,0.12)]'
            : 'bg-white dark:bg-[#11192A] hover:bg-slate-50 dark:hover:bg-slate-800/60 border-[#D8E3F2] text-slate-700 dark:text-slate-300 shadow-xs'
        }`}
        title="Switch or Manage Multiple WhatsApp Accounts"
      >
        <span
          className={`w-2 h-2 rounded-full shrink-0 ${
            isLive ? 'bg-emerald-500 animate-pulse' : 'bg-amber-400'
          }`}
        />
        <ArrowLeftRight className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-300 shrink-0" />
        <div className="min-w-0 max-w-[110px] sm:max-w-[175px] leading-tight">
          <p className="text-[11px] font-bold truncate">{triggerTitle}</p>
          <p className="text-[10px] font-mono text-slate-500 dark:text-slate-400 truncate hidden sm:block">
            {triggerSubtitle}
          </p>
        </div>
        {accounts.length > 0 && (
          <span className="px-1.5 py-0.5 rounded-md bg-white/90 dark:bg-[#11192A]/90 border border-emerald-200/80 text-[10px] font-mono font-bold text-emerald-700 dark:text-emerald-300 shrink-0">
            {accounts.length}
          </span>
        )}
        <ChevronDown
          className={`w-3.5 h-3.5 text-slate-500 shrink-0 transition-transform ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>

      {open && (
        <div className="fixed sm:absolute right-3 sm:right-0 left-3 sm:left-auto top-16 sm:top-full sm:mt-2 sm:w-[370px] z-40 modal-3d rounded-2xl overflow-hidden animate-modal-pop">
          <div className="px-4 py-3 bg-gradient-to-r from-emerald-50/80 via-sky-50/70 to-white dark:to-[#11192A] border-b border-[#E2EBF6] dark:border-slate-800/80 flex items-center justify-between gap-2">
            <div>
              <h4 className="text-xs font-bold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                <ArrowLeftRight className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                Switch WhatsApp Accounts
              </h4>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                {accounts.length} {accounts.length === 1 ? 'number' : 'numbers'} · Live real-time sync
              </p>
            </div>
            {isAdmin && (
              <button
                type="button"
                onClick={() => {
                  setEditingAccount(null);
                  setModalOpen(true);
                  setOpen(false);
                }}
                className="btn-4d-emerald inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-[11px] font-semibold cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                Add WhatsApp
              </button>
            )}
          </div>

          <div className="max-h-[340px] overflow-y-auto p-2.5 space-y-2 bg-[#FAFBFD] dark:bg-[#0B1222]">
            {accounts.length === 0 ? (
              <div className="p-5 text-center space-y-2.5 bg-white dark:bg-[#11192A] rounded-xl border border-dashed border-slate-200 dark:border-slate-800">
                <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                  No WhatsApp Business numbers added yet
                </p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Add one or multiple Official Meta WhatsApp Cloud API accounts and switch between
                  them in real time.
                </p>
                {isAdmin && (
                  <button
                    type="button"
                    onClick={() => {
                      setEditingAccount(null);
                      setModalOpen(true);
                      setOpen(false);
                    }}
                    className="btn-4d-primary inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Add First WhatsApp Account
                  </button>
                )}
              </div>
            ) : (
              accounts.map((acct) => {
                const isSwitching = switchingId === acct.id;
                const isTesting = testingId === acct.id;
                const isDeleting = deletingId === acct.id;
                return (
                  <div
                    key={acct.id}
                    className={`rounded-xl p-3 border transition-all ${
                      acct.isActive
                        ? 'bg-emerald-50/70 dark:bg-emerald-950/45 border-emerald-300 dark:border-emerald-500/45 shadow-xs'
                        : 'bg-white dark:bg-[#11192A] border-[#E2EBF6] dark:border-slate-800/80 hover:border-sky-300 dark:hover:border-sky-500/50'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-xs font-bold text-slate-900 dark:text-slate-100 truncate">
                            {acct.label}
                          </span>
                          {acct.isActive && (
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-emerald-600 text-white text-[10px] font-bold">
                              <Check className="w-2.5 h-2.5" />
                              ACTIVE
                            </span>
                          )}
                          {acct.qualityRating && acct.qualityRating !== 'UNKNOWN' && (
                            <span
                              className={`px-1.5 py-0.5 rounded-md text-[10px] font-mono font-bold ${
                                acct.qualityRating === 'GREEN'
                                  ? 'bg-emerald-100 dark:bg-emerald-900/50 text-emerald-700 dark:text-emerald-300'
                                  : acct.qualityRating === 'YELLOW'
                                  ? 'bg-amber-100 dark:bg-amber-900/50 text-amber-700 dark:text-amber-400'
                                  : 'bg-red-100 dark:bg-rose-950/60 text-red-700 dark:text-rose-300'
                              }`}
                            >
                              {acct.qualityRating}
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] font-mono text-slate-600 dark:text-slate-400 truncate mt-0.5">
                          {acct.displayPhoneNumber || `Phone ID: ${acct.phoneNumberId}`}
                        </p>
                        {acct.verifiedName && (
                          <p className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
                            {acct.verifiedName} · WABA {acct.wabaId || '—'}
                          </p>
                        )}
                      </div>

                      {isAdmin && !acct.isActive && (
                        <button
                          type="button"
                          disabled={Boolean(switchingId)}
                          onClick={() => void handleSwitch(acct)}
                          className="btn-4d-primary inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-semibold cursor-pointer shrink-0 disabled:opacity-50"
                        >
                          {isSwitching ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : (
                            <ArrowLeftRight className="w-3 h-3" />
                          )}
                          Switch
                        </button>
                      )}
                    </div>

                    {isAdmin && (
                      <div className="mt-2 pt-2 border-t border-slate-200/70 flex items-center justify-between gap-2">
                        <span className="text-[10px] font-mono text-slate-400 dark:text-slate-500 truncate">
                          ID: {acct.phoneNumberId}
                        </span>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            disabled={Boolean(testingId)}
                            onClick={() => void handleTest(acct)}
                            className="p-1.5 rounded-lg text-slate-500 dark:text-slate-400 hover:text-emerald-700 hover:bg-emerald-50 cursor-pointer disabled:opacity-50"
                            title="Test Meta Connection"
                          >
                            <RefreshCw
                              className={`w-3.5 h-3.5 ${isTesting ? 'animate-spin text-emerald-600 dark:text-emerald-400' : ''}`}
                            />
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingAccount(acct);
                              setModalOpen(true);
                              setOpen(false);
                            }}
                            className="p-1.5 rounded-lg text-slate-500 dark:text-slate-400 hover:text-sky-700 dark:hover:text-sky-300 hover:bg-sky-50 dark:hover:bg-sky-950/55 cursor-pointer"
                            title="Edit Account Credentials"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={Boolean(deletingId)}
                            onClick={() => void handleDelete(acct)}
                            className="p-1.5 rounded-lg text-slate-400 dark:text-slate-500 hover:text-red-600 dark:hover:text-rose-400 hover:bg-red-50 cursor-pointer disabled:opacity-50"
                            title="Remove Account"
                          >
                            {isDeleting ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Trash2 className="w-3.5 h-3.5" />
                            )}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>

          {isAdmin && onOpenSettings && (
            <div className="px-3 py-2.5 bg-white dark:bg-[#11192A] border-t border-[#E6EDF6] dark:border-slate-800/80 flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  onOpenSettings();
                }}
                className="text-[11px] font-semibold text-sky-700 dark:text-sky-300 hover:text-sky-900 cursor-pointer"
              >
                Open Full Meta API Settings →
              </button>
              <span className="text-[10px] font-mono text-slate-400 dark:text-slate-500">Multi-WABA Ready</span>
            </div>
          )}
        </div>
      )}

      <WhatsAppAccountFormModal
        open={modalOpen}
        editingAccount={editingAccount}
        onClose={() => {
          setModalOpen(false);
          setEditingAccount(null);
        }}
        onSaved={(payload) => {
          onAccountsSynced(payload);
          const nextActive = payload.accounts.find((a) => a.id === payload.activeAccountId);
          if (nextActive) {
            onSwitchCompleted?.(nextActive);
          }
        }}
        onToast={onToast}
      />
    </div>
  );
};
