import React, { useMemo, useState } from 'react';
import {
  PhoneIncoming,
  PhoneOutgoing,
  PhoneMissed,
  PhoneCall,
  Search,
  Download,
  FileAudio,
  StickyNote,
  Check,
  X,
} from 'lucide-react';
import { isSafeHttpUrl } from './InboxModals';
import type { CallLog, Contact } from '../types';

interface CallLogsViewProps {
  isAdmin?: boolean;
  callLogs: CallLog[];
  contacts: Contact[];
  onCallBack: (phone: string, name: string, contactId?: string) => void;
  onSimulateIncomingCall: () => Promise<void>;
  onUpdateCallLog: (
    callLogId: string,
    patch: { notes?: string; recordingUrl?: string }
  ) => Promise<void>;
  onToast: (message: string, tone?: 'info' | 'success' | 'error') => void;
}

type CallFilter = 'all' | 'inbound' | 'outbound' | 'answered' | 'missed';

function formatDuration(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function escapeCsvCell(val: string | number | undefined): string {
  const str = String(val ?? '');
  if (/[",\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export const CallLogsView: React.FC<CallLogsViewProps> = ({
  isAdmin = false,
  callLogs,
  contacts,
  onCallBack,
  onSimulateIncomingCall,
  onUpdateCallLog,
  onToast,
}) => {
  const [filter, setFilter] = useState<CallFilter>('all');
  const [agentFilter, setAgentFilter] = useState<string>('ALL');
  const [queryText, setQueryText] = useState('');
  const [editingCallId, setEditingCallId] = useState<string | null>(null);
  const [notesDraft, setNotesDraft] = useState('');
  const [recordingDraft, setRecordingDraft] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);

  const uniqueAgents = useMemo(() => {
    const names = new Set<string>();
    callLogs.forEach((c) => {
      if (c.agentName) names.add(c.agentName);
    });
    return Array.from(names).sort();
  }, [callLogs]);

  const filtered = useMemo(() => {
    const q = queryText.trim().toLowerCase();
    return [...callLogs]
      .sort((a, b) => b.startedAt - a.startedAt)
      .filter((c) => {
        if (filter === 'inbound' && c.direction !== 'inbound') return false;
        if (filter === 'outbound' && c.direction !== 'outbound') return false;
        if (filter === 'answered' && c.status !== 'ended' && c.status !== 'answered') return false;
        if (filter === 'missed' && c.status !== 'missed' && c.status !== 'rejected') return false;
        if (agentFilter !== 'ALL' && (c.agentName || 'Unassigned') !== agentFilter) return false;
        if (!q) return true;
        return (
          c.contactName.toLowerCase().includes(q) ||
          c.contactPhone.toLowerCase().includes(q) ||
          (c.agentName || '').toLowerCase().includes(q) ||
          (c.notes || '').toLowerCase().includes(q)
        );
      });
  }, [callLogs, filter, agentFilter, queryText]);

  const totalCalls = callLogs.length;
  const answeredCalls = callLogs.filter((c) => c.status === 'ended' || c.status === 'answered');
  const missedCalls = callLogs.filter((c) => c.status === 'missed' || c.status === 'rejected');
  const avgDurationSec =
    answeredCalls.length > 0
      ? Math.round(answeredCalls.reduce((sum, c) => sum + c.durationSec, 0) / answeredCalls.length)
      : 0;

  const startEditing = (call: CallLog): void => {
    setEditingCallId(call.id);
    setNotesDraft(call.notes || '');
    setRecordingDraft(call.recordingUrl || '');
  };

  const handleSaveEdit = async (callId: string): Promise<void> => {
    const trimmedRec = recordingDraft.trim();
    if (trimmedRec && !isSafeHttpUrl(trimmedRec)) {
      onToast('Recording URL must start with https://, http://, or /.', 'error');
      return;
    }
    setSavingEdit(true);
    try {
      await onUpdateCallLog(callId, {
        notes: notesDraft.trim().slice(0, 500),
        recordingUrl: trimmedRec.slice(0, 1024),
      });
      setEditingCallId(null);
      onToast('Call notes and recording saved.', 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to save call details', 'error');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleExportCsv = (): void => {
    if (filtered.length === 0) {
      onToast('No call records to export.', 'info');
      return;
    }
    const headers = [
      'Call ID',
      'Contact Name',
      'Phone',
      'Direction',
      'Agent',
      'Status',
      'Duration (sec)',
      'Started At',
      'Recording URL',
      'Notes',
    ];
    const rows = filtered.map((c) =>
      [
        c.callId,
        c.contactName,
        c.contactPhone,
        c.direction,
        c.agentName || 'Unassigned',
        c.status,
        c.durationSec,
        new Date(c.startedAt).toISOString(),
        c.recordingUrl || '',
        c.notes || '',
      ]
        .map(escapeCsvCell)
        .join(',')
    );
    const csvContent = [headers.join(','), ...rows].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `voxcloud-call-logs-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    URL.revokeObjectURL(url);
    onToast(`Exported ${filtered.length} call records to CSV.`, 'success');
  };

  return (
    <div className="space-y-6">
      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-5">
        <div className="card-3d-lift rounded-2xl p-5">
          <p className="text-xs text-slate-500 dark:text-slate-400 font-medium">Total WhatsApp Calls</p>
          <p className="text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100 mt-2">
            {totalCalls}
          </p>
        </div>
        <div className="card-3d-lift rounded-2xl p-5">
          <p className="text-xs text-slate-500 dark:text-slate-400 font-medium">Answered Calls</p>
          <p className="text-2xl font-bold font-mono tabular-nums text-emerald-700 dark:text-emerald-300 mt-2">
            {answeredCalls.length}
          </p>
        </div>
        <div className="card-3d-lift rounded-2xl p-5">
          <p className="text-xs text-slate-500 dark:text-slate-400 font-medium">Missed / Rejected</p>
          <p className="text-2xl font-bold font-mono tabular-nums text-red-600 dark:text-rose-400 mt-2">
            {missedCalls.length}
          </p>
        </div>
        <div className="card-3d-lift rounded-2xl p-5">
          <p className="text-xs text-slate-500 dark:text-slate-400 font-medium">Avg Talk Duration</p>
          <p className="text-2xl font-bold font-mono tabular-nums text-sky-700 dark:text-sky-300 mt-2">
            {formatDuration(avgDurationSec)}
          </p>
        </div>
      </div>

      {/* Table Container */}
      <div className="card-3d rounded-2xl overflow-hidden">
        <div className="px-6 py-4 border-b border-[#E6EDF6] dark:border-slate-800/80 bg-gradient-to-b from-white dark:from-[#162036] to-[#FAFBFD] dark:to-[#11192A] flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <div className="segmented-3d-track inline-flex p-1 rounded-xl gap-1">
              {(
                [
                  ['all', 'All Calls'],
                  ['inbound', 'Inbound'],
                  ['outbound', 'Outbound'],
                  ['answered', 'Answered'],
                  ['missed', 'Missed'],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setFilter(key)}
                  className={`px-3 py-1.5 text-xs rounded-lg cursor-pointer whitespace-nowrap ${
                    filter === key
                      ? 'segmented-3d-tab-active'
                      : 'segmented-3d-tab font-medium'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <select
              value={agentFilter}
              onChange={(e) => setAgentFilter(e.target.value)}
              className="input-3d px-3 py-1.5 text-xs rounded-xl"
            >
              <option value="ALL">All Agents</option>
              {uniqueAgents.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>

            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={queryText}
                onChange={(e) => setQueryText(e.target.value)}
                placeholder="Search contact, phone, notes..."
                className="input-3d pl-8 pr-3 py-1.5 text-xs rounded-xl"
              />
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={handleExportCsv}
              className="btn-4d-white inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-700 dark:text-slate-300 rounded-xl cursor-pointer whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              Export CSV
            </button>

            {isAdmin && (
              <button
                type="button"
                onClick={() => void onSimulateIncomingCall()}
                className="btn-4d-primary inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-xl cursor-pointer whitespace-nowrap"
              >
                <PhoneIncoming className="w-3.5 h-3.5" />
                Trigger Test Incoming Call
              </button>
            )}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#E6EDF6] dark:border-slate-800/80 bg-[#FAFBFD] dark:bg-[#0B1222] text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                <th className="py-3 px-6">Contact</th>
                <th className="py-3 px-4">Direction</th>
                <th className="py-3 px-4">Agent</th>
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-4">Recording &amp; Notes</th>
                <th className="py-3 px-4 text-right">Duration</th>
                <th className="py-3 px-4 text-right">Timestamp</th>
                <th className="py-3 px-6 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EEF3F9] dark:divide-slate-800/80 text-xs bg-white dark:bg-[#11192A]">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-10 text-center text-slate-500 dark:text-slate-400">
                    No call records match your current filter.
                  </td>
                </tr>
              ) : (
                filtered.map((call) => {
                  const matchedContact = contacts.find(
                    (c) =>
                      c.id === call.contactId ||
                      c.phone.replace(/[^\d]/g, '') === call.contactPhone.replace(/[^\d]/g, '')
                  );
                  const isEditing = editingCallId === call.id;
                  const safeRec = isSafeHttpUrl(call.recordingUrl) ? call.recordingUrl : undefined;

                  return (
                    <tr key={call.id} className="hover:bg-[#F7FAFE] dark:hover:bg-slate-800/60 transition-colors align-top">
                      <td className="py-3 px-6">
                        <p className="font-semibold text-slate-900 dark:text-slate-100">{call.contactName}</p>
                        <p className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                          {call.contactPhone}
                        </p>
                      </td>
                      <td className="py-3 px-4">
                        <span className="inline-flex items-center gap-1.5 text-slate-700 dark:text-slate-300 capitalize">
                          {call.direction === 'inbound' ? (
                            <PhoneIncoming className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400" />
                          ) : (
                            <PhoneOutgoing className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                          )}
                          {call.direction}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-slate-700 dark:text-slate-300">{call.agentName || 'Unassigned'}</td>
                      <td className="py-3 px-4">
                        <span
                          className={`inline-flex items-center gap-1 font-medium capitalize ${
                            call.status === 'missed' || call.status === 'rejected'
                              ? 'text-red-600 dark:text-rose-400'
                              : 'text-emerald-700 dark:text-emerald-300'
                          }`}
                        >
                          {(call.status === 'missed' || call.status === 'rejected') && (
                            <PhoneMissed className="w-3.5 h-3.5" />
                          )}
                          {call.status}
                        </span>
                      </td>
                      <td className="py-3 px-4 min-w-[230px]">
                        {isEditing ? (
                          <div className="space-y-1.5">
                            <input
                              type="url"
                              value={recordingDraft}
                              onChange={(e) => setRecordingDraft(e.target.value)}
                              placeholder="https://... audio recording URL"
                              className="input-3d w-full px-2.5 py-1.5 text-[11px] font-mono rounded-lg"
                            />
                            <input
                              type="text"
                              value={notesDraft}
                              maxLength={500}
                              onChange={(e) => setNotesDraft(e.target.value)}
                              placeholder="Post-call summary notes..."
                              className="input-3d w-full px-2.5 py-1.5 text-[11px] rounded-lg"
                            />
                            <div className="flex items-center gap-2 pt-0.5">
                              <button
                                type="button"
                                disabled={savingEdit}
                                onClick={() => void handleSaveEdit(call.id)}
                                className="btn-4d-primary inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold rounded-lg cursor-pointer"
                              >
                                <Check className="w-3 h-3" />
                                {savingEdit ? 'Saving...' : 'Save'}
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditingCallId(null)}
                                className="btn-4d-white inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-slate-600 dark:text-slate-400 rounded-lg cursor-pointer"
                              >
                                <X className="w-3 h-3" />
                                Cancel
                              </button>
                            </div>
                          </div>
                        ) : (
                          <div className="space-y-1">
                            {safeRec && (
                              <audio controls src={safeRec} className="h-8 w-48 max-w-full" />
                            )}
                            {call.notes && (
                              <p className="text-[11px] text-slate-600 dark:text-slate-400 leading-snug max-w-xs">
                                {call.notes}
                              </p>
                            )}
                            <button
                              type="button"
                              onClick={() => startEditing(call)}
                              className="inline-flex items-center gap-1 text-[11px] font-semibold text-sky-700 dark:text-sky-300 hover:underline cursor-pointer"
                            >
                              {safeRec ? (
                                <StickyNote className="w-3 h-3" />
                              ) : (
                                <FileAudio className="w-3 h-3" />
                              )}
                              {call.notes || safeRec ? 'Edit Notes / Audio' : '+ Add Notes / Recording'}
                            </button>
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-900 dark:text-slate-100">
                        {formatDuration(call.durationSec)}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                        {new Date(call.startedAt).toLocaleString([], {
                          month: 'short',
                          day: '2-digit',
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </td>
                      <td className="py-3 px-6 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() =>
                            onCallBack(call.contactPhone, call.contactName, matchedContact?.id)
                          }
                          className="btn-4d-white inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-sky-700 dark:text-sky-300 rounded-xl cursor-pointer whitespace-nowrap"
                        >
                          <PhoneCall className="w-3.5 h-3.5" />
                          Call Back
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
