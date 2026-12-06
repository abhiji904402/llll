import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  X,
  RefreshCw,
  Send,
  FileText,
  Image as ImageIcon,
  Video,
  Upload,
  Link2,
  MessageSquarePlus,
  LayoutTemplate,
  CheckCircle2,
} from 'lucide-react';
import { apiFetch, registerLocalMediaBlob } from '../lib/api';
import type { MessageTemplate } from '../types';

export const HELLO_WORLD_FALLBACK: MessageTemplate = {
  id: 'builtin_hello_world',
  ownerId: 'system',
  memberIds: [],
  name: 'hello_world',
  category: 'UTILITY',
  language: 'en_US',
  status: 'APPROVED',
  headerText: 'Hello World',
  bodyText:
    'Welcome and congratulations!! This message demonstrates your ability to send a WhatsApp message notification from the Cloud API, hosted by Meta.',
  footerText: 'WhatsApp Cloud API',
  variableCount: 0,
};

export function getApprovedTemplatesWithFallback(templates: MessageTemplate[]): MessageTemplate[] {
  const approved = templates.filter(
    (t) => String(t.status || '').toUpperCase() === 'APPROVED'
  );
  // Deduplicate by name + language so duplicate seed/sync docs never break selection
  const dedupMap = new Map<string, MessageTemplate>();
  for (const tpl of approved) {
    const key = `${tpl.name}::${tpl.language || 'en_US'}`;
    const existing = dedupMap.get(key);
    if (!existing || existing.id.startsWith('builtin_') || existing.id.includes('demo')) {
      dedupMap.set(key, tpl);
    }
  }
  const uniqueApproved = Array.from(dedupMap.values());
  const hasHelloWorld = uniqueApproved.some((t) => t.name === 'hello_world');
  const list = hasHelloWorld ? uniqueApproved : [HELLO_WORLD_FALLBACK, ...uniqueApproved];
  return list.sort((a, b) => {
    if (a.name === 'hello_world' && b.name !== 'hello_world') return -1;
    if (b.name === 'hello_world' && a.name !== 'hello_world') return 1;
    const byName = a.name.localeCompare(b.name);
    return byName !== 0 ? byName : a.language.localeCompare(b.language);
  });
}

export function getTemplateVariableLabels(template: MessageTemplate | null): string[] {
  if (!template) return [];
  const rawMatches = Array.from((template.bodyText || '').matchAll(/\{\{([^}]+)\}\}/g))
    .map((m) => m[1].trim())
    .filter(Boolean);

  if (rawMatches.length === 0) {
    const count = Math.max(0, Number(template.variableCount || 0));
    return Array.from({ length: count }, (_, idx) => String(idx + 1));
  }

  const allNumeric = rawMatches.every((token) => /^\d+$/.test(token));
  if (allNumeric) {
    const maxNum = rawMatches.reduce((max, t) => Math.max(max, Number(t) || 0), 0);
    const total = Math.max(maxNum, Number(template.variableCount || 0));
    return Array.from({ length: total }, (_, idx) => String(idx + 1));
  }

  const uniqueOrdered: string[] = [];
  for (const token of rawMatches) {
    if (!uniqueOrdered.includes(token)) uniqueOrdered.push(token);
  }
  const total = Math.max(uniqueOrdered.length, Number(template.variableCount || 0));
  while (uniqueOrdered.length < total) {
    uniqueOrdered.push(String(uniqueOrdered.length + 1));
  }
  return uniqueOrdered;
}

export function getTemplateVariableCount(template: MessageTemplate | null): number {
  return getTemplateVariableLabels(template).length;
}

export function renderTemplateBody(bodyText: string, values: string[]): string {
  const namedOrder: string[] = [];
  return (bodyText || '').replace(/\{\{([^}]+)\}\}/g, (_full, rawToken: string) => {
    const token = rawToken.trim();
    if (/^\d+$/.test(token)) {
      const idx = Number(token) - 1;
      const val = values[idx];
      return val && val.trim().length > 0 ? val.trim() : `{{${token}}}`;
    }
    let idx = namedOrder.indexOf(token);
    if (idx === -1) {
      idx = namedOrder.length;
      namedOrder.push(token);
    }
    const val = values[idx];
    return val && val.trim().length > 0 ? val.trim() : `{{${token}}}`;
  });
}

export function isSafeHttpUrl(url?: string): boolean {
  if (!url) return false;
  const trimmed = url.trim();
  return (
    trimmed.startsWith('https://') ||
    trimmed.startsWith('http://') ||
    trimmed.startsWith('/') ||
    trimmed.startsWith('blob:')
  );
}

interface NewChatModalProps {
  open: boolean;
  templates: MessageTemplate[];
  onClose: () => void;
  onSyncTemplates: () => Promise<void>;
  onSubmit: (params: {
    phone: string;
    name: string;
    messageMode?: 'template' | 'text';
    textBody?: string;
    template?: MessageTemplate;
    variables?: string[];
    templateHeaderMediaUrl?: string;
    renderedBody: string;
  }) => Promise<void>;
}

export const NewChatModal: React.FC<NewChatModalProps> = ({
  open,
  templates,
  onClose,
  onSyncTemplates,
  onSubmit,
}) => {
  const availableTemplates = useMemo(
    () => getApprovedTemplatesWithFallback(templates),
    [templates]
  );

  const [phone, setPhone] = useState('');
  const [name, setName] = useState('');
  const [messageMode, setMessageMode] = useState<'template' | 'text'>('template');
  const [directText, setDirectText] = useState('');
  const [selectedId, setSelectedId] = useState<string>('');
  const [variables, setVariables] = useState<string[]>([]);
  const [headerMediaUrl, setHeaderMediaUrl] = useState('');
  const [syncing, setSyncing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selectedTemplate = useMemo(
    () => availableTemplates.find((t) => t.id === selectedId) || availableTemplates[0] || null,
    [availableTemplates, selectedId]
  );

  const varLabels = useMemo(
    () => getTemplateVariableLabels(selectedTemplate),
    [selectedTemplate]
  );
  const varCount = varLabels.length;
  const needsMediaHeader = Boolean(
    selectedTemplate?.headerFormat &&
      ['IMAGE', 'VIDEO', 'DOCUMENT'].includes(selectedTemplate.headerFormat)
  );

  useEffect(() => {
    if (!open) return;
    setError(null);
    if (!selectedId && availableTemplates[0]) {
      setSelectedId(availableTemplates[0].id);
    }
  }, [open, availableTemplates, selectedId]);

  useEffect(() => {
    setHeaderMediaUrl('');
    setVariables(
      Array.from({ length: varCount }, (_, idx) => {
        if (idx === 0 && name.trim()) return name.trim();
        return selectedTemplate?.sampleValues?.[idx] || '';
      })
    );
  }, [varCount, selectedTemplate?.id, name]);

  if (!open) return null;

  const renderedPreview = selectedTemplate
    ? renderTemplateBody(selectedTemplate.bodyText, variables)
    : '';

  const handleSync = async (): Promise<void> => {
    setSyncing(true);
    try {
      await onSyncTemplates();
    } finally {
      setSyncing(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    setError(null);

    let digits = phone.replace(/[^\d]/g, '');
    if (digits.length === 11 && digits.startsWith('0')) {
      digits = digits.slice(1);
    }
    if (digits.length === 10 && /^[6-9]/.test(digits)) {
      digits = `91${digits}`;
    }
    if (digits.length < 8 || digits.length > 16) {
      setError('Enter a valid phone number with country code (e.g., 919266424088).');
      return;
    }

    if (messageMode === 'text') {
      if (!directText.trim()) {
        setError('Enter a message to send.');
        return;
      }
    } else {
      if (!selectedTemplate) {
        setError('Select an approved Meta template to start a new WhatsApp chat.');
        return;
      }
      if (varCount > 0 && variables.some((v) => !v.trim())) {
        setError('Fill in all required template variables before sending.');
        return;
      }
    }

    setSubmitting(true);
    try {
      const contactName = name.trim() || `+${digits}`;
      await onSubmit({
        phone: `+${digits}`,
        name: contactName,
        messageMode,
        textBody: messageMode === 'text' ? directText.trim() : undefined,
        template: messageMode === 'template' ? selectedTemplate || undefined : undefined,
        variables: messageMode === 'template' ? variables.slice(0, varCount).map((v) => v.trim()) : [],
        templateHeaderMediaUrl:
          messageMode === 'template' && headerMediaUrl.trim()
            ? headerMediaUrl.trim()
            : undefined,
        renderedBody: messageMode === 'text' ? directText.trim() : renderedPreview,
      });
      setPhone('');
      setName('');
      setDirectText('');
      setVariables([]);
      setHeaderMediaUrl('');
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start chat');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/25 dark:bg-black/70 backdrop-blur-[2px] flex items-center justify-center p-4">
      <div className="modal-3d rounded-2xl animate-modal-pop w-full max-w-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-[#E6EDF6] dark:border-slate-800/80 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <span className="nav-icon-pod text-sky-600 dark:text-sky-400">
              <MessageSquarePlus className="w-4 h-4" />
            </span>
            <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">New WhatsApp Chat</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="btn-4d-icon p-1.5 text-slate-500 dark:text-slate-400 rounded-lg cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="p-5 space-y-4 max-h-[80vh] overflow-y-auto">
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                Phone Number (with country code)
              </label>
              <input
                type="text"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="917318531953"
                className="input-3d w-full px-3 py-2 text-xs font-mono rounded-xl"
                required
              />
            </div>

            <div className="space-y-1">
              <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">Contact Name</label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g., Rahul Sharma"
                className="input-3d w-full px-3 py-2 text-xs rounded-xl"
              />
            </div>
          </div>

          <div className="segmented-3d-track grid grid-cols-2 gap-1.5 p-1 rounded-xl">
            <button
              type="button"
              onClick={() => {
                setMessageMode('template');
                setError(null);
              }}
              className={`py-1.5 text-xs font-medium rounded-lg cursor-pointer ${
                messageMode === 'template' ? 'segmented-3d-tab-active' : 'segmented-3d-tab'
              }`}
            >
              Approved Template
            </button>
            <button
              type="button"
              onClick={() => {
                setMessageMode('text');
                setError(null);
              }}
              className={`py-1.5 text-xs font-medium rounded-lg cursor-pointer ${
                messageMode === 'text' ? 'segmented-3d-tab-active' : 'segmented-3d-tab'
              }`}
            >
              Direct Text Message
            </button>
          </div>

          {messageMode === 'text' ? (
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                WhatsApp Message (works if customer messaged you in the last 24h)
              </label>
              <textarea
                rows={3}
                value={directText}
                onChange={(e) => setDirectText(e.target.value)}
                placeholder="Type your direct WhatsApp message..."
                className="input-3d w-full px-3 py-2 text-xs rounded-xl resize-none"
              />
            </div>
          ) : (
            <>
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Approved Meta Template
                  </label>
                  <button
                    type="button"
                    onClick={() => void handleSync()}
                    disabled={syncing}
                    className="btn-4d-white inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-sky-700 dark:text-sky-300 rounded-lg cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3 h-3 ${syncing ? 'animate-spin' : ''}`} />
                    {syncing ? 'Syncing...' : 'Sync Meta Templates'}
                  </button>
                </div>
                <select
                  value={selectedTemplate?.id || ''}
                  onChange={(e) => setSelectedId(e.target.value)}
                  className="input-3d w-full px-3 py-2 text-xs font-mono rounded-xl"
                >
                  {availableTemplates.map((tpl) => (
                    <option key={tpl.id} value={tpl.id}>
                      {tpl.name} ({tpl.language} · {tpl.category})
                    </option>
                  ))}
                </select>
              </div>

              {needsMediaHeader && selectedTemplate && (
                <div className="space-y-1">
                  <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Header {selectedTemplate.headerFormat} URL (optional)
                  </label>
                  <input
                    type="url"
                    value={headerMediaUrl}
                    onChange={(e) => setHeaderMediaUrl(e.target.value)}
                    placeholder="Leave blank to use default sample media, or paste https:// URL"
                    className="input-3d w-full px-3 py-2 text-xs font-mono rounded-xl"
                  />
                </div>
              )}

              {varCount > 0 && (
                <div className="well-3d space-y-2 p-3.5 rounded-xl">
                  <p className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">Template Variables</p>
                  <div className="grid grid-cols-2 gap-2.5">
                    {varLabels.map((label, idx) => (
                      <div key={`${label}_${idx}`} className="space-y-1">
                        <label className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                          {`{{${label}}}`}
                        </label>
                        <input
                          type="text"
                          value={variables[idx] || ''}
                          onChange={(e) => {
                            const next = [...variables];
                            next[idx] = e.target.value;
                            setVariables(next);
                          }}
                          placeholder={`Value for {{${label}}}`}
                          className="input-3d w-full px-2.5 py-1.5 text-xs rounded-lg"
                        />
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {selectedTemplate && (
                <div className="space-y-1.5">
                  <p className="text-[11px] font-semibold text-slate-600 dark:text-slate-400">Live WhatsApp Preview</p>
                  <div className="p-3.5 bg-gradient-to-b from-[#EFF8FF] dark:from-sky-950/60 to-[#E1F2FE] dark:to-indigo-950/60 border border-sky-200/90 dark:border-sky-500/35 shadow-[inset_0_1.5px_0_#fff,0_2px_0_rgba(186,224,255,0.6)] rounded-2xl space-y-1">
                    {selectedTemplate.headerText && (
                      <p className="text-xs font-bold text-slate-900 dark:text-slate-100">{selectedTemplate.headerText}</p>
                    )}
                    <p className="text-xs text-slate-800 dark:text-slate-200 whitespace-pre-wrap leading-relaxed">
                      {renderedPreview}
                    </p>
                    {selectedTemplate.footerText && (
                      <p className="text-[10px] text-slate-500 dark:text-slate-400 pt-1">{selectedTemplate.footerText}</p>
                    )}
                  </div>
                </div>
              )}
            </>
          )}

          {error && (
            <div className="px-3 py-2 bg-red-50 dark:bg-rose-950/45 border border-red-200 dark:border-rose-500/40 rounded-xl text-xs text-red-700 dark:text-rose-300">
              {error}
            </div>
          )}

          <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-[#E6EDF6] dark:border-slate-800/80">
            <button
              type="button"
              onClick={onClose}
              className="btn-4d-white px-4 py-2 text-xs font-semibold text-slate-600 dark:text-slate-400 rounded-xl cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="btn-4d-primary inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-xl cursor-pointer disabled:opacity-50"
            >
              <Send className="w-3.5 h-3.5" />
              {submitting ? 'Sending...' : 'Start Chat & Send'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

interface TemplatePickerModalProps {
  open: boolean;
  contactName: string;
  templates: MessageTemplate[];
  onClose: () => void;
  onSyncTemplates: () => Promise<void>;
  onSendTemplate: (params: {
    template: MessageTemplate;
    variables: string[];
    templateHeaderMediaUrl?: string;
    renderedBody: string;
  }) => Promise<void>;
}

export const TemplatePickerModal: React.FC<TemplatePickerModalProps> = ({
  open,
  contactName,
  templates,
  onClose,
  onSyncTemplates,
  onSendTemplate,
}) => {
  const availableTemplates = useMemo(
    () => getApprovedTemplatesWithFallback(templates),
    [templates]
  );

  const [selectedId, setSelectedId] = useState<string>('');
  const [variables, setVariables] = useState<string[]>([]);
  const [headerMediaUrl, setHeaderMediaUrl] = useState('');
  const [syncing, setSyncing] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selectedTemplate = useMemo(
    () => availableTemplates.find((t) => t.id === selectedId) || availableTemplates[0] || null,
    [availableTemplates, selectedId]
  );

  const varLabels = useMemo(
    () => getTemplateVariableLabels(selectedTemplate),
    [selectedTemplate]
  );
  const varCount = varLabels.length;
  const needsMediaHeader = Boolean(
    selectedTemplate?.headerFormat &&
      ['IMAGE', 'VIDEO', 'DOCUMENT'].includes(selectedTemplate.headerFormat)
  );

  useEffect(() => {
    if (!open) return;
    if (!selectedId || !availableTemplates.some((t) => t.id === selectedId)) {
      if (availableTemplates[0]) {
        setSelectedId(availableTemplates[0].id);
      }
    }
  }, [open, availableTemplates, selectedId]);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setHeaderMediaUrl('');
    setVariables(
      Array.from({ length: varCount }, (_, idx) => {
        if (idx === 0 && contactName) return contactName;
        return selectedTemplate?.sampleValues?.[idx] || '';
      })
    );
  }, [open, selectedTemplate?.id, varCount, contactName]);

  if (!open) return null;

  const renderedPreview = selectedTemplate
    ? renderTemplateBody(selectedTemplate.bodyText, variables)
    : '';

  const handleSend = async (): Promise<void> => {
    if (!selectedTemplate) return;
    if (varCount > 0 && variables.some((v) => !v.trim())) {
      setError('Fill in every template variable before sending.');
      return;
    }
    setError(null);
    setSending(true);
    try {
      await onSendTemplate({
        template: selectedTemplate,
        variables: variables.slice(0, varCount).map((v) => v.trim()),
        templateHeaderMediaUrl: headerMediaUrl.trim() || undefined,
        renderedBody: renderedPreview,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to send template');
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/25 dark:bg-black/70 backdrop-blur-[2px] flex items-center justify-center p-4">
      <div className="modal-3d rounded-2xl animate-modal-pop w-full max-w-2xl overflow-hidden flex flex-col max-h-[85vh]">
        <div className="px-5 py-4 border-b border-[#E6EDF6] dark:border-slate-800/80 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <span className="nav-icon-pod text-sky-600 dark:text-sky-400">
              <LayoutTemplate className="w-4 h-4" />
            </span>
            <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">Send Approved Meta Template</h2>
          </div>
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={async () => {
                setSyncing(true);
                try {
                  await onSyncTemplates();
                } finally {
                  setSyncing(false);
                }
              }}
              disabled={syncing}
              className="btn-4d-white inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-sky-700 dark:text-sky-300 rounded-xl cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
              {syncing ? 'Syncing...' : 'Sync from Meta'}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="btn-4d-icon p-1.5 text-slate-500 dark:text-slate-400 rounded-lg cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="grid grid-cols-12 flex-1 min-h-[360px] overflow-hidden">
          {/* Template list */}
          <div className="col-span-5 border-r border-[#E6EDF6] dark:border-slate-800/80 overflow-y-auto bg-[#FAFBFD] dark:bg-[#0B1222]">
            <div className="px-4 py-2.5 bg-white dark:bg-[#11192A] border-b border-[#E6EDF6] dark:border-slate-800/80 text-[11px] font-medium text-slate-500 dark:text-slate-400">
              {availableTemplates.length} approved template{availableTemplates.length === 1 ? '' : 's'} — click to choose
            </div>
            <div className="p-2.5 space-y-2">
              {availableTemplates.map((tpl) => {
                const active = selectedTemplate?.id === tpl.id;
                return (
                  <button
                    key={tpl.id}
                    type="button"
                    onClick={() => {
                      setSelectedId(tpl.id);
                      setError(null);
                    }}
                    className={`w-full text-left px-3.5 py-3 rounded-xl cursor-pointer ${
                      active
                        ? 'nav-tab-3d-active'
                        : 'card-3d hover:border-sky-200 hover:-translate-y-0.5'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-xs font-semibold font-mono text-sky-900 dark:text-sky-200 truncate">
                        {tpl.name}
                      </p>
                      {active && (
                        <CheckCircle2 className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400 shrink-0" />
                      )}
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                      {tpl.category} · {tpl.language}
                    </p>
                    <p className="text-[11px] text-slate-600 dark:text-slate-400 line-clamp-2 mt-1">{tpl.bodyText}</p>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Variables + Preview */}
          <div className="col-span-7 p-5 flex flex-col justify-between overflow-y-auto space-y-4 bg-white dark:bg-[#11192A]">
            <div className="space-y-4">
              {selectedTemplate && (
                <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-[#E6EDF6] dark:border-slate-800/80">
                  <div className="min-w-0">
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">Selected Template</p>
                    <p className="text-xs font-bold font-mono text-slate-900 dark:text-slate-100 truncate">
                      {selectedTemplate.name}
                    </p>
                  </div>
                  <span className="text-[11px] font-mono text-sky-700 dark:text-sky-300 font-semibold shrink-0">
                    {selectedTemplate.language} · {selectedTemplate.category}
                  </span>
                </div>
              )}

              {needsMediaHeader && selectedTemplate && (
                <div className="space-y-1">
                  <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Header {selectedTemplate.headerFormat} URL (optional)
                  </label>
                  <input
                    type="url"
                    value={headerMediaUrl}
                    onChange={(e) => setHeaderMediaUrl(e.target.value)}
                    placeholder="Leave blank to use default sample media, or paste https:// URL"
                    className="input-3d w-full px-3 py-1.5 text-xs font-mono rounded-xl"
                  />
                </div>
              )}

              {varCount > 0 ? (
                <div className="space-y-2.5">
                  <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">Fill Template Variables</p>
                  <div className="space-y-2">
                    {varLabels.map((label, idx) => (
                      <div key={`${label}_${idx}`} className="flex items-center gap-2">
                        <span className="text-xs font-mono text-slate-500 dark:text-slate-400 min-w-12 shrink-0">
                          {`{{${label}}}`}
                        </span>
                        <input
                          type="text"
                          value={variables[idx] || ''}
                          onChange={(e) => {
                            const next = [...variables];
                            next[idx] = e.target.value;
                            setVariables(next);
                          }}
                          placeholder={`Enter value for {{${label}}}`}
                          className="input-3d flex-1 px-3 py-1.5 text-xs rounded-xl"
                        />
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  This template has no dynamic variables and is ready to send immediately.
                </p>
              )}

              {selectedTemplate && (
                <div className="space-y-1.5">
                  <p className="text-xs font-semibold text-slate-700 dark:text-slate-300">Live Preview</p>
                  <div className="p-3.5 bg-gradient-to-b from-[#EFF8FF] dark:from-sky-950/60 to-[#E1F2FE] dark:to-indigo-950/60 border border-sky-200/90 dark:border-sky-500/35 shadow-[inset_0_1.5px_0_#fff,0_2px_0_rgba(186,224,255,0.6)] rounded-2xl space-y-1">
                    {selectedTemplate.headerText && (
                      <p className="text-xs font-bold text-slate-900 dark:text-slate-100">
                        {selectedTemplate.headerText}
                      </p>
                    )}
                    <p className="text-xs text-slate-900 dark:text-slate-100 whitespace-pre-wrap leading-relaxed">
                      {renderedPreview}
                    </p>
                    {selectedTemplate.footerText && (
                      <p className="text-[10px] text-slate-500 dark:text-slate-400 pt-1">
                        {selectedTemplate.footerText}
                      </p>
                    )}
                  </div>
                </div>
              )}

              {error && (
                <div className="px-3 py-2.5 bg-red-50 dark:bg-rose-950/45 border border-red-200 dark:border-rose-500/40 rounded-xl text-xs text-red-800 dark:text-rose-200 leading-relaxed">
                  {error}
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-[#E6EDF6] dark:border-slate-800/80">
              <button
                type="button"
                onClick={onClose}
                className="btn-4d-white px-4 py-2 text-xs font-semibold text-slate-600 dark:text-slate-400 rounded-xl cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleSend()}
                disabled={sending || !selectedTemplate}
                className="btn-4d-primary inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-xl cursor-pointer disabled:opacity-50"
              >
                <Send className="w-3.5 h-3.5" />
                {sending ? 'Sending...' : `Send ${selectedTemplate?.name || 'Template'}`}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

interface AttachmentModalProps {
  open: boolean;
  initialType: 'image' | 'video' | 'document';
  onClose: () => void;
  onSendAttachment: (params: {
    type: 'image' | 'video' | 'document';
    caption: string;
    mediaName: string;
    mediaUrl?: string;
    mediaId?: string;
  }) => Promise<void>;
}

export const AttachmentModal: React.FC<AttachmentModalProps> = ({
  open,
  initialType,
  onClose,
  onSendAttachment,
}) => {
  const [mediaType, setMediaType] = useState<'image' | 'video' | 'document'>(initialType);
  const [sourceMode, setSourceMode] = useState<'upload' | 'url'>('upload');
  const [mediaUrl, setMediaUrl] = useState('');
  const [mediaName, setMediaName] = useState('');
  const [caption, setCaption] = useState('');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) {
      setMediaType(initialType);
      setSelectedFile(null);
      setError(null);
    }
  }, [open, initialType]);

  if (!open) return null;

  const maxUploadBytes = mediaType === 'video' ? 16 * 1024 * 1024 : 20 * 1024 * 1024;
  const maxUploadLabel = mediaType === 'video' ? '16 MB' : '20 MB';

  const readFileBase64 = (file: File): Promise<string> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = String(reader.result || '');
        const commaIdx = result.indexOf(',');
        resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
      };
      reader.onerror = () => reject(new Error('Failed to read selected file'));
      reader.readAsDataURL(file);
    });

  const handleSubmit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    setError(null);

    if (sourceMode === 'url') {
      const trimmedUrl = mediaUrl.trim();
      if (!trimmedUrl.startsWith('https://') && !trimmedUrl.startsWith('http://')) {
        setError('Enter a valid public https:// URL accessible by Meta Cloud API.');
        return;
      }
      setSubmitting(true);
      try {
        const fallbackName =
          mediaName.trim() ||
          trimmedUrl.split('/').pop()?.split('?')[0] ||
          (mediaType === 'document'
            ? 'Document.pdf'
            : mediaType === 'video'
            ? 'Video.mp4'
            : 'Image.jpg');
        await onSendAttachment({
          type: mediaType,
          caption:
            caption.trim() ||
            `Shared ${
              mediaType === 'document'
                ? fallbackName
                : mediaType === 'video'
                ? 'video'
                : 'image'
            }`,
          mediaName: fallbackName.slice(0, 180),
          mediaUrl: trimmedUrl,
        });
        setMediaUrl('');
        setMediaName('');
        setCaption('');
        onClose();
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to send attachment');
      } finally {
        setSubmitting(false);
      }
      return;
    }

    // Upload file mode
    if (!selectedFile) {
      setError(
        `Select ${
          mediaType === 'video'
            ? 'an MP4 or 3GP video file'
            : mediaType === 'document'
            ? 'a document or file'
            : 'an image file'
        } to upload to Meta Cloud API.`
      );
      return;
    }
    if (selectedFile.size > maxUploadBytes) {
      setError(`File exceeds ${maxUploadLabel} maximum size.`);
      return;
    }

    setSubmitting(true);
    try {
      const base64Data = await readFileBase64(selectedFile);
      const mimeType =
        selectedFile.type ||
        (mediaType === 'document'
          ? 'application/octet-stream'
          : mediaType === 'video'
          ? 'video/mp4'
          : 'image/jpeg');

      const uploaded = await apiFetch<{ mediaId: string; mediaUrl?: string; mode: string }>(
        '/api/whatsapp/media/upload',
        {
          method: 'POST',
          body: JSON.stringify({
            fileName: selectedFile.name,
            mimeType,
            base64Data,
          }),
        }
      );

      const durableMediaUrl =
        uploaded.mediaUrl || `/api/whatsapp/media/${encodeURIComponent(uploaded.mediaId)}`;
      registerLocalMediaBlob(durableMediaUrl, selectedFile, mimeType);

      await onSendAttachment({
        type: mediaType,
        caption: caption.trim() || selectedFile.name,
        mediaName: selectedFile.name.slice(0, 180),
        mediaUrl: durableMediaUrl,
        mediaId: uploaded.mediaId,
      });

      setSelectedFile(null);
      setCaption('');
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'File upload failed');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/25 dark:bg-black/70 backdrop-blur-[2px] flex items-center justify-center p-4">
      <div className="modal-3d rounded-2xl animate-modal-pop w-full max-w-md overflow-hidden">
        <div className="px-5 py-4 border-b border-[#E6EDF6] dark:border-slate-800/80 flex items-center justify-between">
          <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">Send Media Attachment</h2>
          <button
            type="button"
            onClick={onClose}
            className="btn-4d-icon p-1.5 text-slate-500 dark:text-slate-400 rounded-lg cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="p-5 space-y-4">
          <div className="segmented-3d-track grid grid-cols-3 gap-1.5 p-1 rounded-xl">
            <button
              type="button"
              onClick={() => {
                setMediaType('image');
                setSelectedFile(null);
                setError(null);
              }}
              className={`inline-flex items-center justify-center gap-1.5 py-1.5 text-xs font-medium rounded-lg cursor-pointer ${
                mediaType === 'image' ? 'segmented-3d-tab-active' : 'segmented-3d-tab'
              }`}
            >
              <ImageIcon className="w-3.5 h-3.5" />
              Image
            </button>
            <button
              type="button"
              onClick={() => {
                setMediaType('video');
                setSelectedFile(null);
                setError(null);
              }}
              className={`inline-flex items-center justify-center gap-1.5 py-1.5 text-xs font-medium rounded-lg cursor-pointer ${
                mediaType === 'video' ? 'segmented-3d-tab-active' : 'segmented-3d-tab'
              }`}
            >
              <Video className="w-3.5 h-3.5" />
              Video
            </button>
            <button
              type="button"
              onClick={() => {
                setMediaType('document');
                setSelectedFile(null);
                setError(null);
              }}
              className={`inline-flex items-center justify-center gap-1.5 py-1.5 text-xs font-medium rounded-lg cursor-pointer ${
                mediaType === 'document' ? 'segmented-3d-tab-active' : 'segmented-3d-tab'
              }`}
            >
              <FileText className="w-3.5 h-3.5" />
              PDF
            </button>
          </div>

          <div className="segmented-3d-track grid grid-cols-2 gap-1.5 p-1 rounded-xl">
            <button
              type="button"
              onClick={() => setSourceMode('upload')}
              className={`inline-flex items-center justify-center gap-1.5 py-1.5 text-xs font-medium rounded-lg cursor-pointer ${
                sourceMode === 'upload'
                  ? 'segmented-3d-tab-active'
                  : 'segmented-3d-tab'
              }`}
            >
              <Upload className="w-3.5 h-3.5" />
              Upload File
            </button>
            <button
              type="button"
              onClick={() => setSourceMode('url')}
              className={`inline-flex items-center justify-center gap-1.5 py-1.5 text-xs font-medium rounded-lg cursor-pointer ${
                sourceMode === 'url'
                  ? 'segmented-3d-tab-active'
                  : 'segmented-3d-tab'
              }`}
            >
              <Link2 className="w-3.5 h-3.5" />
              Public HTTPS URL
            </button>
          </div>

          {sourceMode === 'upload' ? (
            <div className="space-y-2">
              <input
                ref={fileInputRef}
                type="file"
                accept={
                  mediaType === 'document'
                    ? '*/*'
                    : mediaType === 'video'
                    ? 'video/mp4,video/3gpp,.mp4,.3gp'
                    : 'image/jpeg,image/png,image/webp'
                }
                onChange={(e) => {
                  const file = e.target.files?.[0] || null;
                  setSelectedFile(file);
                }}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="well-3d w-full py-6 px-4 border-2 border-dashed border-[#CBD8E8] hover:border-sky-400 rounded-2xl text-center transition-colors cursor-pointer"
              >
                {mediaType === 'video' ? (
                  <Video className="w-5 h-5 text-sky-600 dark:text-sky-400 mx-auto mb-1.5" />
                ) : (
                  <Upload className="w-5 h-5 text-sky-600 dark:text-sky-400 mx-auto mb-1.5" />
                )}
                <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                  {selectedFile
                    ? selectedFile.name
                    : `Choose ${
                        mediaType === 'document'
                          ? 'File (PDF, DOC, XLS, ZIP, etc.)'
                          : mediaType === 'video'
                          ? 'Video (MP4 / 3GP)'
                          : 'Image (JPG/PNG/WebP)'
                      }`}
                </p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                  {selectedFile
                    ? `${(selectedFile.size / (1024 * 1024) >= 1
                        ? `${(selectedFile.size / (1024 * 1024)).toFixed(2)} MB`
                        : `${(selectedFile.size / 1024).toFixed(1)} KB`)} · Ready to upload`
                    : `Max ${maxUploadLabel} · ${
                        mediaType === 'video' ? 'MP4 / 3GP via Meta Cloud API' : 'Uploaded directly via Meta Graph API v21.0'
                      }`}
                </p>
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="space-y-1">
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">Public HTTPS URL</label>
                <input
                  type="url"
                  value={mediaUrl}
                  onChange={(e) => setMediaUrl(e.target.value)}
                  placeholder={
                    mediaType === 'document'
                      ? 'https://example.com/brochure.pdf'
                      : mediaType === 'video'
                      ? 'https://example.com/demo.mp4'
                      : 'https://example.com/product.jpg'
                  }
                  className="input-3d w-full px-3 py-2 text-xs font-mono rounded-xl"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">File Name (Optional)</label>
                <input
                  type="text"
                  value={mediaName}
                  onChange={(e) => setMediaName(e.target.value)}
                  placeholder={
                    mediaType === 'document'
                      ? 'Catalog_2026.pdf'
                      : mediaType === 'video'
                      ? 'product_demo.mp4'
                      : 'preview.jpg'
                  }
                  className="input-3d w-full px-3 py-2 text-xs rounded-xl"
                />
              </div>
            </div>
          )}

          <div className="space-y-1">
            <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">Caption (Optional)</label>
            <input
              type="text"
              value={caption}
              onChange={(e) => setCaption(e.target.value)}
              placeholder="Add a message caption..."
              className="input-3d w-full px-3 py-2 text-xs rounded-xl"
            />
          </div>

          {error && (
            <div className="px-3 py-2 bg-red-50 dark:bg-rose-950/45 border border-red-200 dark:border-rose-500/40 rounded-xl text-xs text-red-700 dark:text-rose-300">
              {error}
            </div>
          )}

          <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-[#E6EDF6] dark:border-slate-800/80">
            <button
              type="button"
              onClick={onClose}
              className="btn-4d-white px-4 py-2 text-xs font-semibold text-slate-600 dark:text-slate-400 rounded-xl cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="btn-4d-primary inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-xl cursor-pointer disabled:opacity-50"
            >
              <Send className="w-3.5 h-3.5" />
              {submitting
                ? 'Uploading & Sending...'
                : mediaType === 'video'
                ? 'Send Video'
                : 'Send Attachment'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
