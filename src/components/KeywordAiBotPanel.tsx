import React, { useRef, useState } from 'react';
import {
  Sparkles,
  Plus,
  Trash2,
  Play,
  AlertCircle,
  CheckCircle2,
  Clock,
  Users,
  Bot,
  KeyRound,
  ArrowRight,
  Save,
  Power,
  MessageSquareHeart,
  Image as ImageIcon,
  Video,
  FileText,
  Link2,
  Upload,
  X,
  ExternalLink,
  Loader2,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import type {
  AgentTeam,
  AiAutoReplyConfig,
  AutoReplyMediaType,
  GreetingMessageConfig,
  IvrFlow,
  KeywordAutoReplyRule,
  KeywordMatchType,
} from '../types';

interface KeywordAiBotPanelProps {
  draft: IvrFlow;
  onChangeDraft: (next: IvrFlow) => void;
  onTestInSimulator: (messageText: string) => Promise<void>;
  hasUnsavedChanges?: boolean;
  saving?: boolean;
  onSave?: () => Promise<void>;
}

interface AutomationTestResponse {
  ok: boolean;
  withinBusinessHours: boolean;
  result: {
    matched: boolean;
    source: 'keyword_rule' | 'gemini_ai' | 'human_fallback' | 'out_of_office' | 'no_match';
    replyText: string;
    mediaType?: AutoReplyMediaType;
    mediaUrl?: string;
    mediaId?: string;
    mediaName?: string;
    linkUrl?: string;
    linkTitle?: string;
    matchedRuleId?: string;
    matchedRuleLabel?: string;
    matchType?: string;
    detectedIntent?: string;
    confidence?: number;
    routeToTeam?: AgentTeam;
    escalateToHuman?: boolean;
    error?: string;
  };
}

const DEFAULT_AI_CONFIG: AiAutoReplyConfig = {
  enabled: true,
  businessContext:
    'VoxCloud Enterprise CRM offers WhatsApp Cloud API shared inbox, IVR chatbots, broadcast campaigns, and WebRTC voice calling. Starter plan is $49/mo (5 agents), Growth is $149/mo (25 agents), Enterprise has custom SLA. Support hours are 09:00–18:00 Mon–Fri.',
  tone: 'professional',
  activeHoursOnly: false,
  fallbackToHuman: true,
  fallbackMessage:
    'I am connecting you with a live human specialist right now. An agent will respond shortly.',
  escalateKeywords: ['agent', 'human', 'manager', 'refund', 'complaint'],
};

const DEFAULT_GREETING_CONFIG: GreetingMessageConfig = {
  enabled: true,
  message:
    'Namaste {name}! Welcome to VoxCloud 👋 Thank you for messaging us. Our team has received your message and will reply shortly.',
  cooldownHours: 24,
  autoAssignRoundRobin: true,
};

const STARTER_RULES: KeywordAutoReplyRule[] = [
  {
    id: 'kw_pricing',
    label: 'Pricing & Plans',
    matchType: 'contains',
    pattern: 'price, pricing, cost, plan, quote',
    replyText:
      'Our plans start at $49/mo for 5 agents (Starter) and $149/mo for 25 agents (Growth) with direct Meta Cloud API pricing. Reply "Demo" to book a walkthrough with Sales.',
    routeTeam: 'Sales',
    enabled: true,
    priority: 1,
  },
  {
    id: 'kw_order_id',
    label: 'Order / Ticket Lookup (Regex)',
    matchType: 'regex',
    pattern: '\\b(ORD|TKT|QT)-\\d{3,8}\\b',
    replyText:
      'Thank you! We detected your reference number and have routed your inquiry to our Support desk for an immediate status update.',
    routeTeam: 'Support',
    enabled: true,
    priority: 2,
  },
  {
    id: 'kw_demo',
    label: 'Exact Demo Request',
    matchType: 'exact',
    pattern: 'demo, book demo',
    replyText:
      'We would love to show you VoxCloud live! A Sales specialist has been assigned to your thread and will share available slots shortly.',
    routeTeam: 'Sales',
    enabled: true,
    priority: 3,
  },
];

function validateRegexClient(pattern: string): string | null {
  if (!pattern.trim()) return 'Enter a regex pattern.';
  if (pattern.length > 200) return 'Pattern must be 200 characters or fewer.';
  if (/(\+|\*|\{\d+,\d*\})\s*\)\s*(\+|\*|\?|\{)/.test(pattern)) {
    return 'Unsafe nested quantifier detected (ReDoS risk). Simplify the regex.';
  }
  try {
    new RegExp(pattern, 'i');
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : 'Invalid regular expression.';
  }
}

interface RichMediaFields {
  mediaType?: AutoReplyMediaType;
  mediaUrl?: string;
  mediaId?: string;
  mediaName?: string;
  linkUrl?: string;
  linkTitle?: string;
}

const MEDIA_ACCEPT_MAP: Record<Exclude<AutoReplyMediaType, 'text'>, string> = {
  image: 'image/jpeg,image/png,image/webp',
  video: 'video/mp4,video/3gpp',
  document: '.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,application/pdf',
};

const RichMediaLinkControls: React.FC<{
  value: RichMediaFields;
  onChange: (patch: Partial<RichMediaFields>) => void;
  compact?: boolean;
}> = ({ value, onChange, compact = false }) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [showLinkInputs, setShowLinkInputs] = useState(
    Boolean(value.linkUrl || value.linkTitle)
  );

  const activeMediaType: AutoReplyMediaType = value.mediaType || 'text';

  const handleSelectMediaType = (nextType: AutoReplyMediaType): void => {
    setUploadError(null);
    if (nextType === 'text') {
      onChange({
        mediaType: 'text',
        mediaUrl: '',
        mediaId: '',
        mediaName: '',
      });
    } else {
      onChange({
        mediaType: nextType,
        ...(nextType !== activeMediaType ? { mediaId: '', mediaName: '' } : {}),
      });
    }
  };

  const handleFilePicked = async (e: React.ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || activeMediaType === 'text') return;

    if (file.size > 16 * 1024 * 1024) {
      setUploadError('File is larger than 16 MB WhatsApp limit. Use a smaller file or HTTPS URL.');
      return;
    }

    setUploading(true);
    setUploadError(null);
    try {
      const base64Data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const raw = String(reader.result || '');
          const commaIdx = raw.indexOf(',');
          resolve(commaIdx >= 0 ? raw.slice(commaIdx + 1) : raw);
        };
        reader.onerror = () => reject(new Error('Could not read file.'));
        reader.readAsDataURL(file);
      });

      const uploaded = await apiFetch<{ ok: boolean; mediaId: string; mode: string }>(
        '/api/whatsapp/media/upload',
        {
          method: 'POST',
          body: JSON.stringify({
            fileName: file.name,
            mimeType: file.type || 'application/octet-stream',
            base64Data,
          }),
        }
      );

      onChange({
        mediaType: activeMediaType,
        mediaId: uploaded.mediaId,
        mediaName: file.name,
        mediaUrl: '',
      });
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Media upload failed.');
    } finally {
      setUploading(false);
    }
  };

  const safePreviewUrl =
    value.mediaUrl && /^https?:\/\//i.test(value.mediaUrl.trim())
      ? value.mediaUrl.trim()
      : '';

  return (
    <div className="well-3d p-3 rounded-xl space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">
          Attachment &amp; Link (Image / Video / File / URL)
        </span>
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { id: 'text', label: 'Text Only', icon: MessageSquareHeart, active: 'bg-slate-800 text-white border-slate-800' },
              { id: 'image', label: 'Image', icon: ImageIcon, active: 'bg-emerald-600 text-white border-emerald-600' },
              { id: 'video', label: 'Video', icon: Video, active: 'bg-indigo-600 text-white border-indigo-600' },
              { id: 'document', label: 'File / PDF', icon: FileText, active: 'bg-amber-600 text-white border-amber-600' },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const isActive = activeMediaType === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleSelectMediaType(item.id)}
                className={`inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold rounded-lg border transition-colors cursor-pointer ${
                  isActive
                    ? item.active
                    : 'bg-white dark:bg-[#11192A] text-slate-600 dark:text-slate-400 border-slate-200 dark:border-slate-800 hover:border-sky-300 dark:hover:border-sky-500/50 hover:text-sky-700 dark:hover:text-sky-300'
                }`}
              >
                <Icon className="w-3 h-3" />
                {item.label}
              </button>
            );
          })}

          <button
            type="button"
            onClick={() => setShowLinkInputs((prev) => !prev)}
            className={`inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold rounded-lg border transition-colors cursor-pointer ${
              showLinkInputs || value.linkUrl
                ? 'bg-sky-600 text-white border-sky-600'
                : 'bg-white dark:bg-[#11192A] text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-500/35 hover:bg-sky-50 dark:hover:bg-sky-950/55'
            }`}
          >
            <Link2 className="w-3 h-3" />
            {value.linkUrl ? 'Link Added' : '+ Add Link'}
          </button>
        </div>
      </div>

      {activeMediaType !== 'text' && (
        <div className="space-y-2 pt-1">
          <div className={`grid grid-cols-1 ${compact ? 'sm:grid-cols-12' : 'md:grid-cols-12'} gap-2`}>
            <div className={activeMediaType === 'document' ? 'sm:col-span-6' : 'sm:col-span-8'}>
              <input
                type="url"
                value={value.mediaUrl || ''}
                onChange={(e) =>
                  onChange({
                    mediaUrl: e.target.value,
                    ...(e.target.value.trim() ? { mediaId: '' } : {}),
                  })
                }
                placeholder={
                  activeMediaType === 'image'
                    ? 'Paste public image URL (https://.../banner.jpg)'
                    : activeMediaType === 'video'
                    ? 'Paste public MP4 video URL (https://.../promo.mp4)'
                    : 'Paste public file URL (https://.../brochure.pdf)'
                }
                className="input-3d w-full px-2.5 py-1.5 text-xs rounded-xl"
              />
            </div>

            {activeMediaType === 'document' && (
              <div className="sm:col-span-3">
                <input
                  type="text"
                  value={value.mediaName || ''}
                  onChange={(e) => onChange({ mediaName: e.target.value })}
                  placeholder="Filename (e.g. Catalog.pdf)"
                  className="input-3d w-full px-2.5 py-1.5 text-xs rounded-xl"
                />
              </div>
            )}

            <div className={activeMediaType === 'document' ? 'sm:col-span-3' : 'sm:col-span-4'}>
              <input
                ref={fileInputRef}
                type="file"
                accept={MEDIA_ACCEPT_MAP[activeMediaType]}
                onChange={(e) => void handleFilePicked(e)}
                className="hidden"
              />
              <button
                type="button"
                disabled={uploading}
                onClick={() => fileInputRef.current?.click()}
                className="btn-4d-white w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-sky-700 dark:text-sky-300 rounded-xl cursor-pointer disabled:opacity-50"
              >
                {uploading ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    Uploading...
                  </>
                ) : (
                  <>
                    <Upload className="w-3.5 h-3.5" />
                    Upload {activeMediaType === 'image' ? 'Image' : activeMediaType === 'video' ? 'Video' : 'File'}
                  </>
                )}
              </button>
            </div>
          </div>

          {uploadError && (
            <p className="text-[11px] text-red-600 dark:text-rose-400 flex items-center gap-1">
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              {uploadError}
            </p>
          )}

          {(value.mediaId || safePreviewUrl) && (
            <div className="flex items-center justify-between gap-2 px-2.5 py-2 bg-white dark:bg-[#11192A] border border-sky-200 dark:border-sky-500/35 rounded-xl">
              <div className="flex items-center gap-2.5 min-w-0">
                {activeMediaType === 'image' && safePreviewUrl ? (
                  <img
                    src={safePreviewUrl}
                    alt={value.mediaName || 'Auto-reply preview'}
                    className="w-10 h-10 rounded-lg object-cover border border-slate-200 dark:border-slate-800 shrink-0"
                  />
                ) : activeMediaType === 'video' ? (
                  <span className="w-8 h-8 rounded-lg bg-indigo-50 dark:bg-indigo-950/45 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0">
                    <Video className="w-4 h-4" />
                  </span>
                ) : activeMediaType === 'document' ? (
                  <span className="w-8 h-8 rounded-lg bg-amber-50 dark:bg-amber-950/45 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
                    <FileText className="w-4 h-4" />
                  </span>
                ) : (
                  <span className="w-8 h-8 rounded-lg bg-emerald-50 dark:bg-emerald-950/45 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                    <ImageIcon className="w-4 h-4" />
                  </span>
                )}
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-slate-800 dark:text-slate-200 truncate">
                    {value.mediaName ||
                      (activeMediaType === 'image'
                        ? 'Image Attachment Ready'
                        : activeMediaType === 'video'
                        ? 'Video Attachment Ready'
                        : 'File Attachment Ready')}
                  </p>
                  <p className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
                    {value.mediaId
                      ? `Uploaded to Meta Cloud API (ID: ${value.mediaId.slice(0, 18)}...)`
                      : safePreviewUrl}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() =>
                  onChange({
                    mediaUrl: '',
                    mediaId: '',
                    mediaName: '',
                  })
                }
                className="p-1 text-slate-400 dark:text-slate-500 hover:text-red-600 dark:hover:text-rose-400 rounded-lg cursor-pointer shrink-0"
                title="Remove attachment"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>
      )}

      {(showLinkInputs || value.linkUrl || value.linkTitle) && (
        <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 pt-1 border-t border-[#E6EDF6] dark:border-slate-800/80">
          <div className="sm:col-span-5">
            <input
              type="text"
              value={value.linkTitle || ''}
              onChange={(e) => onChange({ linkTitle: e.target.value })}
              placeholder="Link label (e.g. Open Price List)"
              className="input-3d w-full px-2.5 py-1.5 text-xs rounded-xl"
            />
          </div>
          <div className="sm:col-span-6">
            <input
              type="url"
              value={value.linkUrl || ''}
              onChange={(e) => onChange({ linkUrl: e.target.value })}
              placeholder="Clickable URL (https://yourwebsite.com/offer)"
              className="input-3d w-full px-2.5 py-1.5 text-xs rounded-xl"
            />
          </div>
          <div className="sm:col-span-1 flex items-center justify-end">
            <button
              type="button"
              onClick={() => {
                onChange({ linkUrl: '', linkTitle: '' });
                setShowLinkInputs(false);
              }}
              className="p-1.5 text-slate-400 dark:text-slate-500 hover:text-red-600 dark:hover:text-rose-400 rounded-lg cursor-pointer"
              title="Remove link"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

export const KeywordAiBotPanel: React.FC<KeywordAiBotPanelProps> = ({
  draft,
  onChangeDraft,
  onTestInSimulator,
  hasUnsavedChanges = false,
  saving = false,
  onSave,
}) => {
  const rules = draft.keywordRules || [];
  const aiConfig: AiAutoReplyConfig = {
    ...DEFAULT_AI_CONFIG,
    ...(draft.aiAutoReply || {}),
  };
  const greetingConfig: GreetingMessageConfig = {
    ...DEFAULT_GREETING_CONFIG,
    ...(draft.greetingMessage || {}),
  };

  const [escalateInput, setEscalateInput] = useState(aiConfig.escalateKeywords.join(', '));
  const [testContactName, setTestContactName] = useState('Ananya Deshmukh');
  const [testMessage, setTestMessage] = useState('What are your pricing plans for 10 agents?');
  const [simulateOutsideHours, setSimulateOutsideHours] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testError, setTestError] = useState<string | null>(null);
  const [testResponse, setTestResponse] = useState<AutomationTestResponse | null>(null);

  const updateRules = (nextRules: KeywordAutoReplyRule[]): void => {
    onChangeDraft({
      ...draft,
      keywordRules: nextRules.slice(0, 50),
    });
  };

  const updateGreetingConfig = (patch: Partial<GreetingMessageConfig>): void => {
    onChangeDraft({
      ...draft,
      greetingMessage: {
        ...greetingConfig,
        ...patch,
      },
    });
  };

  const updateAiConfig = (patch: Partial<AiAutoReplyConfig>): void => {
    onChangeDraft({
      ...draft,
      aiAutoReply: {
        ...aiConfig,
        ...patch,
      },
    });
  };

  const handleAddRule = (): void => {
    if (rules.length >= 50) return;
    const nextRule: KeywordAutoReplyRule = {
      id: `kw_${Date.now()}`,
      label: `Rule ${rules.length + 1}`,
      matchType: 'contains',
      pattern: '',
      replyText: '',
      routeTeam: '',
      enabled: true,
      priority: rules.length + 1,
    };
    updateRules([...rules, nextRule]);
  };

  const handleLoadStarters = (): void => {
    updateRules(STARTER_RULES);
    if (!draft.aiAutoReply) {
      onChangeDraft({
        ...draft,
        keywordRules: STARTER_RULES,
        aiAutoReply: DEFAULT_AI_CONFIG,
      });
    }
  };

  const handleUpdateRule = (id: string, patch: Partial<KeywordAutoReplyRule>): void => {
    updateRules(rules.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  };

  const handleDeleteRule = (id: string): void => {
    updateRules(rules.filter((r) => r.id !== id));
  };

  const handleRunLiveTest = async (customMessage?: string): Promise<void> => {
    const msgToTest = (customMessage ?? testMessage).trim();
    if (!msgToTest || testing) return;
    if (customMessage !== undefined) {
      setTestMessage(customMessage);
    }
    setTesting(true);
    setTestError(null);
    try {
      const flowSnapshot: IvrFlow = {
        ...draft,
        greetingMessage: greetingConfig,
        keywordRules: rules,
        aiAutoReply: aiConfig,
      };
      const res = await apiFetch<AutomationTestResponse>('/api/automation/test', {
        method: 'POST',
        body: JSON.stringify({
          messageText: msgToTest,
          contactName: testContactName.trim() || 'Test Customer',
          flow: flowSnapshot,
          simulateOutsideHours,
        }),
      });
      setTestResponse(res);
    } catch (err) {
      setTestResponse(null);
      setTestError(err instanceof Error ? err.message : 'Automation test failed');
    } finally {
      setTesting(false);
    }
  };

  const sourceLabelMap: Record<string, string> = {
    keyword_rule: 'Keyword Rule Match',
    gemini_ai: 'Gemini AI Intent Reply',
    human_fallback: 'Human Agent Escalation',
    out_of_office: 'Out-of-Hours Auto-Reply',
    no_match: 'No Automation Match',
  };

  return (
    <div className="flex-1 min-h-[540px] grid grid-cols-1 lg:grid-cols-12 gap-5">
      {/* Left 8 Columns: Greeting Message + Keyword Rules + Gemini AI Intent Bot */}
      <div className="lg:col-span-8 space-y-5 overflow-y-auto pr-0.5">
        {/* 0. Welcome Greeting Message (Auto-Greeting on First Customer Message) */}
        <section className="card-3d rounded-2xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E6EDF6] dark:border-slate-800/80 pb-3.5">
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <span className="nav-icon-pod text-emerald-600 dark:text-emerald-400">
                  <MessageSquareHeart className="w-4 h-4" />
                </span>
                Welcome Greeting Message (Auto-Greeting)
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                Automatically greets customers when they message your WhatsApp number for the first
                time or after a cooldown window. Use <code className="font-mono text-sky-700 dark:text-sky-300">{'{name}'}</code>{' '}
                to personalize with the customer&apos;s WhatsApp name.
              </p>
            </div>
            <div className="flex items-center gap-2.5">
              <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-800 dark:text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={greetingConfig.enabled}
                  onChange={(e) => updateGreetingConfig({ enabled: e.target.checked })}
                  className="w-4 h-4 accent-emerald-600 cursor-pointer"
                />
                {greetingConfig.enabled ? 'Greeting Active' : 'Greeting Off'}
              </label>
              {onSave && (
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void onSave()}
                  className="btn-4d-emerald inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-xl cursor-pointer whitespace-nowrap disabled:opacity-50"
                >
                  <Save className="w-3.5 h-3.5" />
                  {saving ? 'Saving...' : 'Save Greeting'}
                </button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
            <div className="md:col-span-8">
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                WhatsApp Greeting Message Text
              </label>
              <textarea
                rows={3}
                maxLength={1024}
                value={greetingConfig.message}
                onChange={(e) => updateGreetingConfig({ message: e.target.value })}
                placeholder="Hi {name}! Welcome to our business on WhatsApp. How can we assist you today?"
                className="input-3d w-full px-3 py-2 text-xs rounded-xl leading-relaxed"
              />
              <div className="flex items-center justify-between mt-1">
                <p className="text-[11px] text-slate-400 dark:text-slate-500">
                  Tip: Triggers automatically even when no keyword rule matches.
                </p>
                <span className="text-[11px] font-mono tabular-nums text-slate-400 dark:text-slate-500">
                  {greetingConfig.message.length} / 1024
                </span>
              </div>
            </div>

            <div className="md:col-span-4 space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                  Send Greeting Frequency
                </label>
                <select
                  value={greetingConfig.cooldownHours}
                  onChange={(e) =>
                    updateGreetingConfig({ cooldownHours: Number(e.target.value) })
                  }
                  className="input-3d w-full px-3 py-2 text-xs rounded-xl"
                >
                  <option value={24}>Once every 24 hours</option>
                  <option value={-1}>First-time customer only</option>
                  <option value={168}>Once every 7 days</option>
                  <option value={0}>Every new incoming message</option>
                </select>
              </div>

              <div className="well-3d p-3 rounded-xl">
                <label className="flex items-start gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={greetingConfig.autoAssignRoundRobin !== false}
                    onChange={(e) =>
                      updateGreetingConfig({ autoAssignRoundRobin: e.target.checked })
                    }
                    className="mt-0.5 accent-sky-600 cursor-pointer"
                  />
                  <span>Auto-assign new incoming chats to online employees (Round-Robin)</span>
                </label>
              </div>
            </div>
          </div>

          <RichMediaLinkControls
            value={{
              mediaType: greetingConfig.mediaType,
              mediaUrl: greetingConfig.mediaUrl,
              mediaId: greetingConfig.mediaId,
              mediaName: greetingConfig.mediaName,
              linkUrl: greetingConfig.linkUrl,
              linkTitle: greetingConfig.linkTitle,
            }}
            onChange={(patch) => updateGreetingConfig(patch)}
          />
        </section>

        {/* 1. Trigger Keyword Rules Table/Builder */}
        <section className="card-3d rounded-2xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E6EDF6] dark:border-slate-800/80 pb-3.5">
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <span className="nav-icon-pod text-sky-600 dark:text-sky-400">
                  <KeyRound className="w-4 h-4" />
                </span>
                Keyword &amp; Pattern Auto-Reply Rules
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                Evaluated in priority order before Gemini AI. Supports exact words, comma-separated
                phrases, or regular expressions.
              </p>
            </div>
            <div className="flex items-center gap-2">
              {rules.length === 0 && (
                <button
                  type="button"
                  onClick={handleLoadStarters}
                  className="btn-4d-white px-3 py-1.5 text-xs font-semibold text-sky-700 dark:text-sky-300 rounded-xl cursor-pointer whitespace-nowrap"
                >
                  Load Starter Rules
                </button>
              )}
              <button
                type="button"
                disabled={rules.length >= 50}
                onClick={handleAddRule}
                className="btn-4d-primary inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold disabled:opacity-45 rounded-xl cursor-pointer whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" />
                Add Keyword Rule
              </button>
            </div>
          </div>

          {!draft.enabled && (
            <div className="px-3.5 py-2.5 bg-red-50 dark:bg-rose-950/45 border border-red-200 dark:border-rose-500/40 rounded-xl flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-red-800 dark:text-rose-200 font-medium">
                Auto-Reply Automation is currently <strong>Paused</strong>. Incoming keywords will not trigger replies until activated.
              </p>
              <button
                type="button"
                onClick={() => onChangeDraft({ ...draft, enabled: true })}
                className="btn-4d-emerald inline-flex items-center gap-1.5 px-3 py-1 text-xs font-semibold rounded-lg cursor-pointer whitespace-nowrap"
              >
                <Power className="w-3 h-3" />
                Enable Automation
              </button>
            </div>
          )}

          {hasUnsavedChanges && onSave && (
            <div className="px-3.5 py-2.5 bg-amber-50 dark:bg-amber-950/45 border border-amber-200 dark:border-amber-500/40 rounded-xl flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-amber-900 dark:text-amber-200 font-medium">
                You have unsaved keyword rule changes. Save &amp; Publish to activate them for live WhatsApp auto-replies.
              </p>
              <button
                type="button"
                disabled={saving}
                onClick={() => void onSave()}
                className="btn-4d-primary inline-flex items-center gap-1.5 px-3 py-1 text-xs font-semibold rounded-lg cursor-pointer whitespace-nowrap disabled:opacity-50"
              >
                <Save className="w-3 h-3" />
                {saving ? 'Saving...' : 'Save & Activate Rules'}
              </button>
            </div>
          )}

          {rules.length === 0 ? (
            <div className="well-3d p-6 border-dashed border-[#C7D9EE] rounded-2xl text-center space-y-2">
              <p className="text-xs font-semibold text-slate-700 dark:text-slate-300">No keyword rules configured yet</p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Add exact, contains, or regex triggers to answer common questions instantaneously
                and route leads to Sales or Support.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {[...rules]
                .sort((a, b) => (a.priority || 0) - (b.priority || 0))
                .map((rule) => {
                  const regexError =
                    rule.matchType === 'regex' ? validateRegexClient(rule.pattern) : null;

                  return (
                    <div
                      key={rule.id}
                      className={`p-4 rounded-2xl space-y-3 ${
                        rule.enabled
                          ? 'card-3d-lift'
                          : 'well-3d opacity-75'
                      }`}
                    >
                      <div className="grid grid-cols-12 gap-2.5 items-center">
                        <label className="col-span-2 sm:col-span-1 flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-400 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={rule.enabled}
                            onChange={(e) =>
                              handleUpdateRule(rule.id, { enabled: e.target.checked })
                            }
                            className="w-4 h-4 accent-sky-600 cursor-pointer"
                            title="Enable or disable rule"
                          />
                        </label>

                        <div className="col-span-10 sm:col-span-4">
                          <input
                            type="text"
                            value={rule.label}
                            onChange={(e) => handleUpdateRule(rule.id, { label: e.target.value })}
                            placeholder="Rule label (e.g., Pricing FAQ)"
                            className="input-3d w-full px-2.5 py-1.5 text-xs font-semibold rounded-xl"
                          />
                        </div>

                        <div className="col-span-5 sm:col-span-3">
                          <select
                            value={rule.matchType}
                            onChange={(e) =>
                              handleUpdateRule(rule.id, {
                                matchType: e.target.value as KeywordMatchType,
                              })
                            }
                            className="input-3d w-full px-2.5 py-1.5 text-xs rounded-xl"
                          >
                            <option value="contains">Contains Phrase</option>
                            <option value="exact">Exact Match</option>
                            <option value="regex">Regex Pattern</option>
                          </select>
                        </div>

                        <div className="col-span-4 sm:col-span-2">
                          <select
                            value={rule.routeTeam || ''}
                            onChange={(e) =>
                              handleUpdateRule(rule.id, {
                                routeTeam: e.target.value as AgentTeam | '',
                              })
                            }
                            className="input-3d w-full px-2 py-1.5 text-xs rounded-xl"
                            title="Optional team routing"
                          >
                            <option value="">No Routing</option>
                            <option value="Sales">Route: Sales</option>
                            <option value="Support">Route: Support</option>
                            <option value="General">Route: General</option>
                          </select>
                        </div>

                        <div className="col-span-3 sm:col-span-2 flex items-center justify-end gap-1.5">
                          <input
                            type="number"
                            min={1}
                            max={99}
                            value={rule.priority}
                            onChange={(e) =>
                              handleUpdateRule(rule.id, {
                                priority: Math.max(1, Number(e.target.value) || 1),
                              })
                            }
                            className="input-3d w-12 px-2 py-1.5 text-xs font-mono tabular-nums text-center rounded-xl"
                            title="Priority (1 runs first)"
                          />
                          <button
                            type="button"
                            onClick={() => handleDeleteRule(rule.id)}
                            className="btn-4d-icon p-1.5 text-slate-500 dark:text-slate-400 hover:text-red-600 dark:hover:text-rose-400 rounded-xl cursor-pointer"
                            title="Delete rule"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
                        <div className="md:col-span-5">
                          <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                            {rule.matchType === 'regex'
                              ? 'Regular Expression (case-insensitive)'
                              : 'Keywords / Phrases (comma-separated)'}
                          </label>
                          <input
                            type="text"
                            value={rule.pattern}
                            onChange={(e) => handleUpdateRule(rule.id, { pattern: e.target.value })}
                            placeholder={
                              rule.matchType === 'regex'
                                ? '\\bORD-\\d{4,8}\\b'
                                : 'price, pricing, quote'
                            }
                            className={`input-3d w-full px-3 py-2 text-xs font-mono rounded-xl ${
                              regexError
                                ? '!border-red-400 focus:!border-red-500'
                                : ''
                            }`}
                          />
                          {regexError && (
                            <p className="text-[11px] text-red-600 dark:text-rose-400 mt-1">{regexError}</p>
                          )}
                        </div>

                        <div className="md:col-span-7">
                          <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                            WhatsApp Auto-Reply Message / Caption
                          </label>
                          <textarea
                            rows={2}
                            value={rule.replyText}
                            onChange={(e) =>
                              handleUpdateRule(rule.id, { replyText: e.target.value })
                            }
                            placeholder="Write reply text or media caption (optional if attaching image/video/file/link)..."
                            className="input-3d w-full px-3 py-2 text-xs rounded-xl resize-none"
                          />
                        </div>
                      </div>

                      <RichMediaLinkControls
                        compact
                        value={{
                          mediaType: rule.mediaType,
                          mediaUrl: rule.mediaUrl,
                          mediaId: rule.mediaId,
                          mediaName: rule.mediaName,
                          linkUrl: rule.linkUrl,
                          linkTitle: rule.linkTitle,
                        }}
                        onChange={(patch) => handleUpdateRule(rule.id, patch)}
                      />
                    </div>
                  );
                })}
            </div>
          )}
        </section>

        {/* 2. Gemini AI Intent Auto-Reply & Business Hours / Human Fallback */}
        <section className="card-3d rounded-2xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E6EDF6] dark:border-slate-800/80 pb-3.5">
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <span className="nav-icon-pod text-sky-600 dark:text-sky-400">
                  <Sparkles className="w-4 h-4" />
                </span>
                AI-Assisted Intent Auto-Reply (Gemini)
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                When no keyword rule matches, classify customer intent and draft grounded replies
                using your business context.
              </p>
            </div>
            <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-800 dark:text-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={aiConfig.enabled}
                onChange={(e) => updateAiConfig({ enabled: e.target.checked })}
                className="w-4 h-4 accent-sky-600 cursor-pointer"
              />
              {aiConfig.enabled ? 'AI Auto-Reply On' : 'AI Auto-Reply Off'}
            </label>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="md:col-span-2">
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                Business Context &amp; Knowledge Base
              </label>
              <textarea
                rows={4}
                maxLength={2000}
                value={aiConfig.businessContext}
                onChange={(e) => updateAiConfig({ businessContext: e.target.value })}
                placeholder="Describe your products, pricing, refund policies, onboarding steps, and support SLAs..."
                className="input-3d w-full px-3 py-2 text-xs rounded-xl leading-relaxed"
              />
              <p className="text-[11px] text-slate-400 dark:text-slate-500 mt-1 text-right font-mono tabular-nums">
                {aiConfig.businessContext.length} / 2000
              </p>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                  Reply Tone
                </label>
                <select
                  value={aiConfig.tone}
                  onChange={(e) =>
                    updateAiConfig({
                      tone: e.target.value as AiAutoReplyConfig['tone'],
                    })
                  }
                  className="input-3d w-full px-3 py-2 text-xs rounded-xl"
                >
                  <option value="professional">Enterprise Professional</option>
                  <option value="friendly">Warm &amp; Friendly</option>
                  <option value="concise">Short &amp; Concise</option>
                </select>
              </div>

              <div className="well-3d p-3 rounded-xl space-y-2">
                <label className="flex items-start gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={aiConfig.activeHoursOnly}
                    onChange={(e) => updateAiConfig({ activeHoursOnly: e.target.checked })}
                    className="mt-0.5 accent-sky-600 cursor-pointer"
                  />
                  <span>Restrict AI replies to active business hours</span>
                </label>
                <label className="flex items-start gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={aiConfig.fallbackToHuman}
                    onChange={(e) => updateAiConfig({ fallbackToHuman: e.target.checked })}
                    className="mt-0.5 accent-sky-600 cursor-pointer"
                  />
                  <span>Auto-escalate low-confidence chats to a human agent</span>
                </label>
              </div>
            </div>
          </div>

          {/* Active Hours & Human Fallback Controls */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-3 border-t border-[#E6EDF6] dark:border-slate-800/80">
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                  Active Business Hours
                </span>
                <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-400 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={draft.businessHours.enabled}
                    onChange={(e) =>
                      onChangeDraft({
                        ...draft,
                        businessHours: {
                          ...draft.businessHours,
                          enabled: e.target.checked,
                        },
                      })
                    }
                    className="accent-sky-600 cursor-pointer"
                  />
                  Enforce Out-of-Office
                </label>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="time"
                  value={draft.businessHours.startHour}
                  onChange={(e) =>
                    onChangeDraft({
                      ...draft,
                      businessHours: { ...draft.businessHours, startHour: e.target.value },
                    })
                  }
                  className="input-3d px-2.5 py-1.5 text-xs font-mono rounded-xl"
                />
                <input
                  type="time"
                  value={draft.businessHours.endHour}
                  onChange={(e) =>
                    onChangeDraft({
                      ...draft,
                      businessHours: { ...draft.businessHours, endHour: e.target.value },
                    })
                  }
                  className="input-3d px-2.5 py-1.5 text-xs font-mono rounded-xl"
                />
              </div>
              <textarea
                rows={2}
                value={draft.outOfOfficeMessage}
                onChange={(e) =>
                  onChangeDraft({ ...draft, outOfOfficeMessage: e.target.value })
                }
                placeholder="Out-of-hours message..."
                className="input-3d w-full px-3 py-2 text-xs rounded-xl resize-none"
              />
            </div>

            <div className="space-y-2.5">
              <span className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                <Users className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                Human Escalation &amp; Fallback
              </span>
              <input
                type="text"
                value={escalateInput}
                onChange={(e) => {
                  setEscalateInput(e.target.value);
                  const terms = e.target.value
                    .split(',')
                    .map((t) => t.trim())
                    .filter(Boolean);
                  updateAiConfig({ escalateKeywords: terms });
                }}
                placeholder="Escalation keywords: agent, human, refund, manager"
                className="input-3d w-full px-3 py-1.5 text-xs font-mono rounded-xl"
              />
              <textarea
                rows={2}
                value={aiConfig.fallbackMessage}
                onChange={(e) => updateAiConfig({ fallbackMessage: e.target.value })}
                placeholder="Fallback handoff message sent before routing to an agent..."
                className="input-3d w-full px-3 py-2 text-xs rounded-xl resize-none"
              />
            </div>
          </div>
        </section>
      </div>

      {/* Right 4 Columns: Live Keyword & Gemini AI Matcher Tester */}
      <aside className="lg:col-span-4 card-3d rounded-2xl p-5 flex flex-col gap-4">
        <div className="border-b border-[#E6EDF6] dark:border-slate-800/80 pb-3.5">
          <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
            <span className="nav-icon-pod text-sky-600 dark:text-sky-400">
              <Bot className="w-4 h-4" />
            </span>
            Live Bot &amp; Keyword Tester
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Test your unsaved keyword rules, regex patterns, and Gemini AI replies in real time.
          </p>
        </div>

        <div className="space-y-3">
          <div>
            <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
              Test Customer Name
            </label>
            <input
              type="text"
              value={testContactName}
              onChange={(e) => setTestContactName(e.target.value)}
              className="input-3d w-full px-3 py-1.5 text-xs rounded-xl"
            />
          </div>

          <div>
            <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400 mb-1">
              Simulated Customer Message
            </label>
            <textarea
              rows={3}
              value={testMessage}
              onChange={(e) => setTestMessage(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault();
                  void handleRunLiveTest();
                }
              }}
              placeholder="Type a WhatsApp message to evaluate..."
              className="input-3d w-full px-3 py-2 text-xs rounded-xl resize-none"
            />
          </div>

          <div className="flex flex-wrap gap-1.5">
            {[
              'What is your pricing?',
              'Check status for ORD-45921',
              'Can you connect me with a human agent?',
              'Do you support WhatsApp WebRTC calls?',
            ].map((sample) => (
              <button
                key={sample}
                type="button"
                onClick={() => void handleRunLiveTest(sample)}
                className="btn-4d-white px-2.5 py-1 text-[11px] font-medium text-sky-700 dark:text-sky-300 rounded-lg cursor-pointer text-left"
              >
                {sample}
              </button>
            ))}
          </div>

          <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-400 cursor-pointer">
            <input
              type="checkbox"
              checked={simulateOutsideHours}
              onChange={(e) => setSimulateOutsideHours(e.target.checked)}
              className="accent-sky-600 cursor-pointer"
            />
            Simulate outside active business hours
          </label>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={testing || !testMessage.trim()}
              onClick={() => void handleRunLiveTest()}
              className="btn-4d-primary flex-1 inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold disabled:opacity-50 rounded-xl cursor-pointer whitespace-nowrap"
            >
              <Play className="w-3.5 h-3.5" />
              {testing ? 'Evaluating...' : 'Test Match Live'}
            </button>

            <button
              type="button"
              disabled={!testMessage.trim()}
              onClick={() => void onTestInSimulator(testMessage.trim())}
              className="btn-4d-white inline-flex items-center gap-1 px-3 py-2 text-xs font-semibold text-sky-700 dark:text-sky-300 disabled:opacity-50 rounded-xl cursor-pointer whitespace-nowrap"
              title="Send through live Webhook Simulator into Shared Inbox"
            >
              Send to Inbox
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Result Output */}
        <div className="flex-1 pt-3 border-t border-[#E6EDF6] dark:border-slate-800/80 space-y-3">
          {testError && (
            <div className="p-3 bg-red-50 dark:bg-rose-950/45 border border-red-200 dark:border-rose-500/40 rounded-xl text-xs text-red-800 dark:text-rose-200 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-red-600 dark:text-rose-400 shrink-0 mt-0.5" />
              <span>{testError}</span>
            </div>
          )}

          {testResponse && (
            <div className="space-y-3">
              <div className="well-3d p-3 rounded-xl space-y-1.5 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                    <CheckCircle2
                      className={`w-3.5 h-3.5 ${
                        testResponse.result.matched ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-400 dark:text-slate-500'
                      }`}
                    />
                    {sourceLabelMap[testResponse.result.source] || testResponse.result.source}
                  </span>
                  {typeof testResponse.result.confidence === 'number' && (
                    <span className="font-mono tabular-nums text-[11px] text-sky-700 dark:text-sky-300 font-semibold">
                      {Math.round(testResponse.result.confidence * 100)}% conf
                    </span>
                  )}
                </div>

                {testResponse.result.matchedRuleLabel && (
                  <p className="text-[11px] text-slate-600 dark:text-slate-400">
                    Rule: <strong className="text-slate-800 dark:text-slate-200">{testResponse.result.matchedRuleLabel}</strong>{' '}
                    ({testResponse.result.matchType})
                  </p>
                )}

                {testResponse.result.detectedIntent && !testResponse.result.matchedRuleLabel && (
                  <p className="text-[11px] text-slate-600 dark:text-slate-400">
                    Intent:{' '}
                    <strong className="text-slate-800 dark:text-slate-200">{testResponse.result.detectedIntent}</strong>
                  </p>
                )}

                {testResponse.result.routeToTeam && (
                  <p className="text-[11px] text-indigo-700 dark:text-indigo-300 font-medium">
                    Auto-Route Team: {testResponse.result.routeToTeam}
                  </p>
                )}
              </div>

              {testResponse.result.replyText ||
              testResponse.result.mediaUrl ||
              testResponse.result.mediaId ||
              testResponse.result.linkUrl ? (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                      Generated WhatsApp Reply
                    </p>
                    {testResponse.result.mediaType && testResponse.result.mediaType !== 'text' && (
                      <span className="px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide rounded-md bg-sky-100 dark:bg-sky-900/50 text-sky-800 dark:text-sky-300">
                        {testResponse.result.mediaType}
                      </span>
                    )}
                  </div>
                  <div className="p-3.5 bg-gradient-to-b from-[#F0F9FF] to-[#E2F3FE] border border-sky-200 dark:border-sky-500/35 rounded-xl text-xs text-slate-900 dark:text-slate-100 leading-relaxed space-y-2 shadow-[inset_0_1px_0_#fff] dark:shadow-none">
                    {testResponse.result.mediaType === 'image' && (
                      testResponse.result.mediaUrl &&
                      /^https?:\/\//i.test(testResponse.result.mediaUrl) ? (
                        <img
                          src={testResponse.result.mediaUrl}
                          alt={testResponse.result.mediaName || 'Matched image'}
                          className="w-full max-h-40 object-cover rounded-lg border border-sky-200 dark:border-sky-500/35"
                        />
                      ) : (
                        <div className="flex items-center gap-2 p-2 bg-white/85 dark:bg-[#11192A]/85 border border-sky-200 dark:border-sky-500/35 rounded-lg">
                          <ImageIcon className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                          <span className="text-[11px] font-semibold text-slate-800 dark:text-slate-200 truncate">
                            {testResponse.result.mediaName || 'Uploaded Image (Meta Media ID)'}
                          </span>
                        </div>
                      )
                    )}

                    {testResponse.result.mediaType === 'video' && (
                      testResponse.result.mediaUrl &&
                      /^https?:\/\//i.test(testResponse.result.mediaUrl) ? (
                        <video
                          controls
                          src={testResponse.result.mediaUrl}
                          className="w-full max-h-40 rounded-lg border border-sky-200 dark:border-sky-500/35 bg-black"
                        />
                      ) : (
                        <div className="flex items-center gap-2 p-2 bg-white/85 dark:bg-[#11192A]/85 border border-sky-200 dark:border-sky-500/35 rounded-lg">
                          <Video className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
                          <span className="text-[11px] font-semibold text-slate-800 dark:text-slate-200 truncate">
                            {testResponse.result.mediaName || 'Uploaded Video (Meta Media ID)'}
                          </span>
                        </div>
                      )
                    )}

                    {testResponse.result.mediaType === 'document' && (
                      <div className="flex items-center justify-between gap-2 p-2 bg-white/85 dark:bg-[#11192A]/85 border border-sky-200 dark:border-sky-500/35 rounded-lg">
                        <div className="flex items-center gap-2 min-w-0">
                          <FileText className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                          <span className="text-[11px] font-semibold text-slate-800 dark:text-slate-200 truncate">
                            {testResponse.result.mediaName || 'Attached File / Document'}
                          </span>
                        </div>
                        {testResponse.result.mediaUrl &&
                          /^https?:\/\//i.test(testResponse.result.mediaUrl) && (
                            <a
                              href={testResponse.result.mediaUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-[11px] font-semibold text-sky-700 dark:text-sky-300 hover:underline shrink-0"
                            >
                              Open
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          )}
                      </div>
                    )}

                    {testResponse.result.replyText && (
                      <div className="whitespace-pre-wrap break-words">
                        {testResponse.result.replyText
                          .split(/(https?:\/\/[^\s]+)/gi)
                          .map((part, idx) =>
                            /^https?:\/\//i.test(part) ? (
                              <a
                                key={idx}
                                href={part}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-sky-700 dark:text-sky-300 underline font-medium break-all"
                              >
                                {part}
                              </a>
                            ) : (
                              <React.Fragment key={idx}>{part}</React.Fragment>
                            )
                          )}
                      </div>
                    )}
                  </div>
                </div>
              ) : (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  No keyword rule matched and Gemini AI auto-reply is currently turned off. The
                  message will be routed directly to the Shared Inbox queue.
                </p>
              )}
            </div>
          )}

          {!testError && !testResponse && (
            <p className="text-xs text-slate-400 dark:text-slate-500 leading-relaxed">
              Click <strong>Test Match Live</strong> to verify whether a customer message hits a
              keyword rule, invokes Gemini AI, triggers out-of-hours, or escalates to a human agent.
            </p>
          )}
        </div>
      </aside>
    </div>
  );
};
