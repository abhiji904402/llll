import React, { useEffect, useMemo, useState } from 'react';
import { RefreshCw, Send, Upload, Users, Calendar, Play, Search } from 'lucide-react';
import {
  getApprovedTemplatesWithFallback,
  getTemplateVariableCount,
  renderTemplateBody,
} from './InboxModals';
import type { BroadcastCampaign, Contact, MessageTemplate } from '../types';

interface CampaignsManagerProps {
  templates: MessageTemplate[];
  campaigns: BroadcastCampaign[];
  contacts: Contact[];
  onSyncTemplates: () => Promise<void>;
  onLaunchCampaign: (params: {
    name: string;
    template: MessageTemplate;
    targetSummary: string;
    recipients: Array<{ phone: string; name: string; variables: string[] }>;
    scheduledAt?: number;
  }) => Promise<void>;
  onRunScheduledCampaign: (campaign: BroadcastCampaign) => Promise<void>;
}

export const CampaignsManager: React.FC<CampaignsManagerProps> = ({
  templates,
  campaigns,
  contacts,
  onSyncTemplates,
  onLaunchCampaign,
  onRunScheduledCampaign,
}) => {
  const [syncing, setSyncing] = useState(false);
  const [launching, setLaunching] = useState(false);
  const [runningCampId, setRunningCampId] = useState<string | null>(null);
  const [campaignName, setCampaignName] = useState('');
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>('');
  const [audienceMode, setAudienceMode] = useState<'tags' | 'csv'>('tags');
  const [selectedTag, setSelectedTag] = useState<string>('ALL');
  const [csvRecipients, setCsvRecipients] = useState<
    Array<{ phone: string; name: string; extra: string }>
  >([]);
  const [var1Mode, setVar1Mode] = useState<'contact_name' | 'custom'>('contact_name');
  const [varValues, setVarValues] = useState<string[]>(['Valued Partner', 'Nov 30, 2026']);
  const [scheduleEnabled, setScheduleEnabled] = useState(false);
  const [scheduleDatetime, setScheduleDatetime] = useState('');

  // Filters for templates & campaign history
  const [templateStatusFilter, setTemplateStatusFilter] = useState<
    'ALL' | 'APPROVED' | 'PENDING' | 'REJECTED'
  >('ALL');
  const [templateSearch, setTemplateSearch] = useState('');
  const [campaignStatusFilter, setCampaignStatusFilter] = useState<
    'ALL' | 'scheduled' | 'running' | 'completed' | 'failed'
  >('ALL');

  const approvedTemplates = useMemo(
    () => getApprovedTemplatesWithFallback(templates),
    [templates]
  );

  useEffect(() => {
    if (!selectedTemplateId && approvedTemplates.length > 0) {
      setSelectedTemplateId(approvedTemplates[0].id);
    }
  }, [approvedTemplates, selectedTemplateId]);

  const selectedTemplate =
    approvedTemplates.find((t) => t.id === selectedTemplateId) || approvedTemplates[0] || null;

  const varCount = useMemo(
    () => getTemplateVariableCount(selectedTemplate),
    [selectedTemplate]
  );

  useEffect(() => {
    setVarValues((prev) =>
      Array.from({ length: varCount }, (_, idx) => {
        if (prev[idx] !== undefined) return prev[idx];
        return idx === 0 ? 'Valued Partner' : idx === 1 ? 'Nov 30, 2026' : `Value ${idx + 1}`;
      })
    );
  }, [varCount]);

  const allTags = useMemo(() => {
    const set = new Set<string>();
    contacts.forEach((c) => c.tags.forEach((t) => set.add(t)));
    return Array.from(set);
  }, [contacts]);

  const tagMatchedContacts = useMemo(() => {
    if (selectedTag === 'ALL') return contacts;
    return contacts.filter((c) => c.tags.includes(selectedTag));
  }, [contacts, selectedTag]);

  const filteredTemplatesList = useMemo(() => {
    const q = templateSearch.trim().toLowerCase();
    return templates.filter((tpl) => {
      if (templateStatusFilter !== 'ALL' && tpl.status !== templateStatusFilter) return false;
      if (!q) return true;
      return (
        tpl.name.toLowerCase().includes(q) ||
        tpl.category.toLowerCase().includes(q) ||
        tpl.bodyText.toLowerCase().includes(q)
      );
    });
  }, [templates, templateStatusFilter, templateSearch]);

  const filteredCampaigns = useMemo(() => {
    return [...campaigns]
      .sort((a, b) => (b.scheduledAt || 0) - (a.scheduledAt || 0))
      .filter((c) => campaignStatusFilter === 'ALL' || c.status === campaignStatusFilter);
  }, [campaigns, campaignStatusFilter]);

  const handleCsvUpload = (e: React.ChangeEvent<HTMLInputElement>): void => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result || '');
      const lines = text
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);

      const parsed: Array<{ phone: string; name: string; extra: string }> = [];
      for (let i = 0; i < lines.length; i += 1) {
        const cols = lines[i].split(',').map((c) => c.trim().replace(/^"|"$/g, ''));
        if (i === 0 && cols[0].toLowerCase().includes('phone')) continue;
        if (cols[0] && /\d{6,}/.test(cols[0])) {
          parsed.push({
            phone: cols[0],
            name: cols[1] || 'Customer',
            extra: cols[2] || varValues[1] || '',
          });
        }
      }
      setCsvRecipients(parsed);
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const handleSync = async (): Promise<void> => {
    setSyncing(true);
    try {
      await onSyncTemplates();
    } finally {
      setSyncing(false);
    }
  };

  const buildRecipientVariables = (contactName: string, csvExtra?: string): string[] => {
    if (varCount === 0) return [];
    return Array.from({ length: varCount }, (_, idx) => {
      if (idx === 0) {
        return var1Mode === 'contact_name' ? contactName : varValues[0] || contactName;
      }
      if (idx === 1 && csvExtra) return csvExtra;
      return varValues[idx] || '';
    });
  };

  const handleCreateCampaign = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (!selectedTemplate || !campaignName.trim() || launching) return;

    const recipients =
      audienceMode === 'csv'
        ? csvRecipients.map((r) => ({
            phone: r.phone,
            name: r.name,
            variables: buildRecipientVariables(r.name, r.extra),
          }))
        : tagMatchedContacts.map((c) => ({
            phone: c.phone,
            name: c.name,
            variables: buildRecipientVariables(c.name),
          }));

    if (recipients.length === 0) return;

    setLaunching(true);
    try {
      await onLaunchCampaign({
        name: campaignName.trim(),
        template: selectedTemplate,
        targetSummary:
          audienceMode === 'csv'
            ? `CSV Import (${recipients.length} contacts)`
            : selectedTag === 'ALL'
            ? `All CRM Contacts (${recipients.length})`
            : `Tag: ${selectedTag} (${recipients.length})`,
        recipients,
        scheduledAt:
          scheduleEnabled && scheduleDatetime ? new Date(scheduleDatetime).getTime() : undefined,
      });
      setCampaignName('');
      setScheduleEnabled(false);
      setScheduleDatetime('');
    } finally {
      setLaunching(false);
    }
  };

  const handleRunNow = async (camp: BroadcastCampaign): Promise<void> => {
    if (runningCampId) return;
    setRunningCampId(camp.id);
    try {
      await onRunScheduledCampaign(camp);
    } finally {
      setRunningCampId(null);
    }
  };

  const previewVariables = useMemo(
    () => buildRecipientVariables('Ananya Deshmukh'),
    [varCount, var1Mode, varValues]
  );

  const renderedPreview = selectedTemplate
    ? renderTemplateBody(selectedTemplate.bodyText, previewVariables)
    : '';

  return (
    <div className="space-y-6">
      {/* Top Row: Campaign Creator + Live Template Sync */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <form
          onSubmit={(e) => void handleCreateCampaign(e)}
          className="lg:col-span-7 card-3d rounded-2xl p-6 space-y-5"
        >
          <div className="flex items-center justify-between border-b border-[#E6EDF6] dark:border-slate-800/80 pb-4 gap-3">
            <div>
              <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">Create Broadcast Campaign</h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Rate-limited direct Meta Cloud API template dispatch queue.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void handleSync()}
              disabled={syncing}
              className="btn-4d-white inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-sky-700 dark:text-sky-300 rounded-xl cursor-pointer whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
              {syncing ? 'Syncing WABA...' : 'Sync Meta Templates'}
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                Campaign Name
              </label>
              <input
                type="text"
                required
                value={campaignName}
                onChange={(e) => setCampaignName(e.target.value)}
                placeholder="e.g., December Enterprise Upgrade Notice"
                className="input-3d w-full px-3.5 py-2 text-xs rounded-xl"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                Approved Meta Template
              </label>
              <select
                value={selectedTemplate?.id || ''}
                onChange={(e) => setSelectedTemplateId(e.target.value)}
                className="input-3d w-full px-3.5 py-2 text-xs font-mono rounded-xl"
              >
                {approvedTemplates.map((tpl) => (
                  <option key={tpl.id} value={tpl.id}>
                    {tpl.name} ({tpl.category} · {tpl.language})
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Audience Source Selector */}
          <div className="space-y-3">
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">Audience Selection</label>
            <div className="segmented-3d-track inline-flex p-1 rounded-xl gap-1">
              <button
                type="button"
                onClick={() => setAudienceMode('tags')}
                className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs rounded-lg cursor-pointer whitespace-nowrap ${
                  audienceMode === 'tags'
                    ? 'segmented-3d-tab-active'
                    : 'segmented-3d-tab font-medium'
                }`}
              >
                <Users className="w-3.5 h-3.5" />
                CRM Contacts by Tag
              </button>
              <button
                type="button"
                onClick={() => setAudienceMode('csv')}
                className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs rounded-lg cursor-pointer whitespace-nowrap ${
                  audienceMode === 'csv'
                    ? 'segmented-3d-tab-active'
                    : 'segmented-3d-tab font-medium'
                }`}
              >
                <Upload className="w-3.5 h-3.5" />
                Upload CSV File
              </button>
            </div>

            {audienceMode === 'tags' ? (
              <div className="flex items-center gap-3">
                <select
                  value={selectedTag}
                  onChange={(e) => setSelectedTag(e.target.value)}
                  className="input-3d flex-1 px-3.5 py-2 text-xs rounded-xl"
                >
                  <option value="ALL">All CRM Contacts ({contacts.length})</option>
                  {allTags.map((tag) => (
                    <option key={tag} value={tag}>
                      Tag: {tag}
                    </option>
                  ))}
                </select>
                <span className="text-xs font-mono tabular-nums text-slate-600 dark:text-slate-400 whitespace-nowrap">
                  {tagMatchedContacts.length} recipients ready
                </span>
              </div>
            ) : (
              <div className="well-3d p-4 border-dashed border-sky-300 dark:border-sky-500/45 rounded-xl flex items-center justify-between gap-3">
                <div>
                  <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                    Upload CSV (<span className="font-mono">phone,name,variable2</span>)
                  </p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                    {csvRecipients.length > 0
                      ? `${csvRecipients.length} valid phone rows parsed`
                      : 'Example row: +919820144210,Ananya,QT-2026'}
                  </p>
                </div>
                <label className="btn-4d-white px-3.5 py-2 text-xs font-semibold text-sky-700 dark:text-sky-300 rounded-xl cursor-pointer whitespace-nowrap">
                  Choose CSV
                  <input
                    type="file"
                    accept=".csv,text/csv"
                    onChange={handleCsvUpload}
                    className="hidden"
                  />
                </label>
              </div>
            )}
          </div>

          {/* Dynamic Variable Mapping */}
          <div className="pt-3 border-t border-[#E6EDF6] dark:border-slate-800/80">
            {varCount === 0 ? (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Selected template <span className="font-mono text-slate-800 dark:text-slate-200">{selectedTemplate?.name}</span>{' '}
                has no dynamic variables—ready for direct Meta dispatch.
              </p>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {Array.from({ length: varCount }, (_, idx) => (
                  <div key={idx}>
                    <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                      Variable <span className="font-mono text-sky-700 dark:text-sky-300">{`{{${idx + 1}}}`}</span>{' '}
                      {idx === 0 ? 'Mapping' : 'Value'}
                    </label>
                    {idx === 0 ? (
                      <div className="flex gap-2">
                        <select
                          value={var1Mode}
                          onChange={(e) =>
                            setVar1Mode(e.target.value as 'contact_name' | 'custom')
                          }
                          className="input-3d px-2.5 py-2 text-xs rounded-xl"
                        >
                          <option value="contact_name">Contact Name</option>
                          <option value="custom">Static Text</option>
                        </select>
                        {var1Mode === 'custom' && (
                          <input
                            type="text"
                            value={varValues[0] || ''}
                            onChange={(e) =>
                              setVarValues((prev) => {
                                const next = [...prev];
                                next[0] = e.target.value;
                                return next;
                              })
                            }
                            className="input-3d flex-1 px-3 py-2 text-xs rounded-xl"
                          />
                        )}
                      </div>
                    ) : (
                      <input
                        type="text"
                        value={varValues[idx] || ''}
                        onChange={(e) =>
                          setVarValues((prev) => {
                            const next = [...prev];
                            next[idx] = e.target.value;
                            return next;
                          })
                        }
                        className="input-3d w-full px-3.5 py-2 text-xs rounded-xl"
                      />
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Schedule & Launch */}
          <div className="flex flex-wrap items-center justify-between gap-4 pt-4 border-t border-[#E6EDF6] dark:border-slate-800/80">
            <div className="flex items-center gap-3">
              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={scheduleEnabled}
                  onChange={(e) => setScheduleEnabled(e.target.checked)}
                  className="accent-sky-600"
                />
                <Calendar className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
                Schedule for later
              </label>
              {scheduleEnabled && (
                <input
                  type="datetime-local"
                  required={scheduleEnabled}
                  value={scheduleDatetime}
                  onChange={(e) => setScheduleDatetime(e.target.value)}
                  className="input-3d px-3 py-1.5 text-xs font-mono rounded-xl"
                />
              )}
            </div>

            <button
              type="submit"
              disabled={
                launching ||
                !campaignName.trim() ||
                !selectedTemplate ||
                (scheduleEnabled && !scheduleDatetime) ||
                (audienceMode === 'csv'
                  ? csvRecipients.length === 0
                  : tagMatchedContacts.length === 0)
              }
              className="btn-4d-primary inline-flex items-center gap-2 px-5 py-2.5 text-xs font-semibold disabled:opacity-40 rounded-xl cursor-pointer whitespace-nowrap"
            >
              <Send className="w-3.5 h-3.5" />
              {launching
                ? 'Dispatching Queue...'
                : scheduleEnabled
                ? 'Schedule Broadcast'
                : 'Send Broadcast Now'}
            </button>
          </div>
        </form>

        {/* Live WhatsApp Template Preview & WABA Library */}
        <div className="lg:col-span-5 card-3d rounded-2xl p-6 flex flex-col justify-between gap-5">
          <div>
            <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 mb-1">WhatsApp Template Preview</h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mb-4">
              {varCount > 0
                ? `Live rendering with ${varCount} dynamic placeholder${varCount > 1 ? 's' : ''}.`
                : 'Live preview of your selected Meta template.'}
            </p>

            {selectedTemplate ? (
              <div className="p-4 well-3d rounded-2xl">
                <div className="card-3d rounded-xl p-4 space-y-2 max-w-sm">
                  {selectedTemplate.headerText && (
                    <p className="text-xs font-bold text-slate-900 dark:text-slate-100">
                      {selectedTemplate.headerText}
                    </p>
                  )}
                  <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed whitespace-pre-wrap">
                    {renderedPreview}
                  </p>
                  {selectedTemplate.footerText && (
                    <p className="text-[11px] text-slate-400 dark:text-slate-500 pt-1">{selectedTemplate.footerText}</p>
                  )}
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-3 font-mono">
                  {selectedTemplate.name} · {selectedTemplate.language} · {selectedTemplate.status}
                </p>
              </div>
            ) : (
              <p className="text-xs text-slate-400 dark:text-slate-500">Sync WABA templates to preview.</p>
            )}
          </div>

          <div className="pt-4 border-t border-[#E6EDF6] dark:border-slate-800/80 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                Synced WABA Templates ({filteredTemplatesList.length}/{templates.length})
              </p>
              <select
                value={templateStatusFilter}
                onChange={(e) =>
                  setTemplateStatusFilter(
                    e.target.value as 'ALL' | 'APPROVED' | 'PENDING' | 'REJECTED'
                  )
                }
                className="input-3d px-2.5 py-1 text-[11px] rounded-lg"
              >
                <option value="ALL">All Statuses</option>
                <option value="APPROVED">Approved</option>
                <option value="PENDING">Pending</option>
                <option value="REJECTED">Rejected</option>
              </select>
            </div>

            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={templateSearch}
                onChange={(e) => setTemplateSearch(e.target.value)}
                placeholder="Search synced templates..."
                className="input-3d w-full pl-8 pr-3 py-1.5 text-xs rounded-xl"
              />
            </div>

            <div className="space-y-1.5 max-h-56 overflow-y-auto pr-0.5 pt-0.5">
              {filteredTemplatesList.length === 0 ? (
                <p className="py-4 text-center text-xs text-slate-400 dark:text-slate-500">
                  No templates match your filter.
                </p>
              ) : (
                filteredTemplatesList.map((tpl) => {
                  const isApproved = String(tpl.status || '').toUpperCase() === 'APPROVED';
                  const isSelected = selectedTemplate?.id === tpl.id;
                  return (
                    <button
                      key={tpl.id}
                      type="button"
                      onClick={() => {
                        if (isApproved) {
                          setSelectedTemplateId(tpl.id);
                        }
                      }}
                      title={
                        isApproved
                          ? `Click to select "${tpl.name}" for this campaign`
                          : `Meta status is ${tpl.status}. Only APPROVED templates can be sent.`
                      }
                      className={`w-full text-left py-2.5 px-3 flex items-center justify-between text-xs gap-2 rounded-xl transition-all ${
                        isSelected
                          ? 'nav-tab-3d-active'
                          : isApproved
                          ? 'bg-white dark:bg-[#11192A] border border-[#E6EDF6] dark:border-slate-800/80 hover:border-sky-300 dark:hover:border-sky-500/50 hover:bg-[#FAFDFE] dark:hover:bg-slate-800/60 cursor-pointer'
                          : 'bg-[#FAFBFD] dark:bg-[#0B1222] border border-transparent opacity-60 cursor-not-allowed'
                      }`}
                    >
                      <div className="min-w-0">
                        <p className="font-mono font-semibold text-slate-900 dark:text-slate-100 truncate">
                          {tpl.name}
                        </p>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">
                          {tpl.category} · {tpl.language}
                          {!isApproved ? ' · Meta approval required' : ''}
                        </p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        {isSelected && (
                          <span className="text-[10px] font-bold text-sky-700 dark:text-sky-300">
                            Selected ·
                          </span>
                        )}
                        <span
                          className={`text-[11px] font-semibold ${
                            tpl.status === 'APPROVED'
                              ? 'text-emerald-700 dark:text-emerald-300'
                              : tpl.status === 'REJECTED'
                              ? 'text-red-600 dark:text-rose-400'
                              : 'text-amber-700 dark:text-amber-400'
                          }`}
                        >
                          {tpl.status}
                        </span>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Campaign Delivery Analytics Ledger */}
      <div className="card-3d rounded-2xl overflow-hidden">
        <div className="px-6 py-4 border-b border-[#E6EDF6] dark:border-slate-800/80 bg-gradient-to-b from-white dark:from-[#162036] to-[#FAFBFD] dark:to-[#11192A] flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">Broadcast Campaign Analytics</h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Live delivery tracking and scheduled campaign controls.
            </p>
          </div>
          <div className="flex items-center gap-3 flex-wrap">
            <div className="segmented-3d-track inline-flex p-1 rounded-xl gap-1">
              {(['ALL', 'scheduled', 'running', 'completed', 'failed'] as const).map((status) => (
                <button
                  key={status}
                  type="button"
                  onClick={() => setCampaignStatusFilter(status)}
                  className={`px-3 py-1 text-[11px] rounded-lg capitalize cursor-pointer whitespace-nowrap ${
                    campaignStatusFilter === status
                      ? 'segmented-3d-tab-active'
                      : 'segmented-3d-tab font-medium'
                  }`}
                >
                  {status === 'ALL' ? 'All' : status}
                </button>
              ))}
            </div>
            <span className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
              {filteredCampaigns.length} campaigns
            </span>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#E6EDF6] dark:border-slate-800/80 bg-[#FAFBFD] dark:bg-[#0B1222] text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                <th className="py-3 px-6">Campaign</th>
                <th className="py-3 px-4">Template</th>
                <th className="py-3 px-4">Audience</th>
                <th className="py-3 px-4 text-right">Sent</th>
                <th className="py-3 px-4 text-right">Delivered</th>
                <th className="py-3 px-4 text-right">Read</th>
                <th className="py-3 px-4 text-right">Failed</th>
                <th className="py-3 px-6 text-right">Status &amp; Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EEF3F9] dark:divide-slate-800/80 text-xs bg-white dark:bg-[#11192A]">
              {filteredCampaigns.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-10 text-center text-slate-500 dark:text-slate-400">
                    No broadcast campaigns match this status filter.
                  </td>
                </tr>
              ) : (
                filteredCampaigns.map((camp) => (
                  <tr key={camp.id} className="hover:bg-[#F7FAFE] dark:hover:bg-slate-800/60 transition-colors">
                    <td className="py-3 px-6">
                      <p className="font-semibold text-slate-900 dark:text-slate-100">{camp.name}</p>
                      {camp.scheduledAt && (
                        <p className="text-[11px] font-mono tabular-nums text-slate-400 dark:text-slate-500 mt-0.5">
                          Scheduled:{' '}
                          {new Date(camp.scheduledAt).toLocaleString([], {
                            month: 'short',
                            day: '2-digit',
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </p>
                      )}
                    </td>
                    <td className="py-3 px-4 font-mono text-slate-600 dark:text-slate-400">{camp.templateName}</td>
                    <td className="py-3 px-4 text-slate-600 dark:text-slate-400">
                      {camp.targetSummary || `${camp.recipientCount} contacts`}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-900 dark:text-slate-100">
                      {camp.sentCount}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-300">
                      {camp.deliveredCount}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-sky-700 dark:text-sky-300">
                      {camp.readCount}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-red-600 dark:text-rose-400">
                      {camp.failedCount}
                    </td>
                    <td className="py-3 px-6 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-2 justify-end">
                        <span
                          className={`font-medium capitalize ${
                            camp.status === 'completed'
                              ? 'text-emerald-700 dark:text-emerald-300'
                              : camp.status === 'failed'
                              ? 'text-red-600 dark:text-rose-400'
                              : camp.status === 'running'
                              ? 'text-sky-700 dark:text-sky-300'
                              : 'text-amber-700 dark:text-amber-400'
                          }`}
                        >
                          {camp.status}
                        </span>
                        {camp.status === 'scheduled' && (
                          <button
                            type="button"
                            disabled={runningCampId === camp.id}
                            onClick={() => void handleRunNow(camp)}
                            className="btn-4d-white inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-sky-700 dark:text-sky-300 rounded-lg cursor-pointer disabled:opacity-50"
                          >
                            <Play className="w-3 h-3" />
                            {runningCampId === camp.id ? 'Starting...' : 'Run Now'}
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
