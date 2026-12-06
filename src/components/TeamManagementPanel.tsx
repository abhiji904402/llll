import React, { useMemo, useState } from 'react';
import {
  UserPlus,
  Users,
  ShieldCheck,
  KeyRound,
  RotateCcw,
  Trash2,
  Phone,
  CheckCircle2,
  Clock,
  Activity,
  ArrowRightLeft,
  MessageSquare,
  PhoneCall,
  UserX,
  UserCheck,
  RefreshCw,
} from 'lucide-react';
import type {
  ActivityLog,
  AgentTeam,
  EmployeeRecord,
  UserRole,
} from '../types';

interface TeamManagementPanelProps {
  employees: EmployeeRecord[];
  activityLogs: ActivityLog[];
  loading?: boolean;
  onRefresh: () => Promise<void>;
  onCreateEmployee: (payload: {
    displayName: string;
    phone: string;
    role: UserRole;
    team: AgentTeam;
  }) => Promise<void>;
  onUpdateEmployee: (
    uid: string,
    patch: {
      displayName?: string;
      phone?: string;
      role?: UserRole;
      team?: AgentTeam;
      active?: boolean;
      resetPassword?: boolean;
    }
  ) => Promise<void>;
  onDeleteEmployee: (uid: string) => Promise<void>;
}

const ACTIVITY_LABELS: Record<string, string> = {
  employee_created: 'Employee Added',
  employee_updated: 'Employee Updated',
  employee_password_set: 'Password Created',
  employee_login: 'Employee Login',
  chat_assigned: 'Chat Assigned',
  chat_transferred: 'Chat Transferred',
  chat_resolved: 'Chat Resolved',
  chat_reopened: 'Chat Reopened',
  message_sent: 'Message Sent',
  call_logged: 'Call Logged',
  greeting_sent: 'Greeting Sent',
};

function formatDateTime(ts?: number): string {
  if (!ts) return 'Never';
  return new Date(ts).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export const TeamManagementPanel: React.FC<TeamManagementPanelProps> = ({
  employees,
  activityLogs,
  loading = false,
  onRefresh,
  onCreateEmployee,
  onUpdateEmployee,
  onDeleteEmployee,
}) => {
  const [displayName, setDisplayName] = useState('');
  const [phone, setPhone] = useState('');
  const [team, setTeam] = useState<AgentTeam>('Sales');
  const [role, setRole] = useState<UserRole>('agent');
  const [submitting, setSubmitting] = useState(false);
  const [busyUid, setBusyUid] = useState<string | null>(null);
  const [confirmDeleteUid, setConfirmDeleteUid] = useState<string | null>(null);
  const [activityFilterActor, setActivityFilterActor] = useState<string>('ALL');
  const [activityFilterType, setActivityFilterType] = useState<string>('ALL');

  const handleCreate = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (!displayName.trim() || !phone.trim() || submitting) return;
    setSubmitting(true);
    try {
      await onCreateEmployee({
        displayName: displayName.trim(),
        phone: phone.trim(),
        team,
        role,
      });
      setDisplayName('');
      setPhone('');
      setTeam('Sales');
      setRole('agent');
    } catch {
      // Error toast is shown by parent handler; keep inputs so user can fix and retry
    } finally {
      setSubmitting(false);
    }
  };

  const handleAction = async (uid: string, fn: () => Promise<void>): Promise<void> => {
    setBusyUid(uid);
    try {
      await fn();
    } catch {
      // Error toast is shown by parent handler
    } finally {
      setBusyUid(null);
    }
  };

  const filteredLogs = useMemo(() => {
    return activityLogs.filter((log) => {
      if (activityFilterActor !== 'ALL' && log.actorId !== activityFilterActor) return false;
      if (activityFilterType !== 'ALL' && log.type !== activityFilterType) return false;
      return true;
    });
  }, [activityLogs, activityFilterActor, activityFilterType]);

  const activeCount = employees.filter((e) => e.active).length;
  const passwordReadyCount = employees.filter((e) => e.hasPassword).length;
  const totalAssignedChats = employees.reduce((sum, e) => sum + (e.activeChatCount || 0), 0);
  const totalTransfers = employees.reduce((sum, e) => sum + (e.transfersMade || 0), 0);

  return (
    <div className="space-y-6">
      {/* Top KPI Summary */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="card-3d-lift rounded-2xl p-5">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Total Employees</p>
          <p className="text-3xl font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100 mt-1.5">
            {employees.length}
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            <span className="font-semibold text-emerald-700 dark:text-emerald-300">{activeCount}</span> active accounts
          </p>
        </div>

        <div className="card-3d-lift rounded-2xl p-5">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Password Login Ready</p>
          <p className="text-3xl font-bold font-mono tabular-nums text-sky-700 dark:text-sky-300 mt-1.5">
            {passwordReadyCount}
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            {employees.length - passwordReadyCount} awaiting first-time setup
          </p>
        </div>

        <div className="card-3d-lift rounded-2xl p-5">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Assigned Chats Tracked</p>
          <p className="text-3xl font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100 mt-1.5">
            {totalAssignedChats}
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">Strict private inbox isolation enforced</p>
        </div>

        <div className="card-3d-lift rounded-2xl p-5">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Tracked Transfers</p>
          <p className="text-3xl font-bold font-mono tabular-nums text-indigo-700 dark:text-indigo-300 mt-1.5">
            {totalTransfers}
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            {activityLogs.length} total audit events logged
          </p>
        </div>
      </div>

      {/* Add Employee Form */}
      <section className="card-3d rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E6EDF6] dark:border-slate-800/80 pb-3.5">
          <div>
            <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <span className="nav-icon-pod text-sky-600 dark:text-sky-400">
                <UserPlus className="w-4 h-4" />
              </span>
              Add New Employee (Phone + Password Access)
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              Add an employee&apos;s phone number here. When they open the login screen and enter
              this phone number, it verifies automatically and lets them create their password to
              sign in.
            </p>
          </div>
          <button
            type="button"
            disabled={loading}
            onClick={() => void onRefresh()}
            className="btn-4d-white inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-sky-700 dark:text-sky-300 rounded-xl cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>

        <form onSubmit={(e) => void handleCreate(e)} className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
          <div className="md:col-span-3">
            <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
              Employee Full Name
            </label>
            <input
              type="text"
              required
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="e.g., Rahul Verma"
              className="input-3d w-full px-3 py-2 text-xs rounded-xl"
            />
          </div>

          <div className="md:col-span-3">
            <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
              Login Phone Number
            </label>
            <input
              type="tel"
              required
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="+91 98765 43210"
              className="input-3d w-full px-3 py-2 text-xs font-mono rounded-xl"
            />
          </div>

          <div className="md:col-span-2">
            <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">Team</label>
            <select
              value={team}
              onChange={(e) => setTeam(e.target.value as AgentTeam)}
              className="input-3d w-full px-3 py-2 text-xs rounded-xl"
            >
              <option value="Sales">Sales</option>
              <option value="Support">Support</option>
              <option value="General">General</option>
            </select>
          </div>

          <div className="md:col-span-2">
            <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">Role</label>
            <select
              value={role}
              onChange={(e) => setRole(e.target.value as UserRole)}
              className="input-3d w-full px-3 py-2 text-xs rounded-xl"
            >
              <option value="agent">Employee (Agent)</option>
              <option value="team_lead">Team Lead</option>
              <option value="super_admin">Admin (Full Access)</option>
            </select>
          </div>

          <div className="md:col-span-2">
            <button
              type="submit"
              disabled={submitting || !displayName.trim() || !phone.trim()}
              className="btn-4d-primary w-full inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-xl cursor-pointer disabled:opacity-50 whitespace-nowrap"
            >
              <UserPlus className="w-3.5 h-3.5" />
              {submitting ? 'Adding...' : 'Add Employee'}
            </button>
          </div>
        </form>
      </section>

      {/* Employee Directory & Live Tracking Table */}
      <section className="card-3d rounded-2xl overflow-hidden">
        <div className="px-6 py-4 border-b border-[#E6EDF6] dark:border-slate-800/80 flex flex-wrap items-center justify-between gap-2 bg-gradient-to-b from-white dark:from-[#162036] to-[#FAFBFD] dark:to-[#11192A]">
          <div>
            <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <Users className="w-4 h-4 text-sky-600 dark:text-sky-400" />
              Employees Directory &amp; Performance Tracking
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Employees only see conversations assigned to them. You can reset passwords, change
              roles, or pause access anytime.
            </p>
          </div>
          <span className="text-xs font-mono text-slate-500 dark:text-slate-400">{employees.length} employees</span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#E6EDF6] dark:border-slate-800/80 bg-[#FAFBFD] dark:bg-[#0B1222] text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                <th className="py-3 px-5">Employee</th>
                <th className="py-3 px-3">Login Phone</th>
                <th className="py-3 px-3">Password Status</th>
                <th className="py-3 px-3">Role &amp; Team</th>
                <th className="py-3 px-3 text-right">Assigned</th>
                <th className="py-3 px-3 text-right">Msgs</th>
                <th className="py-3 px-3 text-right">Calls</th>
                <th className="py-3 px-3 text-right">Transfers</th>
                <th className="py-3 px-3">Last Login</th>
                <th className="py-3 px-5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EEF3F9] dark:divide-slate-800/80 text-xs bg-white dark:bg-[#11192A]">
              {employees.length === 0 ? (
                <tr>
                  <td colSpan={10} className="py-10 px-6 text-center text-slate-400 dark:text-slate-500">
                    No employees added yet. Add your first employee above using their phone number.
                  </td>
                </tr>
              ) : (
                employees.map((emp) => {
                  const isBusy = busyUid === emp.uid;
                  return (
                    <tr
                      key={emp.uid}
                      className={`hover:bg-[#F7FAFE] transition-colors ${
                        !emp.active ? 'opacity-60' : ''
                      }`}
                    >
                      <td className="py-3 px-5">
                        <div className="flex items-center gap-2.5">
                          <div className="w-8 h-8 rounded-full bg-sky-50 dark:bg-sky-950/45 border border-sky-100 dark:border-sky-500/30 text-sky-700 dark:text-sky-300 font-bold text-[11px] flex items-center justify-center shrink-0">
                            {emp.displayName.slice(0, 2).toUpperCase()}
                          </div>
                          <div>
                            <p className="font-semibold text-slate-900 dark:text-slate-100">{emp.displayName}</p>
                            <p
                              className={`text-[10px] font-medium capitalize ${
                                !emp.active
                                  ? 'text-red-600 dark:text-rose-400'
                                  : emp.status === 'online'
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : emp.status === 'busy'
                                  ? 'text-amber-600 dark:text-amber-400'
                                  : 'text-slate-400 dark:text-slate-500'
                              }`}
                            >
                              {emp.active ? emp.status : 'Deactivated'}
                            </p>
                          </div>
                        </div>
                      </td>

                      <td className="py-3 px-3 font-mono text-slate-700 dark:text-slate-300 whitespace-nowrap">
                        <span className="inline-flex items-center gap-1">
                          <Phone className="w-3 h-3 text-slate-400 dark:text-slate-500" />
                          {emp.phone}
                        </span>
                      </td>

                      <td className="py-3 px-3 whitespace-nowrap">
                        {emp.hasPassword ? (
                          <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-300 font-medium">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            Password Active
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-400 font-medium">
                            <Clock className="w-3.5 h-3.5" />
                            Awaiting Setup
                          </span>
                        )}
                      </td>

                      <td className="py-3 px-3">
                        <div className="flex items-center gap-1.5">
                          <select
                            disabled={isBusy}
                            value={emp.role}
                            onChange={(e) =>
                              void handleAction(emp.uid, () =>
                                onUpdateEmployee(emp.uid, {
                                  role: e.target.value as UserRole,
                                })
                              )
                            }
                            className="input-3d px-2 py-1 text-[11px] rounded-lg"
                          >
                            <option value="agent">Agent</option>
                            <option value="team_lead">Team Lead</option>
                            <option value="super_admin">Admin</option>
                          </select>
                          <select
                            disabled={isBusy}
                            value={emp.team}
                            onChange={(e) =>
                              void handleAction(emp.uid, () =>
                                onUpdateEmployee(emp.uid, {
                                  team: e.target.value as AgentTeam,
                                })
                              )
                            }
                            className="input-3d px-2 py-1 text-[11px] rounded-lg"
                          >
                            <option value="Sales">Sales</option>
                            <option value="Support">Support</option>
                            <option value="General">General</option>
                          </select>
                        </div>
                      </td>

                      <td className="py-3 px-3 text-right font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                        {emp.activeChatCount || 0}
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                        {emp.messagesSent || 0}
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums text-sky-700 dark:text-sky-300 font-semibold">
                        {emp.callsHandled || 0}
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums text-indigo-700 dark:text-indigo-300 font-semibold">
                        {emp.transfersMade || 0}
                      </td>
                      <td className="py-3 px-3 text-[11px] font-mono text-slate-500 dark:text-slate-400 whitespace-nowrap">
                        {formatDateTime(emp.lastLoginAt)}
                      </td>

                      <td className="py-3 px-5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          {emp.hasPassword && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() =>
                                void handleAction(emp.uid, () =>
                                  onUpdateEmployee(emp.uid, { resetPassword: true })
                                )
                              }
                              className="btn-4d-white inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold text-amber-700 dark:text-amber-400 rounded-lg cursor-pointer"
                              title="Clear password so employee can create a new one on next login"
                            >
                              <KeyRound className="w-3 h-3" />
                              Reset Pass
                            </button>
                          )}

                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() =>
                              void handleAction(emp.uid, () =>
                                onUpdateEmployee(emp.uid, { active: !emp.active })
                              )
                            }
                            className="btn-4d-icon p-1.5 text-slate-500 dark:text-slate-400 hover:text-sky-700 dark:hover:text-sky-300 rounded-lg cursor-pointer"
                            title={emp.active ? 'Suspend employee login' : 'Reactivate employee'}
                          >
                            {emp.active ? (
                              <UserX className="w-3.5 h-3.5" />
                            ) : (
                              <UserCheck className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                            )}
                          </button>

                          {confirmDeleteUid === emp.uid ? (
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() =>
                                  void handleAction(emp.uid, async () => {
                                    await onDeleteEmployee(emp.uid);
                                    setConfirmDeleteUid(null);
                                  })
                                }
                                className="btn-4d-danger px-2 py-1 text-[11px] font-semibold rounded-lg cursor-pointer"
                              >
                                Delete
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteUid(null)}
                                className="btn-4d-icon p-1 text-slate-500 dark:text-slate-400 rounded-lg cursor-pointer"
                              >
                                <RotateCcw className="w-3 h-3" />
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => setConfirmDeleteUid(emp.uid)}
                              className="btn-4d-icon p-1.5 text-slate-400 dark:text-slate-500 hover:text-red-600 dark:hover:text-rose-400 rounded-lg cursor-pointer"
                              title="Remove employee"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Complete Live Activity & Audit Trail */}
      <section className="card-3d rounded-2xl overflow-hidden">
        <div className="px-6 py-4 border-b border-[#E6EDF6] dark:border-slate-800/80 flex flex-wrap items-center justify-between gap-3 bg-gradient-to-b from-white dark:from-[#162036] to-[#FAFBFD] dark:to-[#11192A]">
          <div>
            <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <Activity className="w-4 h-4 text-sky-600 dark:text-sky-400" />
              Live Workspace Audit &amp; Activity Tracker
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Every login, chat assignment, transfer, WhatsApp message, greeting reply, and call is
              logged here for Admin oversight.
            </p>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <select
              value={activityFilterActor}
              onChange={(e) => setActivityFilterActor(e.target.value)}
              className="input-3d px-2.5 py-1.5 text-xs rounded-xl"
            >
              <option value="ALL">All Team Members</option>
              {employees.map((e) => (
                <option key={e.uid} value={e.uid}>
                  {e.displayName}
                </option>
              ))}
            </select>

            <select
              value={activityFilterType}
              onChange={(e) => setActivityFilterType(e.target.value)}
              className="input-3d px-2.5 py-1.5 text-xs rounded-xl"
            >
              <option value="ALL">All Events</option>
              {Object.entries(ACTIVITY_LABELS).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="max-h-80 overflow-y-auto divide-y divide-[#EEF3F9] dark:divide-slate-800/80 bg-white dark:bg-[#11192A]">
          {filteredLogs.length === 0 ? (
            <div className="py-8 px-6 text-center text-xs text-slate-400 dark:text-slate-500">
              No tracked activity events match the current filter yet.
            </div>
          ) : (
            filteredLogs.slice(0, 80).map((log) => (
              <div
                key={log.id}
                className="px-6 py-3 flex items-start justify-between gap-4 hover:bg-[#F7FAFE] dark:hover:bg-slate-800/60 transition-colors text-xs"
              >
                <div className="flex items-start gap-2.5 min-w-0">
                  <span className="nav-icon-pod text-sky-600 dark:text-sky-400 shrink-0 mt-0.5">
                    {log.type === 'chat_transferred' ? (
                      <ArrowRightLeft className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                    ) : log.type === 'call_logged' ? (
                      <PhoneCall className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                    ) : log.type === 'message_sent' || log.type === 'greeting_sent' ? (
                      <MessageSquare className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400" />
                    ) : (
                      <ShieldCheck className="w-3.5 h-3.5 text-slate-600 dark:text-slate-400" />
                    )}
                  </span>
                  <div className="min-w-0">
                    <p className="text-slate-900 dark:text-slate-100 font-medium leading-snug">{log.details}</p>
                    <p className="text-[11px] text-slate-400 dark:text-slate-500 mt-0.5">
                      <span className="font-semibold text-slate-600 dark:text-slate-400">
                        {ACTIVITY_LABELS[log.type] || log.type}
                      </span>{' '}
                      · By {log.actorName} ({log.actorRole.replace('_', ' ')})
                      {log.contactPhone ? ` · ${log.contactPhone}` : ''}
                    </p>
                  </div>
                </div>
                <span className="text-[11px] font-mono text-slate-400 dark:text-slate-500 shrink-0 whitespace-nowrap">
                  {formatDateTime(log.timestamp)}
                </span>
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  );
};
