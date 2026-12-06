import React, { useState } from 'react';
import { X, MessageSquarePlus, ListTree, PhoneIncoming, ShieldCheck } from 'lucide-react';
import { apiFetch } from '../lib/api';

interface SimulatorDrawerProps {
  open: boolean;
  onClose: () => void;
  onToast: (message: string, tone?: 'info' | 'success' | 'error') => void;
}

export const SimulatorDrawer: React.FC<SimulatorDrawerProps> = ({
  open,
  onClose,
  onToast,
}) => {
  const [phone, setPhone] = useState('+919266424088');
  const [name, setName] = useState('Test Customer');
  const [text, setText] = useState('Hi');
  const [busy, setBusy] = useState(false);

  if (!open) return null;

  const triggerEvent = async (payload: Record<string, unknown>, label: string): Promise<void> => {
    setBusy(true);
    try {
      await apiFetch('/api/simulator/trigger', {
        method: 'POST',
        body: JSON.stringify({
          fromPhone: phone,
          contactName: name,
          ...payload,
        }),
      });
      onToast(`Webhook Simulator dispatched: ${label}`, 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Simulator event failed', 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-slate-900/15 backdrop-blur-[2px]">
      <div className="w-full max-w-md modal-3d h-full flex flex-col animate-drawer-in">
        <div className="px-5 py-4 border-b border-[#E6EDF6] dark:border-slate-800/80 flex items-center justify-between bg-gradient-to-b from-white dark:from-[#162036] to-[#FAFBFD] dark:to-[#11192A]">
          <div>
            <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">Webhook &amp; Call Simulator</h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Inject authentic Meta message &amp; WebRTC voice call webhooks through the live server.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="btn-4d-icon p-2 text-slate-500 dark:text-slate-400 rounded-lg cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-4 bg-[#FAFBFD] dark:bg-[#0B1222]">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Simulated Customer
              </label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="input-3d w-full px-3 py-2 text-xs rounded-xl"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                WhatsApp Phone
              </label>
              <input
                type="tel"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                className="input-3d w-full px-3 py-2 text-xs font-mono rounded-xl"
              />
            </div>
          </div>

          {/* 1. Incoming Text Message / IVR & AI Bot Trigger */}
          <div className="card-3d-lift p-4 rounded-2xl space-y-3">
            <div className="flex items-center gap-2 text-xs font-bold text-slate-900 dark:text-slate-100">
              <MessageSquarePlus className="w-4 h-4 text-sky-600 dark:text-sky-400" />
              Simulate Inbound WhatsApp Message
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Test your Visual IVR Welcome Menu, Keyword/Regex Rules, and Gemini AI Auto-Reply
              directly inside the Shared Inbox.
            </p>
            <div className="flex gap-2">
              <input
                type="text"
                value={text}
                onChange={(e) => setText(e.target.value)}
                className="input-3d flex-1 px-3 py-2 text-xs rounded-xl"
              />
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void triggerEvent({ kind: 'incoming_message', text }, `Inbound text "${text}"`)
                }
                className="btn-4d-primary px-4 py-2 text-xs font-semibold disabled:opacity-50 rounded-xl cursor-pointer whitespace-nowrap"
              >
                Send
              </button>
            </div>
            <div className="flex flex-wrap gap-2 pt-1">
              {[
                { label: 'IVR Menu ("Hi")', msg: 'Hi' },
                { label: 'Pricing Keyword', msg: 'What are your pricing plans?' },
                { label: 'Order Regex', msg: 'Please check ORD-45921' },
                { label: 'Human Escalation', msg: 'I need to speak with a human agent' },
              ].map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setText(preset.msg);
                    void triggerEvent(
                      { kind: 'incoming_message', text: preset.msg },
                      `Preset "${preset.label}"`
                    );
                  }}
                  className="btn-4d-white px-2.5 py-1.5 text-[11px] font-semibold text-sky-700 dark:text-sky-300 rounded-lg cursor-pointer disabled:opacity-50"
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>

          {/* 2. Interactive Button Clicks */}
          <div className="card-3d-lift p-4 rounded-2xl space-y-3">
            <div className="flex items-center gap-2 text-xs font-bold text-slate-900 dark:text-slate-100">
              <ListTree className="w-4 h-4 text-sky-600 dark:text-sky-400" />
              Simulate Interactive Menu Selection
            </div>
            <div className="grid grid-cols-3 gap-2">
              {[
                { id: 'opt_sales', title: '1. Sales' },
                { id: 'opt_support', title: '2. Support' },
                { id: 'opt_catalog', title: '3. Catalog' },
              ].map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void triggerEvent(
                      { kind: 'interactive_click', optionId: opt.id, optionTitle: opt.title },
                      `Menu click "${opt.title}"`
                    )
                  }
                  className="btn-4d-white py-2 px-2 text-xs font-semibold text-sky-700 dark:text-sky-300 rounded-xl cursor-pointer whitespace-nowrap"
                >
                  {opt.title}
                </button>
              ))}
            </div>
          </div>

          {/* 3. Incoming WhatsApp WebRTC Voice Call */}
          <div className="card-3d-lift p-4 rounded-2xl space-y-3">
            <div className="flex items-center gap-2 text-xs font-bold text-slate-900 dark:text-slate-100">
              <PhoneIncoming className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
              Simulate Incoming WhatsApp Call
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Triggers a live WebRTC SDP offer to the top Softphone widget and logs the call.
            </p>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void triggerEvent({ kind: 'incoming_call' }, `Incoming Call from ${name}`)
                }
                className="btn-4d-emerald py-2 px-3 text-xs font-semibold rounded-xl cursor-pointer disabled:opacity-50 inline-flex items-center justify-center gap-1.5"
              >
                <PhoneIncoming className="w-3.5 h-3.5" />
                Ring Softphone
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void triggerEvent(
                    { kind: 'grant_call_permission' },
                    `Call Permission Granted by ${name}`
                  )
                }
                className="btn-4d-white py-2 px-3 text-xs font-semibold text-sky-700 dark:text-sky-300 rounded-xl cursor-pointer disabled:opacity-50 inline-flex items-center justify-center gap-1.5"
              >
                <ShieldCheck className="w-3.5 h-3.5" />
                Grant Call Perm
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
