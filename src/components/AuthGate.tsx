import React, { useEffect, useState } from 'react';
import { signInWithPopup, signOut } from 'firebase/auth';
import {
  PhoneCall,
  MessageSquare,
  ShieldCheck,
  ArrowRight,
  Smartphone,
  Lock,
  CheckCircle2,
  UserCheck,
  ArrowLeft,
  Eye,
  EyeOff,
} from 'lucide-react';
import {
  auth,
  BOOTSTRAPPED_ADMIN_EMAIL,
  googleProvider,
  isAllowedAdminEmail,
} from '../lib/firebase';
import { apiFetch, setEmployeeSessionToken } from '../lib/api';
import type { WorkspaceSessionUser } from '../types';

interface AuthGateProps {
  onEmployeeAuthenticated: (user: WorkspaceSessionUser, token: string) => void;
  unauthorizedLoginEmail?: string | null;
  onDismissUnauthorized?: () => void;
}

type AuthTab = 'google' | 'employee';
type EmployeeStep = 'phone' | 'create_password' | 'enter_password';

interface CheckPhoneResponse {
  ok: boolean;
  registered: boolean;
  hasPassword: boolean;
  displayName?: string;
  team?: string;
  role?: string;
  message?: string;
}

interface EmployeeAuthResponse {
  ok: boolean;
  token: string;
  user: WorkspaceSessionUser;
}

export const AuthGate: React.FC<AuthGateProps> = ({
  onEmployeeAuthenticated,
  unauthorizedLoginEmail,
  onDismissUnauthorized,
}) => {
  const [authTab, setAuthTab] = useState<AuthTab>('google');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);

  // Employee Phone + Password Login State
  const [step, setStep] = useState<EmployeeStep>('phone');
  const [phoneInput, setPhoneInput] = useState('');
  const [verifiedName, setVerifiedName] = useState('');
  const [verifiedTeam, setVerifiedTeam] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const [showPermissionModal, setShowPermissionModal] = useState(false);
  const [unauthorizedEmail, setUnauthorizedEmail] = useState('');

  useEffect(() => {
    if (!unauthorizedLoginEmail) return;
    setAuthTab('google');
    setUnauthorizedEmail(unauthorizedLoginEmail);
    setError(
      `Access denied: "${unauthorizedLoginEmail}" is not authorized to sign in. Only ${BOOTSTRAPPED_ADMIN_EMAIL} is allowed.`
    );
    setShowPermissionModal(true);
    setLoading(false);
  }, [unauthorizedLoginEmail]);

  const dismissUnauthorizedModal = (): void => {
    setShowPermissionModal(false);
    onDismissUnauthorized?.();
  };

  const handleGoogleSignIn = async (): Promise<void> => {
    setLoading(true);
    setError(null);
    setInfoMsg(null);
    setShowPermissionModal(false);
    onDismissUnauthorized?.();
    try {
      setEmployeeSessionToken(null);
      const res = await signInWithPopup(auth, googleProvider);
      const email = (res.user?.email || '').trim();
      if (!isAllowedAdminEmail(email)) {
        const blockedLabel = email || 'Unknown Google account';
        await signOut(auth).catch(() => undefined);
        setUnauthorizedEmail(blockedLabel);
        setError(
          `Access denied: "${blockedLabel}" is not authorized to sign in. Only ${BOOTSTRAPPED_ADMIN_EMAIL} is allowed.`
        );
        setShowPermissionModal(true);
        return;
      }
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Sign-in was cancelled or failed. Please try again.';
      setError(message);
    } finally {
      setLoading(false);
    }
  };

  const handleVerifyPhone = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    const cleaned = phoneInput.trim();
    if (!cleaned) {
      setError('Enter the phone number assigned by your Admin.');
      return;
    }
    setLoading(true);
    setError(null);
    setInfoMsg(null);
    try {
      const res = await apiFetch<CheckPhoneResponse>('/api/auth/employee/check-phone', {
        method: 'POST',
        body: JSON.stringify({ phone: cleaned }),
      });
      if (!res.registered) {
        setError(
          res.message ||
            'This phone number is not registered by your Admin yet. Contact your Admin to get access.'
        );
        return;
      }
      setVerifiedName(res.displayName || 'Team Member');
      setVerifiedTeam(res.team || 'Sales');
      setPassword('');
      setConfirmPassword('');
      if (res.hasPassword) {
        setStep('enter_password');
        setInfoMsg(`Phone matched for ${res.displayName}. Enter your password to sign in.`);
      } else {
        setStep('create_password');
        setInfoMsg(
          `Phone matched for ${res.displayName}! Create your password below to activate your account.`
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to verify phone number.');
    } finally {
      setLoading(false);
    }
  };

  const handleSetupPassword = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (password.length < 6) {
      setError('Password must be at least 6 characters long.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match. Please re-enter.');
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<EmployeeAuthResponse>('/api/auth/employee/setup-password', {
        method: 'POST',
        body: JSON.stringify({ phone: phoneInput.trim(), password }),
      });
      setEmployeeSessionToken(res.token);
      onEmployeeAuthenticated(res.user, res.token);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create password.');
    } finally {
      setLoading(false);
    }
  };

  const handleEmployeeLogin = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (!password) {
      setError('Enter your password.');
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<EmployeeAuthResponse>('/api/auth/employee/login', {
        method: 'POST',
        body: JSON.stringify({ phone: phoneInput.trim(), password }),
      });
      setEmployeeSessionToken(res.token);
      onEmployeeAuthenticated(res.user, res.token);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid phone number or password.');
    } finally {
      setLoading(false);
    }
  };

  const resetPhoneStep = (): void => {
    setStep('phone');
    setPassword('');
    setConfirmPassword('');
    setError(null);
    setInfoMsg(null);
  };

  return (
    <div className="min-h-screen bg-[#FAFBFD] dark:bg-[#0B1222] flex items-center justify-center p-6">
      <div className="max-w-4xl w-full modal-3d rounded-3xl overflow-hidden grid grid-cols-1 lg:grid-cols-12 animate-modal-pop">
        <div className="lg:col-span-7 p-10 bg-gradient-to-br from-white dark:from-[#162036] via-[#FCFDFE] dark:via-[#121C30] to-[#F4F8FD] dark:to-[#0C1324] border-b lg:border-b-0 lg:border-r border-[#E6EDF6] dark:border-slate-800/80 flex flex-col justify-between">
          <div>
            <div className="flex items-center gap-3 mb-10">
              <div className="w-10 h-10 rounded-xl brand-cube-3d text-white flex items-center justify-center font-bold text-base">
                V
              </div>
              <span className="text-xl font-bold tracking-tight text-slate-900 dark:text-slate-100">VoxCloud</span>
            </div>

            <h1 className="text-3xl font-bold tracking-tight text-slate-900 dark:text-slate-100 leading-tight mb-4 text-balance">
              Direct Meta WhatsApp Cloud API &amp; Business Calling CRM
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed mb-8 max-w-md">
              Run your multi-agent team inbox with strict chat isolation, employee chat transfers,
              auto-greeting &amp; keyword bots, broadcast campaigns, and live WhatsApp WebRTC voice
              calls.
            </p>

            <div className="space-y-3">
              <div className="card-3d-lift rounded-2xl p-3.5 flex items-start gap-3">
                <span className="nav-icon-pod text-sky-600 dark:text-sky-400 shrink-0 mt-0.5">
                  <MessageSquare className="w-4 h-4" />
                </span>
                <div>
                  <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Role-Isolated Team Inbox &amp; Transfers
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Employees see only their assigned chats and can transfer threads to teammates;
                    Admins monitor and manage all conversations.
                  </p>
                </div>
              </div>
              <div className="card-3d-lift rounded-2xl p-3.5 flex items-start gap-3">
                <span className="nav-icon-pod text-sky-600 dark:text-sky-400 shrink-0 mt-0.5">
                  <PhoneCall className="w-4 h-4" />
                </span>
                <div>
                  <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    In-Browser WebRTC Softphone &amp; Call Tracking
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Native Meta WhatsApp Business Calling API signaling with full call logs and
                    activity audit tracking.
                  </p>
                </div>
              </div>
              <div className="card-3d-lift rounded-2xl p-3.5 flex items-start gap-3">
                <span className="nav-icon-pod text-sky-600 dark:text-sky-400 shrink-0 mt-0.5">
                  <ShieldCheck className="w-4 h-4" />
                </span>
                <div>
                  <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Google Admin Auth + Employee Phone &amp; Password Login
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Admin assigns employee phone numbers; employees verify their phone once, set a
                    secure password, and sign in anytime.
                  </p>
                </div>
              </div>
            </div>
          </div>

          <p className="text-xs text-slate-400 dark:text-slate-500 mt-10">
            Graph API v21.0 · Real-Time Team Sync · Strict Role-Based Access Control
          </p>
        </div>

        <div className="lg:col-span-5 p-9 flex flex-col justify-center bg-white dark:bg-[#11192A]">
          <h2 className="text-xl font-bold text-slate-900 dark:text-slate-100 mb-1.5">Sign in to Workspace</h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mb-5">
            Choose Admin Google Sign-In or Employee Phone &amp; Password access.
          </p>

          {/* Dual Auth Mode Switcher */}
          <div className="segmented-3d-track grid grid-cols-2 p-1 rounded-xl gap-1 mb-6">
            <button
              type="button"
              onClick={() => {
                setAuthTab('google');
                setError(null);
                setInfoMsg(null);
              }}
              className={`py-2 px-3 text-xs rounded-lg cursor-pointer whitespace-nowrap transition-all ${
                authTab === 'google'
                  ? 'segmented-3d-tab-active font-semibold'
                  : 'segmented-3d-tab font-medium'
              }`}
            >
              Google (Admin)
            </button>
            <button
              type="button"
              onClick={() => {
                setAuthTab('employee');
                setError(null);
                setInfoMsg(null);
              }}
              className={`py-2 px-3 text-xs rounded-lg cursor-pointer whitespace-nowrap transition-all ${
                authTab === 'employee'
                  ? 'segmented-3d-tab-active font-semibold'
                  : 'segmented-3d-tab font-medium'
              }`}
            >
              Employee Phone
            </button>
          </div>

          {error && (
            <div className="mb-4 p-3 rounded-xl bg-red-50 dark:bg-rose-950/45 border border-red-200 dark:border-rose-500/40 text-xs text-red-700 dark:text-rose-300 leading-relaxed">
              {error}
            </div>
          )}

          {infoMsg && (
            <div className="mb-4 p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/45 border border-emerald-200 dark:border-emerald-500/35 text-xs text-emerald-800 dark:text-emerald-200 leading-relaxed flex items-start gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
              <span>{infoMsg}</span>
            </div>
          )}

          {authTab === 'google' ? (
            <div className="space-y-4">
              <button
                type="button"
                disabled={loading}
                onClick={() => void handleGoogleSignIn()}
                className="btn-4d-primary w-full inline-flex items-center justify-center gap-2.5 px-5 py-3 text-sm font-semibold disabled:opacity-60 rounded-xl cursor-pointer whitespace-nowrap"
              >
                <span>{loading ? 'Signing in...' : 'Continue with Google'}</span>
                {!loading && <ArrowRight className="w-4 h-4" />}
              </button>

              <p className="text-xs text-slate-400 dark:text-slate-500 leading-relaxed">
                Workspace Admins sign in with Google for complete access to all chats, employees,
                greeting/keyword bots, calls, and Meta API settings.
              </p>
            </div>
          ) : step === 'phone' ? (
            <form onSubmit={(e) => void handleVerifyPhone(e)} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                  Assigned Employee Phone Number
                </label>
                <div className="relative">
                  <Smartphone className="w-4 h-4 text-slate-400 dark:text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="tel"
                    value={phoneInput}
                    onChange={(e) => setPhoneInput(e.target.value)}
                    placeholder="+91 98765 43210"
                    autoFocus
                    className="input-3d w-full pl-9 pr-3 py-2.5 text-sm font-mono rounded-xl"
                  />
                </div>
                <p className="text-[11px] text-slate-400 dark:text-slate-500 mt-1.5">
                  Enter the phone number your Admin added in Team &amp; Employees.
                </p>
              </div>

              <button
                type="submit"
                disabled={loading || !phoneInput.trim()}
                className="btn-4d-primary w-full inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-semibold disabled:opacity-60 rounded-xl cursor-pointer"
              >
                <span>{loading ? 'Checking Phone...' : 'Verify Phone Number'}</span>
                {!loading && <ArrowRight className="w-4 h-4" />}
              </button>
            </form>
          ) : step === 'create_password' ? (
            <form onSubmit={(e) => void handleSetupPassword(e)} className="space-y-3.5">
              <div className="well-3d p-3 rounded-xl flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <UserCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                  <div className="min-w-0">
                    <p className="text-xs font-bold text-slate-900 dark:text-slate-100 truncate">{verifiedName}</p>
                    <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate">
                      {phoneInput} · {verifiedTeam}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={resetPhoneStep}
                  className="text-[11px] font-semibold text-sky-700 dark:text-sky-300 hover:underline cursor-pointer shrink-0 inline-flex items-center gap-1"
                >
                  <ArrowLeft className="w-3 h-3" />
                  Change
                </button>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Create New Password
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-400 dark:text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type={showPassword ? 'text' : 'password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Minimum 6 characters"
                    autoFocus
                    className="input-3d w-full pl-9 pr-9 py-2.5 text-sm rounded-xl"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 dark:text-slate-500 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Confirm Password
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-400 dark:text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type={showPassword ? 'text' : 'password'}
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Re-enter password"
                    className="input-3d w-full pl-9 pr-3 py-2.5 text-sm rounded-xl"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={loading || !password || !confirmPassword}
                className="btn-4d-emerald w-full inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-semibold disabled:opacity-60 rounded-xl cursor-pointer"
              >
                <span>{loading ? 'Activating Account...' : 'Create Password & Sign In'}</span>
                {!loading && <ArrowRight className="w-4 h-4" />}
              </button>
            </form>
          ) : (
            <form onSubmit={(e) => void handleEmployeeLogin(e)} className="space-y-4">
              <div className="well-3d p-3 rounded-xl flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <UserCheck className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0" />
                  <div className="min-w-0">
                    <p className="text-xs font-bold text-slate-900 dark:text-slate-100 truncate">{verifiedName}</p>
                    <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate">
                      {phoneInput} · {verifiedTeam}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={resetPhoneStep}
                  className="text-[11px] font-semibold text-sky-700 dark:text-sky-300 hover:underline cursor-pointer shrink-0 inline-flex items-center gap-1"
                >
                  <ArrowLeft className="w-3 h-3" />
                  Change
                </button>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                  Password
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-400 dark:text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type={showPassword ? 'text' : 'password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter your password"
                    autoFocus
                    className="input-3d w-full pl-9 pr-9 py-2.5 text-sm rounded-xl"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 dark:text-slate-500 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={loading || !password}
                className="btn-4d-primary w-full inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-semibold disabled:opacity-60 rounded-xl cursor-pointer"
              >
                <span>{loading ? 'Signing In...' : 'Sign In as Employee'}</span>
                {!loading && <ArrowRight className="w-4 h-4" />}
              </button>
            </form>
          )}
        </div>
      </div>

      {showPermissionModal && (
        <div className="fixed inset-0 bg-slate-900/75 backdrop-blur-md z-50 flex items-center justify-center p-4 animate-modal-pop">
          <div className="w-full max-w-md modal-3d rounded-3xl p-8 space-y-5 text-center">
            <div className="w-14 h-14 rounded-2xl bg-red-100 dark:bg-rose-950/60 text-red-600 dark:text-rose-400 flex items-center justify-center mx-auto shadow-sm">
              <Lock className="w-7 h-7" />
            </div>
            <div>
              <h3 className="text-lg font-bold text-slate-900 dark:text-slate-100">Access Denied</h3>
              <p className="text-xs text-slate-600 dark:text-slate-400 mt-2 leading-relaxed">
                You tried signing in with{' '}
                <strong className="font-mono text-slate-900 dark:text-slate-100">{unauthorizedEmail}</strong>. This
                Google account does not have permission to access this workspace.
              </p>
            </div>
            <div className="p-3 bg-red-50 dark:bg-rose-950/45 border border-red-200 dark:border-rose-500/40 rounded-2xl text-[11px] text-red-800 dark:text-rose-200 leading-relaxed font-medium">
              Only authorized admin ({BOOTSTRAPPED_ADMIN_EMAIL}) can sign in via Google Admin. Team
              members should sign in using Employee Phone &amp; Password.
            </div>
            <div className="flex flex-col gap-2">
              <button
                type="button"
                onClick={() => {
                  dismissUnauthorizedModal();
                  void handleGoogleSignIn();
                }}
                className="btn-4d-primary w-full py-3 text-xs font-semibold rounded-2xl cursor-pointer"
              >
                Switch Google Account
              </button>
              <button
                type="button"
                onClick={dismissUnauthorizedModal}
                className="w-full py-2.5 text-xs font-semibold text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 rounded-2xl cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
