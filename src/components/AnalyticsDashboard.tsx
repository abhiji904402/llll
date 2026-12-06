import React, { useMemo, useState } from 'react';
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
} from 'recharts';
import type {
  ActivityLog,
  AgentProfile,
  BroadcastCampaign,
  CallLog,
  Contact,
  Conversation,
  LeadStage,
  Message,
  UserRole,
  WorkspaceSettings,
} from '../types';

interface AnalyticsDashboardProps {
  currentUserRole: UserRole;
  agents: AgentProfile[];
  contacts: Contact[];
  conversations: Conversation[];
  messages: Message[];
  callLogs: CallLog[];
  campaigns: BroadcastCampaign[];
  settings: WorkspaceSettings | null;
  activityLogs?: ActivityLog[];
  onUpdateAgentRole?: (agentUid: string, role: UserRole) => Promise<void>;
}

type TimeRange = 'today' | '7d' | 'all';

function startOfDayMs(date: Date): number {
  const copy = new Date(date);
  copy.setHours(0, 0, 0, 0);
  return copy.getTime();
}

export const AnalyticsDashboard: React.FC<AnalyticsDashboardProps> = ({
  currentUserRole,
  agents,
  contacts,
  conversations,
  messages,
  callLogs,
  campaigns,
  settings,
  activityLogs = [],
  onUpdateAgentRole,
}) => {
  const [range, setRange] = useState<TimeRange>('7d');

  const cutoffMs = useMemo(() => {
    const now = new Date();
    if (range === 'today') return startOfDayMs(now);
    if (range === '7d') return startOfDayMs(now) - 6 * 86400000;
    return 0;
  }, [range]);

  const scopedConversations = useMemo(
    () => conversations.filter((c) => c.lastMessageAt >= cutoffMs),
    [conversations, cutoffMs]
  );

  const scopedMessages = useMemo(
    () => messages.filter((m) => m.timestamp >= cutoffMs),
    [messages, cutoffMs]
  );

  const scopedCalls = useMemo(
    () => callLogs.filter((c) => c.startedAt >= cutoffMs),
    [callLogs, cutoffMs]
  );

  const openChatsCount = scopedConversations.filter((c) => c.status === 'open').length;
  const resolvedChatsCount = scopedConversations.filter((c) => c.status === 'resolved').length;
  const activeCallsCount = scopedCalls.filter(
    (c) => c.status === 'ringing' || c.status === 'answered'
  ).length;
  const answeredCallsCount = scopedCalls.filter(
    (c) => c.status === 'answered' || c.status === 'ended'
  ).length;

  const avgFrtSec = useMemo(() => {
    const withFrt = scopedConversations.filter(
      (c) => typeof c.firstResponseSec === 'number' && c.firstResponseSec > 0
    );
    if (withFrt.length === 0) return 0;
    return Math.round(
      withFrt.reduce((sum, c) => sum + (c.firstResponseSec || 0), 0) / withFrt.length
    );
  }, [scopedConversations]);

  const outboundMessages = useMemo(
    () => scopedMessages.filter((m) => m.direction === 'outbound'),
    [scopedMessages]
  );

  const apiMessagesCount =
    (range === 'all' ? settings?.apiMessagesToday || 0 : 0) +
    outboundMessages.length +
    campaigns.reduce((sum, c) => sum + c.sentCount, 0);

  // Real 7-day time-bucketed metrics from live Firestore state
  const chartData = useMemo(() => {
    const todayStart = startOfDayMs(new Date());
    const buckets = Array.from({ length: 7 }, (_, i) => {
      const dayStart = todayStart - (6 - i) * 86400000;
      const dayEnd = dayStart + 86400000;
      const label =
        i === 6
          ? 'Today'
          : new Date(dayStart).toLocaleDateString([], { weekday: 'short' });

      const msgsInDay = messages.filter(
        (m) => m.timestamp >= dayStart && m.timestamp < dayEnd && m.direction !== 'internal_note'
      ).length;
      const callsInDay = callLogs.filter(
        (c) => c.startedAt >= dayStart && c.startedAt < dayEnd
      ).length;
      const broadcastInDay = campaigns
        .filter((camp) => {
          const ts = camp.scheduledAt || todayStart;
          return ts >= dayStart && ts < dayEnd;
        })
        .reduce((sum, camp) => sum + camp.sentCount, 0);

      return {
        day: label,
        messages: msgsInDay,
        calls: callsInDay,
        broadcasts: broadcastInDay,
      };
    });
    return buckets;
  }, [messages, callLogs, campaigns]);

  // Real WhatsApp Delivery Funnel from outbound messages + campaigns
  const deliveryFunnel = useMemo(() => {
    const msgSent = outboundMessages.length;
    const msgDelivered = outboundMessages.filter(
      (m) => m.status === 'delivered' || m.status === 'read'
    ).length;
    const msgRead = outboundMessages.filter((m) => m.status === 'read').length;
    const msgFailed = outboundMessages.filter((m) => m.status === 'failed').length;

    const campSent = campaigns.reduce((s, c) => s + c.sentCount, 0);
    const campDelivered = campaigns.reduce((s, c) => s + c.deliveredCount, 0);
    const campRead = campaigns.reduce((s, c) => s + c.readCount, 0);
    const campFailed = campaigns.reduce((s, c) => s + c.failedCount, 0);

    const totalSent = msgSent + campSent;
    const totalDelivered = msgDelivered + campDelivered;
    const totalRead = msgRead + campRead;
    const totalFailed = msgFailed + campFailed;
    const pct = (n: number) => (totalSent > 0 ? Math.round((n / totalSent) * 100) : 0);

    return [
      { label: 'Sent to Meta API', count: totalSent, pct: totalSent > 0 ? 100 : 0, color: 'bg-sky-600' },
      { label: 'Delivered', count: totalDelivered, pct: pct(totalDelivered), color: 'bg-emerald-500' },
      { label: 'Read', count: totalRead, pct: pct(totalRead), color: 'bg-sky-400' },
      { label: 'Failed', count: totalFailed, pct: pct(totalFailed), color: 'bg-red-500' },
    ];
  }, [outboundMessages, campaigns]);

  // Real CRM Lead Stage Distribution
  const leadStageStats = useMemo(() => {
    const stages: LeadStage[] = ['New', 'Qualified', 'Proposal', 'Won', 'Lost'];
    const total = contacts.length || 1;
    return stages.map((stage) => {
      const count = contacts.filter((c) => c.leadStage === stage).length;
      return {
        stage,
        count,
        pct: Math.round((count / total) * 100),
      };
    });
  }, [contacts]);

  const leaderboard = useMemo(() => {
    return [...agents].sort(
      (a, b) => b.resolvedCount + b.callsHandled - (a.resolvedCount + a.callsHandled)
    );
  }, [agents]);

  return (
    <div className="space-y-6">
      {/* Range Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">Real-Time Omnichannel KPIs</h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Computed directly from Firestore conversations, messages, calls, and campaigns.
          </p>
        </div>
        <div className="segmented-3d-track inline-flex p-1 rounded-xl gap-1">
          {(
            [
              ['today', 'Today'],
              ['7d', 'Last 7 Days'],
              ['all', 'All Time'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setRange(key)}
              className={`px-3.5 py-1.5 text-xs rounded-lg cursor-pointer whitespace-nowrap ${
                range === key
                  ? 'segmented-3d-tab-active'
                  : 'segmented-3d-tab font-medium'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Live 3D Sculpted KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
        <div className="card-3d-lift rounded-2xl p-5">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Active Conversations</p>
          <p className="text-3xl font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100 mt-2">
            {scopedConversations.length}
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1.5">
            <span className="font-mono tabular-nums text-sky-700 dark:text-sky-300 font-semibold">
              {openChatsCount}
            </span>{' '}
            open ·{' '}
            <span className="font-mono tabular-nums text-emerald-700 dark:text-emerald-300 font-semibold">
              {resolvedChatsCount}
            </span>{' '}
            resolved
          </p>
        </div>

        <div className="card-3d-lift rounded-2xl p-5">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">WhatsApp Messages</p>
          <p className="text-3xl font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100 mt-2">
            {scopedMessages.filter((m) => m.direction === 'inbound' || m.direction === 'outbound').length}
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1.5">
            <span className="font-mono tabular-nums text-sky-700 dark:text-sky-300 font-semibold">
              {scopedMessages.filter((m) => m.direction === 'inbound').length}
            </span>{' '}
            inbound ·{' '}
            <span className="font-mono tabular-nums text-emerald-700 dark:text-emerald-300 font-semibold">
              {outboundMessages.length}
            </span>{' '}
            outbound
          </p>
        </div>

        <div className="card-3d-lift rounded-2xl p-5">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Avg First Response Time</p>
          <p className="text-3xl font-bold font-mono tabular-nums text-emerald-700 dark:text-emerald-300 mt-2">
            {avgFrtSec > 0 ? `${avgFrtSec}s` : '—'}
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1.5">Target SLA under 60 seconds</p>
        </div>

        <div className="card-3d-lift rounded-2xl p-5">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">WhatsApp Voice Calls</p>
          <p className="text-3xl font-bold font-mono tabular-nums text-sky-700 dark:text-sky-300 mt-2">
            {scopedCalls.length}
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1.5">
            <span className="font-mono tabular-nums text-emerald-700 dark:text-emerald-300 font-semibold">
              {answeredCallsCount}
            </span>{' '}
            answered ·{' '}
            <span className="font-mono tabular-nums text-sky-700 dark:text-sky-300 font-semibold">
              {activeCallsCount}
            </span>{' '}
            active · {apiMessagesCount} API msgs
          </p>
        </div>
      </div>

      {/* Omnichannel Activity Chart (Live 7-Day Buckets) */}
      <div className="card-3d rounded-2xl p-6">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
          <div>
            <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
              7-Day Omnichannel Communication Volume
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Live daily counts of WhatsApp messages, WebRTC voice calls, and broadcast dispatches.
            </p>
          </div>
          <div className="flex items-center gap-4 text-xs text-slate-600 dark:text-slate-400">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-xs bg-sky-600" />
              Messages
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-xs bg-emerald-500" />
              Voice Calls
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-xs bg-sky-200" />
              Broadcasts
            </span>
          </div>
        </div>

        <div className="h-64 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={chartData} barGap={6}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--chart-grid)" vertical={false} />
              <XAxis
                dataKey="day"
                tick={{ fontSize: 11, fill: 'var(--chart-tick)' }}
                axisLine={false}
                tickLine={false}
              />
              <YAxis
                allowDecimals={false}
                tick={{ fontSize: 11, fill: 'var(--chart-tick)' }}
                axisLine={false}
                tickLine={false}
              />
              <Tooltip
                cursor={{ fill: 'rgba(56, 189, 248, 0.08)' }}
                contentStyle={{
                  backgroundColor: 'var(--chart-tooltip-bg)',
                  borderColor: 'var(--chart-tooltip-border)',
                  color: 'var(--chart-tooltip-text)',
                  borderRadius: '12px',
                  boxShadow: '0 14px 28px -8px rgba(0,0,0,0.45)',
                  fontSize: '12px',
                }}
              />
              <Bar dataKey="messages" name="Messages" fill="#0EA5E9" radius={[6, 6, 0, 0]} />
              <Bar dataKey="calls" name="Voice Calls" fill="#10B981" radius={[6, 6, 0, 0]} />
              <Bar dataKey="broadcasts" name="Broadcasts" fill="#6366F1" radius={[6, 6, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>

      {/* Delivery Funnel & CRM Lead Pipeline Breakdown */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="card-3d-lift rounded-2xl p-6 space-y-4">
          <div>
            <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">WhatsApp Delivery Funnel</h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Aggregated Meta Cloud API status ticks across inbox replies and broadcasts.
            </p>
          </div>
          <div className="space-y-3">
            {deliveryFunnel.map((item) => (
              <div key={item.label} className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-slate-700 dark:text-slate-300">{item.label}</span>
                  <span className="font-mono tabular-nums text-slate-600 dark:text-slate-400">
                    <strong className="text-slate-900 dark:text-slate-100">{item.count}</strong> ({item.pct}%)
                  </span>
                </div>
                <div className="h-2.5 well-3d rounded-full overflow-hidden">
                  <div
                    className={`h-full ${item.color} rounded-full transition-all duration-300`}
                    style={{ width: `${Math.min(100, item.pct)}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="card-3d-lift rounded-2xl p-6 space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">CRM Lead Stage Pipeline</h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Distribution of WhatsApp contacts across sales stages.
              </p>
            </div>
            <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
              {contacts.length} contacts
            </span>
          </div>
          <div className="space-y-3">
            {leadStageStats.map((item) => (
              <div key={item.stage} className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-slate-700 dark:text-slate-300">{item.stage}</span>
                  <span className="font-mono tabular-nums text-slate-600 dark:text-slate-400">
                    <strong className="text-slate-900 dark:text-slate-100">{item.count}</strong> ({item.pct}%)
                  </span>
                </div>
                <div className="h-2.5 well-3d rounded-full overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all duration-300 ${
                      item.stage === 'Won'
                        ? 'bg-emerald-500'
                        : item.stage === 'Lost'
                        ? 'bg-slate-400'
                        : 'bg-sky-600'
                    }`}
                    style={{ width: `${Math.min(100, item.pct)}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Agent Performance Leaderboard */}
      <div className="card-3d rounded-2xl overflow-hidden">
        <div className="px-6 py-4 border-b border-[#E6EDF6] dark:border-slate-800/80 flex items-center justify-between bg-gradient-to-b from-white dark:from-[#162036] to-[#FAFBFD] dark:to-[#11192A]">
          <div>
            <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">Agent Performance Leaderboard</h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Live resolution throughput, calls handled, and role assignments.
            </p>
          </div>
          <span className="text-xs font-mono text-slate-500 dark:text-slate-400">{agents.length} team members</span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#E6EDF6] dark:border-slate-800/80 bg-[#FAFBFD] dark:bg-[#0B1222] text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                <th className="py-3 px-6">Agent</th>
                <th className="py-3 px-4">Role</th>
                <th className="py-3 px-4">Team</th>
                <th className="py-3 px-4">Availability</th>
                <th className="py-3 px-4 text-right">Chats Resolved</th>
                <th className="py-3 px-4 text-right">Calls Handled</th>
                <th className="py-3 px-6 text-right">Avg FRT</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EEF3F9] dark:divide-slate-800/80 text-xs bg-white dark:bg-[#11192A]">
              {leaderboard.map((agent) => (
                <tr key={agent.uid} className="hover:bg-[#F7FAFE] dark:hover:bg-slate-800/60 transition-colors">
                  <td className="py-3 px-6">
                    <div className="flex items-center gap-2.5">
                      {agent.avatarUrl ? (
                        <img
                          src={agent.avatarUrl}
                          alt={agent.displayName}
                          referrerPolicy="no-referrer"
                          className="w-7 h-7 rounded-full object-cover border border-[#E2EBF5] dark:border-slate-800/80"
                        />
                      ) : (
                        <div className="w-7 h-7 rounded-full bg-sky-50 dark:bg-sky-950/45 border border-sky-100 dark:border-sky-500/30 text-sky-700 dark:text-sky-300 font-semibold text-[11px] flex items-center justify-center">
                          {agent.displayName.slice(0, 2).toUpperCase()}
                        </div>
                      )}
                      <span className="font-semibold text-slate-900 dark:text-slate-100">{agent.displayName}</span>
                    </div>
                  </td>
                  <td className="py-3 px-4">
                    {currentUserRole === 'super_admin' && onUpdateAgentRole ? (
                      <select
                        value={agent.role}
                        onChange={(e) => void onUpdateAgentRole(agent.uid, e.target.value as UserRole)}
                        className="input-3d px-2.5 py-1 text-xs rounded-lg"
                      >
                        <option value="super_admin">Super Admin</option>
                        <option value="team_lead">Team Lead</option>
                        <option value="agent">Agent</option>
                      </select>
                    ) : (
                      <span className="capitalize text-slate-600 dark:text-slate-400">
                        {agent.role.replace('_', ' ')}
                      </span>
                    )}
                  </td>
                  <td className="py-3 px-4 text-slate-700 dark:text-slate-300">{agent.team}</td>
                  <td className="py-3 px-4">
                    <span
                      className={`font-medium capitalize ${
                        agent.status === 'online'
                          ? 'text-emerald-700 dark:text-emerald-300'
                          : agent.status === 'busy'
                          ? 'text-amber-700 dark:text-amber-400'
                          : 'text-slate-400 dark:text-slate-500'
                      }`}
                    >
                      {agent.status}
                    </span>
                  </td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                    {agent.resolvedCount}
                  </td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-sky-700 dark:text-sky-300">
                    {agent.callsHandled}
                  </td>
                  <td className="py-3 px-6 text-right font-mono tabular-nums text-slate-600 dark:text-slate-400">
                    {agent.avgFirstResponseSec ? `${agent.avgFirstResponseSec}s` : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Tracked Activity Log Feed */}
      {activityLogs.length > 0 && (
        <div className="card-3d rounded-2xl overflow-hidden">
          <div className="px-6 py-4 border-b border-[#E6EDF6] dark:border-slate-800/80 flex items-center justify-between bg-gradient-to-b from-white dark:from-[#162036] to-[#FAFBFD] dark:to-[#11192A]">
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">Recent Tracked Workspace Activity</h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Real-time audit log of logins, chat transfers, calls, greetings, and outbound
                replies.
              </p>
            </div>
            <span className="text-xs font-mono text-slate-500 dark:text-slate-400">{activityLogs.length} events</span>
          </div>
          <div className="max-h-72 overflow-y-auto divide-y divide-[#EEF3F9] dark:divide-slate-800/80 bg-white dark:bg-[#11192A]">
            {activityLogs.slice(0, 30).map((log) => (
              <div
                key={log.id}
                className="px-6 py-2.5 flex items-center justify-between gap-4 text-xs hover:bg-[#F7FAFE] dark:hover:bg-slate-800/60"
              >
                <div className="min-w-0">
                  <p className="font-medium text-slate-800 dark:text-slate-200 truncate">{log.details}</p>
                  <p className="text-[11px] text-slate-400 dark:text-slate-500">
                    {log.actorName} ({log.actorRole.replace('_', ' ')}) ·{' '}
                    {log.type.replace(/_/g, ' ')}
                  </p>
                </div>
                <span className="text-[11px] font-mono text-slate-400 dark:text-slate-500 shrink-0 whitespace-nowrap">
                  {new Date(log.timestamp).toLocaleString([], {
                    month: 'short',
                    day: 'numeric',
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
