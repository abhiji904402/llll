import React, { useEffect, useMemo, useState } from 'react';
import {
  Plus,
  RefreshCw,
  Search,
  CheckCircle2,
  Clock,
  XCircle,
  PauseCircle,
  Trash2,
  Send,
  Copy,
  Sparkles,
  ExternalLink,
  Phone,
  Reply,
  KeyRound,
  AlertTriangle,
  X,
  LayoutTemplate,
  ArrowLeft,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import {
  getTemplateVariableCount,
  getTemplateVariableLabels,
  renderTemplateBody,
} from './InboxModals';
import type { MessageTemplate, TemplateButton, TemplateStatus } from '../types';

export interface CreateTemplatePayload {
  name: string;
  category: 'MARKETING' | 'UTILITY' | 'AUTHENTICATION';
  language: string;
  headerText?: string;
  bodyText: string;
  footerText?: string;
  sampleValues?: string[];
  headerSampleValue?: string;
  buttons?: TemplateButton[];
}

interface TemplateStudioProps {
  templates: MessageTemplate[];
  onSyncTemplates: (silent?: boolean) => Promise<void>;
  onCreateTemplate: (payload: CreateTemplatePayload) => Promise<void>;
  onDeleteTemplate: (template: MessageTemplate) => Promise<void>;
  onToast: (message: string, tone?: 'info' | 'success' | 'error') => void;
}

const LANGUAGES = [
  { code: 'en_US', label: 'English (US) · en_US' },
  { code: 'en', label: 'English · en' },
  { code: 'en_GB', label: 'English (UK) · en_GB' },
  { code: 'hi', label: 'Hindi · hi' },
  { code: 'gu', label: 'Gujarati · gu' },
  { code: 'mr', label: 'Marathi · mr' },
  { code: 'ta', label: 'Tamil · ta' },
  { code: 'te', label: 'Telugu · te' },
  { code: 'bn', label: 'Bengali · bn' },
  { code: 'pa', label: 'Punjabi · pa' },
  { code: 'es', label: 'Spanish · es' },
  { code: 'ar', label: 'Arabic · ar' },
];

const STARTER_PRESETS: Array<{
  label: string;
  name: string;
  category: 'MARKETING' | 'UTILITY' | 'AUTHENTICATION';
  language: string;
  headerText: string;
  bodyText: string;
  footerText: string;
  sampleValues: string[];
  buttons: TemplateButton[];
}> = [
  {
    label: 'Order Confirmed',
    name: 'order_confirmed_update',
    category: 'UTILITY',
    language: 'en_US',
    headerText: 'Order Confirmed',
    bodyText:
      'Hi {{1}}, your order #{{2}} has been confirmed. Expected delivery date is {{3}}. Reply here if you need any help.',
    footerText: 'Thank you for shopping with us',
    sampleValues: ['Rahul Sharma', 'ORD-2048', 'Nov 30, 2026'],
    buttons: [{ type: 'QUICK_REPLY', text: 'Track Order' }],
  },
  {
    label: 'Payment Reminder',
    name: 'payment_reminder_notice',
    category: 'UTILITY',
    language: 'en_US',
    headerText: 'Invoice Reminder',
    bodyText:
      'Hello {{1}}, this is a gentle reminder that invoice #{{2}} for Rs. {{3}} is due soon. Please complete payment to avoid interruption.',
    footerText: 'Billing & Accounts Desk',
    sampleValues: ['Amit Verma', 'INV-9012', '4,999'],
    buttons: [{ type: 'QUICK_REPLY', text: 'Already Paid' }],
  },
  {
    label: 'Special Offer',
    name: 'festive_special_offer',
    category: 'MARKETING',
    language: 'en_US',
    headerText: 'Exclusive Offer Inside',
    bodyText:
      'Hi {{1}}, enjoy {{2}} OFF on our latest collection until {{3}}. Tap below to claim your discount before it expires!',
    footerText: 'Reply STOP to opt out',
    sampleValues: ['Priya', '25%', 'Sunday 11:59 PM'],
    buttons: [
      { type: 'COPY_CODE', text: 'Copy Offer Code', example: 'SAVE25' },
      { type: 'QUICK_REPLY', text: 'View Catalog' },
    ],
  },
  {
    label: 'OTP Verification',
    name: 'login_otp_verify',
    category: 'AUTHENTICATION',
    language: 'en_US',
    headerText: '',
    bodyText: '{{1}} is your verification code. For your security, do not share this code.',
    footerText: 'This code expires in 10 minutes.',
    sampleValues: ['482910'],
    buttons: [{ type: 'COPY_CODE', text: 'Copy Code', example: '482910' }],
  },
  {
    label: 'Appointment Reminder',
    name: 'appointment_slot_reminder',
    category: 'UTILITY',
    language: 'en_US',
    headerText: 'Appointment Reminder',
    bodyText:
      'Hi {{1}}, your appointment is confirmed for {{2}} at {{3}}. Please let us know if you need to reschedule.',
    footerText: 'Customer Care Team',
    sampleValues: ['Neha Gupta', 'Tomorrow', '4:00 PM'],
    buttons: [
      { type: 'QUICK_REPLY', text: 'Confirm Slot' },
      { type: 'QUICK_REPLY', text: 'Reschedule' },
    ],
  },
  {
    label: 'Hindi Welcome',
    name: 'hindi_welcome_greeting',
    category: 'UTILITY',
    language: 'hi',
    headerText: 'स्वागत है',
    bodyText:
      'नमस्ते {{1}}, हमसे जुड़ने के लिए धन्यवाद! हमारी टीम आपकी मदद के लिए तैयार है। कृपया नीचे दिए गए विकल्प चुनें या हमें मैसेज करें।',
    footerText: 'सपोर्ट टीम',
    sampleValues: ['अभिषेक'],
    buttons: [{ type: 'QUICK_REPLY', text: 'जानकारी चाहिए' }],
  },
];

function sanitizeTemplateName(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+/g, '')
    .slice(0, 120);
}

function explainRejectionReason(reason?: string): string {
  if (!reason) return '';
  const r = reason.toUpperCase();
  if (r.includes('PROMOTIONAL')) {
    return 'Meta detected promotional/marketing wording inside a UTILITY template. Change category to MARKETING or make wording purely transactional.';
  }
  if (r.includes('INVALID_FORMAT')) {
    return 'Meta rejected the variable/formatting structure. Ensure variables are sequential ({{1}}, {{2}}), do not start or end the message with a variable, and include realistic sample values.';
  }
  if (r.includes('TAG_CONTENT_MISMATCH')) {
    return 'Template content does not match the chosen category. Switch category to MARKETING or UTILITY to match the message intent.';
  }
  if (r.includes('ABUSIVE') || r.includes('SCAM')) {
    return 'Meta policy filter flagged this content. Rewrite using clear, transparent business language.';
  }
  return `Meta reason: ${reason.replace(/_/g, ' ')}. Clone, adjust wording/category, and resubmit.`;
}

function getStatusDisplay(status: TemplateStatus): {
  label: string;
  textClass: string;
  icon: React.ReactNode;
} {
  switch (status) {
    case 'APPROVED':
      return {
        label: 'APPROVED',
        textClass: 'text-emerald-700 dark:text-emerald-300',
        icon: <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />,
      };
    case 'PENDING':
    case 'IN_APPEAL':
      return {
        label: status === 'IN_APPEAL' ? 'IN APPEAL' : 'PENDING REVIEW',
        textClass: 'text-amber-700 dark:text-amber-400',
        icon: <Clock className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />,
      };
    case 'REJECTED':
      return {
        label: 'REJECTED',
        textClass: 'text-red-600 dark:text-rose-400',
        icon: <XCircle className="w-3.5 h-3.5 text-red-600 dark:text-rose-400 shrink-0" />,
      };
    case 'PAUSED':
    case 'FLAGGED':
      return {
        label: status,
        textClass: 'text-orange-700',
        icon: <PauseCircle className="w-3.5 h-3.5 text-orange-600 shrink-0" />,
      };
    default:
      return {
        label: status.replace(/_/g, ' '),
        textClass: 'text-slate-600 dark:text-slate-400',
        icon: <AlertTriangle className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400 shrink-0" />,
      };
  }
}

export const TemplateStudio: React.FC<TemplateStudioProps> = ({
  templates,
  onSyncTemplates,
  onCreateTemplate,
  onDeleteTemplate,
  onToast,
}) => {
  const [viewMode, setViewMode] = useState<'list' | 'create'>('list');
  const [syncing, setSyncing] = useState(false);
  const [autoPoll, setAutoPoll] = useState(false);
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(null);

  // Filters
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'APPROVED' | 'PENDING' | 'REJECTED' | 'OTHER'>('ALL');
  const [categoryFilter, setCategoryFilter] = useState<'ALL' | 'UTILITY' | 'MARKETING' | 'AUTHENTICATION'>('ALL');
  const [searchTerm, setSearchTerm] = useState('');

  // Inline Delete Confirm
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  // Quick Test Send Modal
  const [testSendTemplate, setTestSendTemplate] = useState<MessageTemplate | null>(null);
  const [testPhone, setTestPhone] = useState('919266424088');
  const [testVars, setTestVars] = useState<string[]>([]);
  const [testHeaderMediaUrl, setTestHeaderMediaUrl] = useState('');
  const [testButtonParam, setTestButtonParam] = useState('');
  const [testSendError, setTestSendError] = useState<string | null>(null);
  const [sendingTest, setSendingTest] = useState(false);

  // Create Template Builder Form State
  const [tplName, setTplName] = useState('');
  const [tplCategory, setTplCategory] = useState<'MARKETING' | 'UTILITY' | 'AUTHENTICATION'>('UTILITY');
  const [tplLanguage, setTplLanguage] = useState('en_US');
  const [tplHeader, setTplHeader] = useState('');
  const [tplHeaderSample, setTplHeaderSample] = useState('Order Update');
  const [tplBody, setTplBody] = useState(
    'Hi {{1}}, thank you for contacting us! Your request #{{2}} is being processed and our team will update you shortly.'
  );
  const [tplFooter, setTplFooter] = useState('Powered by WhatsApp Business');
  const [tplSamples, setTplSamples] = useState<string[]>(['Abhishek', 'REQ-1024']);
  const [tplButtons, setTplButtons] = useState<TemplateButton[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Auto-poll Meta status every 30s when enabled (especially useful while waiting for PENDING -> APPROVED)
  useEffect(() => {
    if (!autoPoll) return;
    const timer = window.setInterval(() => {
      void onSyncTemplates(true).then(() => setLastSyncedAt(Date.now()));
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [autoPoll, onSyncTemplates]);

  // Count variables in builder body
  const detectedVarCount = useMemo(() => {
    if (tplCategory === 'AUTHENTICATION') return 1;
    const matches = Array.from(tplBody.matchAll(/\{\{(\d+)\}\}/g));
    return matches.reduce((max, m) => Math.max(max, Number(m[1]) || 0), 0);
  }, [tplBody, tplCategory]);

  useEffect(() => {
    setTplSamples((prev) =>
      Array.from({ length: detectedVarCount }, (_, idx) => {
        if (prev[idx] !== undefined && prev[idx] !== '') return prev[idx];
        return idx === 0 ? 'Abhishek' : idx === 1 ? 'ORD-2026' : `Value ${idx + 1}`;
      })
    );
  }, [detectedVarCount]);

  // Summary counts
  const counts = useMemo(() => {
    let approved = 0;
    let pending = 0;
    let rejected = 0;
    let other = 0;
    for (const t of templates) {
      if (t.status === 'APPROVED') approved += 1;
      else if (t.status === 'PENDING' || t.status === 'IN_APPEAL') pending += 1;
      else if (t.status === 'REJECTED') rejected += 1;
      else other += 1;
    }
    return { total: templates.length, approved, pending, rejected, other };
  }, [templates]);

  const filteredTemplates = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return [...templates]
      .sort((a, b) => {
        const order: Record<string, number> = {
          PENDING: 0,
          IN_APPEAL: 1,
          APPROVED: 2,
          REJECTED: 3,
          PAUSED: 4,
          DISABLED: 5,
        };
        const diff = (order[a.status] ?? 9) - (order[b.status] ?? 9);
        return diff !== 0 ? diff : a.name.localeCompare(b.name);
      })
      .filter((t) => {
        if (statusFilter === 'APPROVED' && t.status !== 'APPROVED') return false;
        if (statusFilter === 'PENDING' && t.status !== 'PENDING' && t.status !== 'IN_APPEAL') return false;
        if (statusFilter === 'REJECTED' && t.status !== 'REJECTED') return false;
        if (
          statusFilter === 'OTHER' &&
          (t.status === 'APPROVED' || t.status === 'PENDING' || t.status === 'IN_APPEAL' || t.status === 'REJECTED')
        ) {
          return false;
        }
        if (categoryFilter !== 'ALL' && t.category !== categoryFilter) return false;
        if (!q) return true;
        return (
          t.name.toLowerCase().includes(q) ||
          t.bodyText.toLowerCase().includes(q) ||
          t.language.toLowerCase().includes(q) ||
          (t.rejectedReason || '').toLowerCase().includes(q)
        );
      });
  }, [templates, statusFilter, categoryFilter, searchTerm]);

  const handleManualSync = async (): Promise<void> => {
    setSyncing(true);
    try {
      await onSyncTemplates(false);
      setLastSyncedAt(Date.now());
    } finally {
      setSyncing(false);
    }
  };

  const handleInsertVariable = (): void => {
    const nextIdx = detectedVarCount + 1;
    if (nextIdx > 10) return;
    setTplBody((prev) => `${prev}${prev.endsWith(' ') || prev.length === 0 ? '' : ' '}{{${nextIdx}}}`);
  };

  const handleApplyPreset = (preset: (typeof STARTER_PRESETS)[number]): void => {
    setTplName(preset.name);
    setTplCategory(preset.category);
    setTplLanguage(preset.language);
    setTplHeader(preset.headerText);
    setTplBody(preset.bodyText);
    setTplFooter(preset.footerText);
    setTplSamples([...preset.sampleValues]);
    setTplButtons(preset.buttons.map((b) => ({ ...b })));
    setFormError(null);
  };

  const handleCloneTemplate = (tpl: MessageTemplate): void => {
    setTplName(sanitizeTemplateName(`${tpl.name}_v2`));
    setTplCategory(tpl.category);
    setTplLanguage(tpl.language || 'en_US');
    setTplHeader(tpl.headerText || '');
    setTplBody(tpl.bodyText);
    setTplFooter(tpl.footerText || '');
    setTplSamples(
      tpl.sampleValues && tpl.sampleValues.length > 0
        ? [...tpl.sampleValues]
        : Array.from({ length: getTemplateVariableCount(tpl) }, (_, idx) => `Sample${idx + 1}`)
    );
    setTplButtons(tpl.buttons ? tpl.buttons.map((b) => ({ ...b })) : []);
    setFormError(null);
    setViewMode('create');
  };

  const handleAddButton = (type: TemplateButton['type']): void => {
    if (tplButtons.length >= 3) return;
    if (type === 'QUICK_REPLY') {
      setTplButtons((prev) => [...prev, { type: 'QUICK_REPLY', text: 'Talk to Agent' }]);
    } else if (type === 'URL') {
      setTplButtons((prev) => [
        ...prev,
        { type: 'URL', text: 'Visit Website', url: 'https://example.com' },
      ]);
    } else if (type === 'PHONE_NUMBER') {
      setTplButtons((prev) => [
        ...prev,
        { type: 'PHONE_NUMBER', text: 'Call Support', phone_number: '+919266424088' },
      ]);
    } else {
      setTplButtons((prev) => [
        ...prev,
        { type: 'COPY_CODE', text: 'Copy Code', example: 'SAVE20' },
      ]);
    }
  };

  const handleCreateSubmit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    setFormError(null);

    const cleanedName = sanitizeTemplateName(tplName);
    if (!cleanedName) {
      setFormError('Enter a valid template name (lowercase letters, numbers, underscores).');
      return;
    }
    if (tplCategory !== 'AUTHENTICATION' && !tplBody.trim()) {
      setFormError('Enter template message body text.');
      return;
    }

    setSubmitting(true);
    try {
      await onCreateTemplate({
        name: cleanedName,
        category: tplCategory,
        language: tplLanguage,
        headerText: tplCategory === 'AUTHENTICATION' ? undefined : tplHeader.trim() || undefined,
        headerSampleValue: tplHeaderSample.trim() || undefined,
        bodyText:
          tplCategory === 'AUTHENTICATION'
            ? '{{1}} is your verification code. For your security, do not share this code.'
            : tplBody.trim(),
        footerText: tplCategory === 'AUTHENTICATION' ? undefined : tplFooter.trim() || undefined,
        sampleValues: tplSamples.slice(0, detectedVarCount),
        buttons: tplButtons.length > 0 ? tplButtons : undefined,
      });
      setTplName('');
      setViewMode('list');
      setStatusFilter('ALL');
      setLastSyncedAt(Date.now());
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to submit template to Meta.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleOpenTestSend = (tpl: MessageTemplate): void => {
    setTestSendTemplate(tpl);
    setTestSendError(null);
    setTestHeaderMediaUrl('');
    const labels = getTemplateVariableLabels(tpl);
    setTestVars(
      Array.from(
        { length: labels.length },
        (_, idx) => tpl.sampleValues?.[idx] || (idx === 0 ? 'Test User' : `Val ${idx + 1}`)
      )
    );
    const dynamicBtn = (tpl.buttons || []).find(
      (b) => b.type === 'COPY_CODE' || (b.type === 'URL' && (b.url || '').includes('{{'))
    );
    setTestButtonParam(dynamicBtn?.example || '');
  };

  const handleSendTestNow = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (!testSendTemplate || !testPhone.trim() || sendingTest) return;
    setSendingTest(true);
    setTestSendError(null);
    try {
      const res = await apiFetch<{ waMessageId?: string; mode?: string }>('/api/whatsapp/send', {
        method: 'POST',
        body: JSON.stringify({
          to: testPhone.trim(),
          type: 'template',
          templateName: testSendTemplate.name,
          templateLanguage: testSendTemplate.language,
          templateVariables: testVars,
          templateHeaderMediaUrl: testHeaderMediaUrl.trim() || undefined,
          templateButtonParam: testButtonParam.trim() || undefined,
          body: renderTemplateBody(testSendTemplate.bodyText, testVars),
        }),
      });
      onToast(
        `Sent "${testSendTemplate.name}" to ${testPhone.trim()} (${res.mode === 'live' ? 'Live Meta API' : 'Simulator'}).`,
        'success'
      );
      setTestSendTemplate(null);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Test send failed';
      setTestSendError(msg);
      onToast(msg, 'error');
    } finally {
      setSendingTest(false);
    }
  };

  const previewBody =
    tplCategory === 'AUTHENTICATION'
      ? `${tplSamples[0] || '482910'} is your verification code. For your security, do not share this code.`
      : renderTemplateBody(tplBody, tplSamples);

  const previewHeader =
    tplCategory === 'AUTHENTICATION'
      ? ''
      : tplHeader.replace(/\{\{1\}\}/g, tplHeaderSample || 'Update');

  return (
    <div className="space-y-6">
      {/* Top KPI Status Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
        <button
          type="button"
          onClick={() => {
            setViewMode('list');
            setStatusFilter('ALL');
          }}
          className={`card-3d-lift rounded-2xl p-4 text-left cursor-pointer ${
            viewMode === 'list' && statusFilter === 'ALL' ? 'border-sky-300 dark:border-sky-500/45' : ''
          }`}
        >
          <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Total WABA Templates</p>
          <p className="text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100 mt-1">
            {counts.total}
          </p>
          <p className="text-[11px] text-slate-400 dark:text-slate-500 mt-1">Synced with Meta</p>
        </button>

        <button
          type="button"
          onClick={() => {
            setViewMode('list');
            setStatusFilter('APPROVED');
          }}
          className={`card-3d-lift rounded-2xl p-4 text-left cursor-pointer ${
            viewMode === 'list' && statusFilter === 'APPROVED' ? 'border-emerald-300 dark:border-emerald-500/45' : ''
          }`}
        >
          <p className="text-[11px] font-medium text-emerald-700 dark:text-emerald-300">Meta Approved</p>
          <p className="text-2xl font-bold font-mono tabular-nums text-emerald-700 dark:text-emerald-300 mt-1">
            {counts.approved}
          </p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">Ready to send live</p>
        </button>

        <button
          type="button"
          onClick={() => {
            setViewMode('list');
            setStatusFilter('PENDING');
          }}
          className={`card-3d-lift rounded-2xl p-4 text-left cursor-pointer ${
            viewMode === 'list' && statusFilter === 'PENDING' ? 'border-amber-300 dark:border-amber-500/45' : ''
          }`}
        >
          <p className="text-[11px] font-medium text-amber-700 dark:text-amber-400">Pending Review</p>
          <p className="text-2xl font-bold font-mono tabular-nums text-amber-700 dark:text-amber-400 mt-1">
            {counts.pending}
          </p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">In Meta review queue</p>
        </button>

        <button
          type="button"
          onClick={() => {
            setViewMode('list');
            setStatusFilter('REJECTED');
          }}
          className={`card-3d-lift rounded-2xl p-4 text-left cursor-pointer ${
            viewMode === 'list' && statusFilter === 'REJECTED' ? 'border-red-300 dark:border-rose-500/45' : ''
          }`}
        >
          <p className="text-[11px] font-medium text-red-600 dark:text-rose-400">Rejected</p>
          <p className="text-2xl font-bold font-mono tabular-nums text-red-600 dark:text-rose-400 mt-1">
            {counts.rejected}
          </p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">Needs edit &amp; resubmit</p>
        </button>

        <button
          type="button"
          onClick={() => {
            setViewMode('list');
            setStatusFilter('OTHER');
          }}
          className={`card-3d-lift rounded-2xl p-4 text-left cursor-pointer col-span-2 lg:col-span-1 ${
            viewMode === 'list' && statusFilter === 'OTHER' ? 'border-slate-300 dark:border-slate-700' : ''
          }`}
        >
          <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Paused / Disabled</p>
          <p className="text-2xl font-bold font-mono tabular-nums text-slate-700 dark:text-slate-300 mt-1">
            {counts.other}
          </p>
          <p className="text-[11px] text-slate-400 dark:text-slate-500 mt-1">Quality / limit flags</p>
        </button>
      </div>

      {/* Main Action Header Bar */}
      <div className="card-3d rounded-2xl px-5 py-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          {viewMode === 'create' ? (
            <button
              type="button"
              onClick={() => setViewMode('list')}
              className="btn-4d-white inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-700 dark:text-slate-300 rounded-xl cursor-pointer whitespace-nowrap"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Back to All Templates
            </button>
          ) : (
            <span className="nav-icon-pod text-sky-600 dark:text-sky-400">
              <LayoutTemplate className="w-4 h-4" />
            </span>
          )}
          <div>
            <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
              {viewMode === 'create'
                ? 'Create New Meta WhatsApp Template'
                : 'Meta WhatsApp Template Studio & Live Approval Tracker'}
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {viewMode === 'create'
                ? 'Submit directly to Meta Graph API for approval — live status updates right here.'
                : lastSyncedAt
                ? `Last synced with Meta at ${new Date(lastSyncedAt).toLocaleTimeString()}`
                : 'Create, inspect, test-send, delete, and track Meta Approved / Pending / Rejected status in one place.'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <label className="inline-flex items-center gap-2 px-3 py-2 well-3d rounded-xl text-xs font-medium text-slate-700 dark:text-slate-300 cursor-pointer whitespace-nowrap">
            <input
              type="checkbox"
              checked={autoPoll}
              onChange={(e) => setAutoPoll(e.target.checked)}
              className="accent-sky-600 cursor-pointer"
            />
            Auto-Check Status (30s)
          </label>

          <button
            type="button"
            disabled={syncing}
            onClick={() => void handleManualSync()}
            className="btn-4d-white inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-sky-700 dark:text-sky-300 rounded-xl cursor-pointer whitespace-nowrap disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
            {syncing ? 'Checking Meta...' : 'Sync Status from Meta'}
          </button>

          {viewMode === 'list' && (
            <button
              type="button"
              onClick={() => {
                setFormError(null);
                setViewMode('create');
              }}
              className="btn-4d-primary inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-xl cursor-pointer whitespace-nowrap"
            >
              <Plus className="w-4 h-4" />
              Create New Template
            </button>
          )}
        </div>
      </div>

      {/* VIEW 1: CREATE NEW META TEMPLATE BUILDER */}
      {viewMode === 'create' ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <form
            onSubmit={(e) => void handleCreateSubmit(e)}
            className="lg:col-span-7 card-3d rounded-2xl p-6 space-y-5"
          >
            {/* 1-Click Starter Presets */}
            <div className="space-y-2 pb-4 border-b border-[#E6EDF6] dark:border-slate-800/80">
              <div className="flex items-center gap-1.5 text-xs font-bold text-slate-800 dark:text-slate-200">
                <Sparkles className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400" />
                Quick 1-Click Starter Presets
              </div>
              <div className="flex flex-wrap gap-2">
                {STARTER_PRESETS.map((preset) => (
                  <button
                    key={preset.name}
                    type="button"
                    onClick={() => handleApplyPreset(preset)}
                    className="btn-4d-white px-3 py-1.5 text-[11px] font-semibold text-slate-700 dark:text-slate-300 rounded-xl cursor-pointer whitespace-nowrap"
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Name, Category, Language */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="md:col-span-1 space-y-1.5">
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Template Name
                </label>
                <input
                  type="text"
                  required
                  value={tplName}
                  onChange={(e) => setTplName(sanitizeTemplateName(e.target.value))}
                  placeholder="e.g. order_update_v1"
                  className="input-3d w-full px-3 py-2 text-xs font-mono rounded-xl"
                />
                <p className="text-[10px] text-slate-400 dark:text-slate-500">Lowercase letters, numbers, _ only</p>
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">Category</label>
                <select
                  value={tplCategory}
                  onChange={(e) =>
                    setTplCategory(
                      e.target.value as 'MARKETING' | 'UTILITY' | 'AUTHENTICATION'
                    )
                  }
                  className="input-3d w-full px-3 py-2 text-xs font-semibold rounded-xl"
                >
                  <option value="UTILITY">UTILITY (Orders, Alerts, Updates)</option>
                  <option value="MARKETING">MARKETING (Offers, Promos)</option>
                  <option value="AUTHENTICATION">AUTHENTICATION (OTP Codes)</option>
                </select>
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">Language</label>
                <select
                  value={tplLanguage}
                  onChange={(e) => setTplLanguage(e.target.value)}
                  className="input-3d w-full px-3 py-2 text-xs rounded-xl"
                >
                  {LANGUAGES.map((lang) => (
                    <option key={lang.code} value={lang.code}>
                      {lang.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {tplCategory === 'AUTHENTICATION' ? (
              <div className="well-3d p-4 rounded-xl space-y-2 text-xs text-slate-700 dark:text-slate-300">
                <p className="font-bold text-slate-900 dark:text-slate-100">Meta Official OTP Format</p>
                <p className="leading-relaxed">
                  Meta automatically generates the security message (
                  <span className="font-mono">{`{{1}} is your verification code.`}</span>) with a
                  10-minute expiry footer and a one-tap <strong className="text-slate-900 dark:text-slate-100">Copy Code</strong>{' '}
                  button for fastest approval.
                </p>
              </div>
            ) : (
              <>
                {/* Optional Header */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                      Header Text (Optional)
                    </label>
                    <span className="text-[11px] font-mono tabular-nums text-slate-400 dark:text-slate-500">
                      {tplHeader.length}/60
                    </span>
                  </div>
                  <input
                    type="text"
                    maxLength={60}
                    value={tplHeader}
                    onChange={(e) => setTplHeader(e.target.value)}
                    placeholder="e.g. Order Confirmed or Special Offer"
                    className="input-3d w-full px-3 py-2 text-xs rounded-xl"
                  />
                  {/\{\{1\}\}/.test(tplHeader) && (
                    <input
                      type="text"
                      value={tplHeaderSample}
                      onChange={(e) => setTplHeaderSample(e.target.value)}
                      placeholder="Sample value for Header {{1}}"
                      className="input-3d w-full px-3 py-1.5 text-xs rounded-xl mt-1.5"
                    />
                  )}
                </div>

                {/* Body Editor */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                      Message Body (Required)
                    </label>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={handleInsertVariable}
                        className="btn-4d-white px-2.5 py-1 text-[11px] font-semibold text-sky-700 dark:text-sky-300 rounded-lg cursor-pointer whitespace-nowrap"
                      >
                        + Add Variable {`{{${detectedVarCount + 1}}}`}
                      </button>
                      <span className="text-[11px] font-mono tabular-nums text-slate-400 dark:text-slate-500">
                        {tplBody.length}/1024
                      </span>
                    </div>
                  </div>
                  <textarea
                    rows={4}
                    maxLength={1024}
                    required
                    value={tplBody}
                    onChange={(e) => setTplBody(e.target.value)}
                    placeholder="Write your WhatsApp template message. Use {{1}}, {{2}} for dynamic fields."
                    className="input-3d w-full px-3.5 py-2.5 text-xs rounded-xl leading-relaxed"
                  />
                </div>

                {/* Automatic Sample Values for Meta Approval */}
                {detectedVarCount > 0 && (
                  <div className="well-3d p-4 rounded-xl space-y-2.5">
                    <div>
                      <p className="text-xs font-bold text-slate-800 dark:text-slate-200">
                        Sample Values for Meta Review (Required for {detectedVarCount} variable
                        {detectedVarCount > 1 ? 's' : ''})
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        Meta checks realistic example values before approving your template.
                      </p>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      {Array.from({ length: detectedVarCount }, (_, idx) => (
                        <div key={idx} className="space-y-1">
                          <label className="text-[11px] font-mono font-semibold text-sky-700 dark:text-sky-300">
                            Example for {`{{${idx + 1}}}`}
                          </label>
                          <input
                            type="text"
                            required
                            value={tplSamples[idx] || ''}
                            onChange={(e) => {
                              const next = [...tplSamples];
                              next[idx] = e.target.value;
                              setTplSamples(next);
                            }}
                            placeholder={`Sample for {{${idx + 1}}}`}
                            className="input-3d w-full px-3 py-1.5 text-xs rounded-xl"
                          />
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Optional Footer */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                      Footer Text (Optional)
                    </label>
                    <span className="text-[11px] font-mono tabular-nums text-slate-400 dark:text-slate-500">
                      {tplFooter.length}/60
                    </span>
                  </div>
                  <input
                    type="text"
                    maxLength={60}
                    value={tplFooter}
                    onChange={(e) => setTplFooter(e.target.value)}
                    placeholder="e.g. Reply STOP to unsubscribe"
                    className="input-3d w-full px-3 py-2 text-xs rounded-xl"
                  />
                </div>

                {/* Interactive Buttons Builder */}
                <div className="space-y-3 pt-3 border-t border-[#E6EDF6] dark:border-slate-800/80">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                        Interactive Buttons (Optional · {tplButtons.length}/3)
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        Add Quick Reply, Website URL, Phone Call, or Copy Code buttons.
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      <button
                        type="button"
                        disabled={tplButtons.length >= 3}
                        onClick={() => handleAddButton('QUICK_REPLY')}
                        className="btn-4d-white inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-slate-700 dark:text-slate-300 rounded-lg cursor-pointer disabled:opacity-40"
                      >
                        <Reply className="w-3 h-3 text-sky-600 dark:text-sky-400" />
                        Quick Reply
                      </button>
                      <button
                        type="button"
                        disabled={tplButtons.length >= 3}
                        onClick={() => handleAddButton('URL')}
                        className="btn-4d-white inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-slate-700 dark:text-slate-300 rounded-lg cursor-pointer disabled:opacity-40"
                      >
                        <ExternalLink className="w-3 h-3 text-sky-600 dark:text-sky-400" />
                        Website URL
                      </button>
                      <button
                        type="button"
                        disabled={tplButtons.length >= 3}
                        onClick={() => handleAddButton('PHONE_NUMBER')}
                        className="btn-4d-white inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-slate-700 dark:text-slate-300 rounded-lg cursor-pointer disabled:opacity-40"
                      >
                        <Phone className="w-3 h-3 text-sky-600 dark:text-sky-400" />
                        Phone
                      </button>
                      <button
                        type="button"
                        disabled={tplButtons.length >= 3}
                        onClick={() => handleAddButton('COPY_CODE')}
                        className="btn-4d-white inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-slate-700 dark:text-slate-300 rounded-lg cursor-pointer disabled:opacity-40"
                      >
                        <KeyRound className="w-3 h-3 text-sky-600 dark:text-sky-400" />
                        Copy Code
                      </button>
                    </div>
                  </div>

                  {tplButtons.length > 0 && (
                    <div className="space-y-2">
                      {tplButtons.map((btn, idx) => (
                        <div
                          key={idx}
                          className="well-3d p-3 rounded-xl flex flex-wrap items-center gap-2.5"
                        >
                          <span className="text-[10px] font-mono font-bold text-sky-700 dark:text-sky-300 w-24 shrink-0">
                            {btn.type.replace('_', ' ')}
                          </span>
                          <input
                            type="text"
                            maxLength={25}
                            value={btn.text}
                            onChange={(e) => {
                              const next = [...tplButtons];
                              next[idx] = { ...next[idx], text: e.target.value };
                              setTplButtons(next);
                            }}
                            placeholder="Button label (max 25 chars)"
                            className="input-3d flex-1 min-w-[130px] px-2.5 py-1.5 text-xs rounded-lg"
                          />
                          {btn.type === 'URL' && (
                            <input
                              type="url"
                              value={btn.url || ''}
                              onChange={(e) => {
                                const next = [...tplButtons];
                                next[idx] = { ...next[idx], url: e.target.value };
                                setTplButtons(next);
                              }}
                              placeholder="https://yoursite.com/offer"
                              className="input-3d flex-1 min-w-[180px] px-2.5 py-1.5 text-xs font-mono rounded-lg"
                            />
                          )}
                          {btn.type === 'PHONE_NUMBER' && (
                            <input
                              type="text"
                              value={btn.phone_number || ''}
                              onChange={(e) => {
                                const next = [...tplButtons];
                                next[idx] = { ...next[idx], phone_number: e.target.value };
                                setTplButtons(next);
                              }}
                              placeholder="+919266424088"
                              className="input-3d w-40 px-2.5 py-1.5 text-xs font-mono rounded-lg"
                            />
                          )}
                          {btn.type === 'COPY_CODE' && (
                            <input
                              type="text"
                              maxLength={20}
                              value={btn.example || ''}
                              onChange={(e) => {
                                const next = [...tplButtons];
                                next[idx] = { ...next[idx], example: e.target.value };
                                setTplButtons(next);
                              }}
                              placeholder="SAVE20"
                              className="input-3d w-32 px-2.5 py-1.5 text-xs font-mono rounded-lg"
                            />
                          )}
                          <button
                            type="button"
                            onClick={() =>
                              setTplButtons((prev) => prev.filter((_, i) => i !== idx))
                            }
                            className="btn-4d-icon p-1.5 text-slate-400 dark:text-slate-500 hover:text-red-600 dark:hover:text-rose-400 rounded-lg cursor-pointer"
                            title="Remove button"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </>
            )}

            {formError && (
              <div className="p-3 bg-red-50 dark:bg-rose-950/45 border border-red-200 dark:border-rose-500/40 rounded-xl text-xs text-red-800 dark:text-rose-200 leading-relaxed">
                {formError}
              </div>
            )}

            <div className="flex items-center justify-end gap-3 pt-4 border-t border-[#E6EDF6] dark:border-slate-800/80">
              <button
                type="button"
                onClick={() => setViewMode('list')}
                className="btn-4d-white px-4 py-2 text-xs font-semibold text-slate-600 dark:text-slate-400 rounded-xl cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting || !tplName.trim()}
                className="btn-4d-primary inline-flex items-center gap-2 px-5 py-2.5 text-xs font-semibold rounded-xl cursor-pointer disabled:opacity-50 whitespace-nowrap"
              >
                <Send className="w-3.5 h-3.5" />
                {submitting ? 'Submitting to Meta...' : 'Submit Template to Meta'}
              </button>
            </div>
          </form>

          {/* Right Live WhatsApp Phone Preview */}
          <aside className="lg:col-span-5 card-3d rounded-2xl p-6 space-y-4 sticky top-4">
            <div className="flex items-center justify-between border-b border-[#E6EDF6] dark:border-slate-800/80 pb-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">Live WhatsApp Preview</h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Exact customer view with sample variables applied.
                </p>
              </div>
              <span className="text-[11px] font-mono font-semibold text-sky-700 dark:text-sky-300">
                {tplCategory} · {tplLanguage}
              </span>
            </div>

            <div className="well-3d rounded-2xl p-5 space-y-3">
              <div className="card-3d rounded-2xl overflow-hidden max-w-sm mx-auto">
                <div className="p-4 space-y-2">
                  {previewHeader && (
                    <p className="text-xs font-bold text-slate-900 dark:text-slate-100">{previewHeader}</p>
                  )}
                  <p className="text-xs text-slate-800 dark:text-slate-200 whitespace-pre-wrap leading-relaxed">
                    {previewBody || 'Your WhatsApp message body will appear here...'}
                  </p>
                  {(tplCategory === 'AUTHENTICATION' || tplFooter) && (
                    <p className="text-[11px] text-slate-400 dark:text-slate-500 pt-1">
                      {tplCategory === 'AUTHENTICATION'
                        ? 'This code expires in 10 minutes.'
                        : tplFooter}
                    </p>
                  )}
                  <p className="text-[10px] font-mono tabular-nums text-slate-400 dark:text-slate-500 text-right">
                    {new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </p>
                </div>

                {(tplCategory === 'AUTHENTICATION' || tplButtons.length > 0) && (
                  <div className="border-t border-[#E6EDF6] dark:border-slate-800/80 divide-y divide-[#E6EDF6] dark:divide-slate-800/80 bg-[#FAFDFE]">
                    {tplCategory === 'AUTHENTICATION' ? (
                      <div className="py-2.5 px-3 text-center text-xs font-semibold text-sky-700 dark:text-sky-300 flex items-center justify-center gap-1.5">
                        <Copy className="w-3.5 h-3.5" />
                        Copy Code
                      </div>
                    ) : (
                      tplButtons.map((btn, idx) => (
                        <div
                          key={idx}
                          className="py-2.5 px-3 text-center text-xs font-semibold text-sky-700 dark:text-sky-300 flex items-center justify-center gap-1.5"
                        >
                          {btn.type === 'URL' && <ExternalLink className="w-3.5 h-3.5" />}
                          {btn.type === 'PHONE_NUMBER' && <Phone className="w-3.5 h-3.5" />}
                          {btn.type === 'COPY_CODE' && <Copy className="w-3.5 h-3.5" />}
                          {btn.type === 'QUICK_REPLY' && <Reply className="w-3.5 h-3.5" />}
                          <span>{btn.text || 'Button'}</span>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>

              <div className="text-center text-[11px] font-mono text-slate-500 dark:text-slate-400">
                Meta Name: <strong className="text-slate-800 dark:text-slate-200">{tplName || 'untitled_template'}</strong>
              </div>
            </div>

            <div className="well-3d p-4 rounded-xl text-[11px] text-slate-600 dark:text-slate-400 space-y-1.5 leading-relaxed">
              <p className="font-bold text-slate-800 dark:text-slate-200">Meta Fast-Approval Checklist</p>
              <p>• Most Utility &amp; Authentication templates approve within 30 seconds – 5 minutes.</p>
              <p>• Do not start or end the body with a variable like {`{{1}}`}.</p>
              <p>• Click <strong>Sync Status from Meta</strong> or enable <strong>Auto-Check (30s)</strong> to watch status switch from <strong>PENDING</strong> to <strong>APPROVED</strong> live.</p>
            </div>
          </aside>
        </div>
      ) : (
        /* VIEW 2: ALL TEMPLATES & LIVE META APPROVAL TRACKER */
        <div className="card-3d rounded-2xl overflow-hidden">
          <div className="px-5 py-4 border-b border-[#E6EDF6] dark:border-slate-800/80 bg-white dark:bg-[#11192A] flex flex-wrap items-center justify-between gap-3">
            <div className="segmented-3d-track inline-flex p-1 rounded-xl gap-1 flex-wrap">
              {(
                [
                  ['ALL', `All (${counts.total})`],
                  ['APPROVED', `Approved (${counts.approved})`],
                  ['PENDING', `Pending (${counts.pending})`],
                  ['REJECTED', `Rejected (${counts.rejected})`],
                  ['OTHER', `Paused/Other (${counts.other})`],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setStatusFilter(key)}
                  className={`px-3 py-1.5 text-xs rounded-lg cursor-pointer whitespace-nowrap ${
                    statusFilter === key
                      ? 'segmented-3d-tab-active'
                      : 'segmented-3d-tab font-medium'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-2.5 flex-wrap">
              <select
                value={categoryFilter}
                onChange={(e) =>
                  setCategoryFilter(
                    e.target.value as 'ALL' | 'UTILITY' | 'MARKETING' | 'AUTHENTICATION'
                  )
                }
                className="input-3d px-3 py-1.5 text-xs rounded-xl"
              >
                <option value="ALL">All Categories</option>
                <option value="UTILITY">UTILITY</option>
                <option value="MARKETING">MARKETING</option>
                <option value="AUTHENTICATION">AUTHENTICATION</option>
              </select>

              <div className="relative min-w-[200px]">
                <Search className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  placeholder="Search templates..."
                  className="input-3d w-full pl-8 pr-3 py-1.5 text-xs rounded-xl"
                />
              </div>
            </div>
          </div>

          {filteredTemplates.length === 0 ? (
            <div className="p-12 text-center space-y-3 bg-white dark:bg-[#11192A]">
              <p className="text-sm font-semibold text-slate-800 dark:text-slate-200">
                No WhatsApp templates match this filter
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
                Click &ldquo;Sync Status from Meta&rdquo; to load all templates from your Meta
                WhatsApp Business Account, or create a brand new template right now.
              </p>
              <div className="flex items-center justify-center gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={() => void handleManualSync()}
                  className="btn-4d-white inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-sky-700 dark:text-sky-300 rounded-xl cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Sync from Meta
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('create')}
                  className="btn-4d-primary inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-xl cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Create New Template
                </button>
              </div>
            </div>
          ) : (
            <div className="divide-y divide-[#EEF3F9] dark:divide-slate-800/80 bg-white dark:bg-[#11192A]">
              {filteredTemplates.map((tpl) => {
                const statusInfo = getStatusDisplay(tpl.status);
                const isApproved = tpl.status === 'APPROVED';
                const isMediaHeader =
                  tpl.headerFormat &&
                  tpl.headerFormat !== 'NONE' &&
                  tpl.headerFormat !== 'TEXT';

                return (
                  <div
                    key={tpl.id}
                    className="p-5 hover:bg-[#FAFDFE] dark:hover:bg-slate-800/60 transition-colors flex flex-col lg:flex-row lg:items-start justify-between gap-4"
                  >
                    <div className="space-y-2 min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2.5">
                        <h3 className="text-sm font-bold font-mono text-slate-900 dark:text-slate-100 truncate">
                          {tpl.name}
                        </h3>
                        <span className="text-slate-300">·</span>
                        <span
                          className={`inline-flex items-center gap-1 text-xs font-bold ${statusInfo.textClass}`}
                        >
                          {statusInfo.icon}
                          {statusInfo.label}
                        </span>
                        <span className="text-slate-300">·</span>
                        <span className="text-xs text-slate-600 dark:text-slate-400 font-medium">
                          {tpl.category} / {tpl.language}
                        </span>
                        {tpl.qualityScore && tpl.qualityScore !== 'UNKNOWN' && (
                          <>
                            <span className="text-slate-300">·</span>
                            <span
                              className={`text-[11px] font-mono font-semibold ${
                                tpl.qualityScore === 'GREEN'
                                  ? 'text-emerald-700 dark:text-emerald-300'
                                  : tpl.qualityScore === 'YELLOW'
                                  ? 'text-amber-700 dark:text-amber-400'
                                  : 'text-red-600 dark:text-rose-400'
                              }`}
                            >
                              Quality: {tpl.qualityScore}
                            </span>
                          </>
                        )}
                        {tpl.metaTemplateId && (
                          <>
                            <span className="text-slate-300">·</span>
                            <span className="text-[11px] font-mono text-slate-400 dark:text-slate-500">
                              ID: {tpl.metaTemplateId}
                            </span>
                          </>
                        )}
                      </div>

                      {tpl.headerText && (
                        <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">{tpl.headerText}</p>
                      )}
                      {isMediaHeader && (
                        <p className="text-[11px] font-mono text-amber-700 dark:text-amber-400">
                          Media Header Format: {tpl.headerFormat}
                        </p>
                      )}

                      <p className="text-xs text-slate-700 dark:text-slate-300 whitespace-pre-wrap leading-relaxed max-w-3xl">
                        {tpl.bodyText}
                      </p>

                      {tpl.footerText && (
                        <p className="text-[11px] text-slate-400 dark:text-slate-500">{tpl.footerText}</p>
                      )}

                      {tpl.buttons && tpl.buttons.length > 0 && (
                        <div className="flex flex-wrap items-center gap-2 pt-1 text-[11px] text-sky-700 dark:text-sky-300 font-medium">
                          {tpl.buttons.map((b, i) => (
                            <span
                              key={i}
                              className="inline-flex items-center gap-1 px-2.5 py-1 well-3d rounded-lg"
                            >
                              {b.type === 'URL' && <ExternalLink className="w-3 h-3" />}
                              {b.type === 'PHONE_NUMBER' && <Phone className="w-3 h-3" />}
                              {b.type === 'COPY_CODE' && <Copy className="w-3 h-3" />}
                              {b.type === 'QUICK_REPLY' && <Reply className="w-3 h-3" />}
                              {b.text}
                            </span>
                          ))}
                        </div>
                      )}

                      {tpl.status === 'REJECTED' && (
                        <div className="mt-2 p-3 bg-red-50 dark:bg-rose-950/45 border border-red-200 dark:border-rose-500/40 rounded-xl text-xs text-red-900 dark:text-rose-200 space-y-1 max-w-3xl">
                          <p className="font-bold">
                            Meta Rejected{tpl.rejectedReason ? `: ${tpl.rejectedReason}` : ''}
                          </p>
                          <p className="text-[11px] leading-relaxed">
                            {explainRejectionReason(tpl.rejectedReason)}
                          </p>
                        </div>
                      )}
                    </div>

                    {/* Row Action Controls */}
                    <div className="flex items-center gap-2 shrink-0 flex-wrap">
                      {isApproved && (
                        <button
                          type="button"
                          onClick={() => handleOpenTestSend(tpl)}
                          className="btn-4d-primary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-xl cursor-pointer whitespace-nowrap"
                        >
                          <Send className="w-3.5 h-3.5" />
                          Quick Test Send
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => handleCloneTemplate(tpl)}
                        className="btn-4d-white inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-300 rounded-xl cursor-pointer whitespace-nowrap"
                        title="Clone and edit as a new Meta template"
                      >
                        <Copy className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400" />
                        {tpl.status === 'REJECTED' ? 'Fix & Resubmit' : 'Clone'}
                      </button>

                      {confirmDeleteId === tpl.id ? (
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            disabled={deletingId === tpl.id}
                            onClick={async () => {
                              setDeletingId(tpl.id);
                              try {
                                await onDeleteTemplate(tpl);
                                setConfirmDeleteId(null);
                              } finally {
                                setDeletingId(null);
                              }
                            }}
                            className="btn-4d-danger px-2.5 py-1.5 text-xs font-semibold rounded-xl cursor-pointer whitespace-nowrap disabled:opacity-50"
                          >
                            {deletingId === tpl.id ? 'Deleting...' : 'Confirm Delete'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="btn-4d-icon p-1.5 text-slate-500 dark:text-slate-400 rounded-xl cursor-pointer"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(tpl.id)}
                          className="btn-4d-icon p-2 text-slate-400 dark:text-slate-500 hover:text-red-600 dark:hover:text-rose-400 rounded-xl cursor-pointer"
                          title="Delete template from Meta WABA & Workspace"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Quick Test Send Modal */}
      {testSendTemplate && (
        <div className="fixed inset-0 z-50 bg-slate-900/25 dark:bg-black/70 backdrop-blur-[2px] flex items-center justify-center p-4">
          <div className="modal-3d rounded-2xl animate-modal-pop w-full max-w-md overflow-hidden">
            <div className="px-5 py-4 border-b border-[#E6EDF6] dark:border-slate-800/80 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">Quick Test Send Template</h3>
                <p className="text-[11px] font-mono text-sky-700 dark:text-sky-300 mt-0.5">
                  {testSendTemplate.name} ({testSendTemplate.language})
                </p>
              </div>
              <button
                type="button"
                onClick={() => setTestSendTemplate(null)}
                className="btn-4d-icon p-1.5 text-slate-500 dark:text-slate-400 rounded-lg cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={(e) => void handleSendTestNow(e)} className="p-5 space-y-4 max-h-[80vh] overflow-y-auto">
              <div className="space-y-1">
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Recipient WhatsApp Number
                </label>
                <input
                  type="text"
                  required
                  value={testPhone}
                  onChange={(e) => setTestPhone(e.target.value)}
                  placeholder="919266424088"
                  className="input-3d w-full px-3 py-2 text-xs font-mono rounded-xl"
                />
              </div>

              {testSendTemplate.headerFormat &&
                ['IMAGE', 'VIDEO', 'DOCUMENT'].includes(testSendTemplate.headerFormat) && (
                  <div className="space-y-1">
                    <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                      Header {testSendTemplate.headerFormat} URL (optional)
                    </label>
                    <input
                      type="url"
                      value={testHeaderMediaUrl}
                      onChange={(e) => setTestHeaderMediaUrl(e.target.value)}
                      placeholder="Leave blank to use default sample media, or paste https:// URL"
                      className="input-3d w-full px-3 py-2 text-xs font-mono rounded-xl"
                    />
                  </div>
                )}

              {testVars.length > 0 && (
                <div className="space-y-2 well-3d p-3.5 rounded-xl">
                  <p className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">Template Variables</p>
                  {(() => {
                    const labels = getTemplateVariableLabels(testSendTemplate);
                    return testVars.map((val, idx) => (
                      <div key={idx} className="flex items-center gap-2">
                        <span className="text-xs font-mono text-slate-500 dark:text-slate-400 min-w-12 shrink-0">
                          {`{{${labels[idx] || idx + 1}}}`}
                        </span>
                        <input
                          type="text"
                          required
                          value={val}
                          onChange={(e) => {
                            const next = [...testVars];
                            next[idx] = e.target.value;
                            setTestVars(next);
                          }}
                          className="input-3d flex-1 px-2.5 py-1.5 text-xs rounded-lg"
                        />
                      </div>
                    ));
                  })()}
                </div>
              )}

              {(testSendTemplate.buttons || []).some(
                (b) => b.type === 'COPY_CODE' || (b.type === 'URL' && (b.url || '').includes('{{'))
              ) && (
                <div className="space-y-1">
                  <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Button Coupon / Dynamic URL Parameter (optional)
                  </label>
                  <input
                    type="text"
                    value={testButtonParam}
                    onChange={(e) => setTestButtonParam(e.target.value)}
                    placeholder="e.g., SAVE25 or tracking-id"
                    className="input-3d w-full px-3 py-2 text-xs font-mono rounded-xl"
                  />
                </div>
              )}

              <div className="p-3.5 bg-gradient-to-b from-[#EFF8FF] dark:from-sky-950/60 to-[#E1F2FE] dark:to-indigo-950/60 border border-sky-200 dark:border-sky-500/35 rounded-2xl text-xs text-slate-800 dark:text-slate-200 whitespace-pre-wrap leading-relaxed">
                {renderTemplateBody(testSendTemplate.bodyText, testVars)}
              </div>

              {testSendError && (
                <div className="px-3 py-2.5 bg-red-50 dark:bg-rose-950/45 border border-red-200 dark:border-rose-500/40 rounded-xl text-xs text-red-800 dark:text-rose-200 leading-relaxed">
                  {testSendError}
                </div>
              )}

              <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-[#E6EDF6] dark:border-slate-800/80">
                <button
                  type="button"
                  onClick={() => setTestSendTemplate(null)}
                  className="btn-4d-white px-4 py-2 text-xs font-semibold text-slate-600 dark:text-slate-400 rounded-xl cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={sendingTest || !testPhone.trim()}
                  className="btn-4d-primary inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-xl cursor-pointer disabled:opacity-50"
                >
                  <Send className="w-3.5 h-3.5" />
                  {sendingTest ? 'Sending...' : 'Send Live Test'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
