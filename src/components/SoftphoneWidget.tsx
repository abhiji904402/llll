import React, { useEffect, useRef, useState } from 'react';
import {
  Phone,
  PhoneCall,
  PhoneIncoming,
  PhoneOff,
  Mic,
  MicOff,
  Pause,
  Play,
  ChevronDown,
  ChevronUp,
  Volume2,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import type { Contact, IncomingCallOffer } from '../types';

export interface ActiveCallSession {
  callId: string;
  contactId?: string;
  contactPhone: string;
  contactName: string;
  direction: 'inbound' | 'outbound';
  state: 'ringing' | 'connecting' | 'active' | 'held';
  startedAt: number;
  connectedAt?: number;
  isSimulated: boolean;
  sdpOffer?: string;
}

interface SoftphoneWidgetProps {
  incomingOffer: IncomingCallOffer | null;
  incomingAnswer: { callId: string; sdpAnswer: string } | null;
  terminatedCallId?: string | null;
  callStatusEvent?: { callId: string; status: string; errorMessage?: string } | null;
  contacts: Contact[];
  outboundRequest: { phone: string; name: string; contactId?: string } | null;
  onClearOutboundRequest: () => void;
  onClearIncomingOffer: () => void;
  onClearIncomingAnswer: () => void;
  onClearTerminatedCall?: () => void;
  onClearCallStatusEvent?: () => void;
  onRequestCallConsent?: (phone: string, name?: string) => Promise<void>;
  onCallEnded: (summary: {
    callId: string;
    contactId?: string;
    contactPhone: string;
    contactName: string;
    direction: 'inbound' | 'outbound';
    status: 'ended' | 'missed' | 'rejected';
    durationSec: number;
    startedAt: number;
  }) => Promise<void>;
  onToast: (message: string, tone?: 'info' | 'success' | 'error') => void;
}

function waitForIceGathering(pc: RTCPeerConnection, timeoutMs = 2500): Promise<void> {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    let srflxTimer: number | null = null;
    const finish = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      if (srflxTimer !== null) window.clearTimeout(srflxTimer);
      pc.removeEventListener('icegatheringstatechange', onChange);
      pc.removeEventListener('icecandidate', onCandidate);
      resolve();
    };
    const timer = window.setTimeout(finish, timeoutMs);
    const onChange = () => {
      if (pc.iceGatheringState === 'complete') {
        finish();
      }
    };
    const onCandidate = (event: RTCPeerConnectionIceEvent) => {
      if (!event.candidate) {
        finish();
        return;
      }
      if (
        (event.candidate.type === 'srflx' || event.candidate.type === 'relay') &&
        srflxTimer === null
      ) {
        // Give 350ms for any additional candidates, then proceed promptly
        srflxTimer = window.setTimeout(finish, 350);
      }
    };
    pc.addEventListener('icegatheringstatechange', onChange);
    pc.addEventListener('icecandidate', onCandidate);
  });
}

function formatDuration(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export const SoftphoneWidget: React.FC<SoftphoneWidgetProps> = ({
  incomingOffer,
  incomingAnswer,
  terminatedCallId,
  callStatusEvent,
  contacts,
  outboundRequest,
  onClearOutboundRequest,
  onClearIncomingOffer,
  onClearIncomingAnswer,
  onClearTerminatedCall,
  onClearCallStatusEvent,
  onRequestCallConsent,
  onCallEnded,
  onToast,
}) => {
  const [expanded, setExpanded] = useState(false);
  const [session, setSession] = useState<ActiveCallSession | null>(null);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [muted, setMuted] = useState(false);
  const [dialInput, setDialInput] = useState('');
  const [micWarning, setMicWarning] = useState<string | null>(null);
  const [sendingConsent, setSendingConsent] = useState(false);
  const [callError, setCallError] = useState<{
    message: string;
    needsConsent?: boolean;
    pendingDial?: { phone: string; name?: string; contactId?: string };
  } | null>(null);

  const pcRef = useRef<RTCPeerConnection | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);
  const ringIntervalRef = useRef<number | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const contactsRef = useRef<Contact[]>(contacts);
  const handledOfferCallIdRef = useRef<string | null>(null);

  useEffect(() => {
    contactsRef.current = contacts;
  }, [contacts]);

  const stopRingtone = (): void => {
    if (ringIntervalRef.current !== null) {
      window.clearInterval(ringIntervalRef.current);
      ringIntervalRef.current = null;
    }
    if (audioCtxRef.current) {
      void audioCtxRef.current.close().catch(() => undefined);
      audioCtxRef.current = null;
    }
  };

  const startRingtone = (): void => {
    stopRingtone();
    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      if (ctx.state === 'suspended') {
        void ctx.resume().catch(() => undefined);
      }
      audioCtxRef.current = ctx;

      const playToneBurst = (): void => {
        if (!audioCtxRef.current || audioCtxRef.current.state === 'closed') return;
        const now = ctx.currentTime;
        const osc1 = ctx.createOscillator();
        const osc2 = ctx.createOscillator();
        const gain = ctx.createGain();
        osc1.frequency.value = 440;
        osc2.frequency.value = 480;
        gain.gain.setValueAtTime(0.06, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.85);
        osc1.connect(gain);
        osc2.connect(gain);
        gain.connect(ctx.destination);
        osc1.start(now);
        osc2.start(now);
        osc1.stop(now + 0.9);
        osc2.stop(now + 0.9);
      };

      playToneBurst();
      ringIntervalRef.current = window.setInterval(playToneBurst, 2200);
    } catch {
      // Browser autoplay restriction until user gesture
    }
  };

  const cleanupWebRtc = (): void => {
    stopRingtone();
    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((t) => t.stop());
      localStreamRef.current = null;
    }
    if (pcRef.current) {
      pcRef.current.close();
      pcRef.current = null;
    }
    setMuted(false);
    setMicWarning(null);
  };

  useEffect(() => {
    return () => {
      cleanupWebRtc();
    };
  }, []);

  // Incoming WebRTC offer from Meta webhook or Simulator (guarded so contact list refreshes never re-ring an active call)
  useEffect(() => {
    if (!incomingOffer) return;
    if (handledOfferCallIdRef.current === incomingOffer.callId) return;
    handledOfferCallIdRef.current = incomingOffer.callId;

    const matchedContact = contactsRef.current.find(
      (c) => c.phone.replace(/[^\d]/g, '') === incomingOffer.fromPhone.replace(/[^\d]/g, '')
    );
    setCallError(null);
    setSession({
      callId: incomingOffer.callId,
      contactId: matchedContact?.id,
      contactPhone: incomingOffer.fromPhone,
      contactName: matchedContact?.name || incomingOffer.fromName || incomingOffer.fromPhone,
      direction: 'inbound',
      state: 'ringing',
      startedAt: Date.now(),
      isSimulated: incomingOffer.isSimulated,
      sdpOffer: incomingOffer.sdpOffer,
    });
    setExpanded(true);
    startRingtone();
  }, [incomingOffer]);

  // Outbound call SDP answer received from Meta webhook
  useEffect(() => {
    if (!incomingAnswer || !pcRef.current) return;
    const applyAnswer = async () => {
      try {
        if (
          incomingAnswer.sdpAnswer &&
          pcRef.current &&
          pcRef.current.signalingState === 'have-local-offer'
        ) {
          await pcRef.current.setRemoteDescription({
            type: 'answer',
            sdp: incomingAnswer.sdpAnswer,
          });
          setSession((prev) =>
            prev ? { ...prev, state: 'active', connectedAt: prev.connectedAt || Date.now() } : null
          );
          onToast('WhatsApp call answered & connected!', 'success');
        }
      } catch (err) {
        console.error('Failed to apply remote SDP answer:', err);
      } finally {
        onClearIncomingAnswer();
      }
    };
    void applyAnswer();
  }, [incomingAnswer, onClearIncomingAnswer]);

  // Meta call status updates (RINGING / REJECTED / FAILED)
  useEffect(() => {
    if (!callStatusEvent) return;
    const st = String(callStatusEvent.status || '').toUpperCase();
    if (session && session.callId === callStatusEvent.callId) {
      if (st === 'FAILED' || st === 'REJECTED') {
        const current = session;
        cleanupWebRtc();
        setSession(null);
        onClearIncomingOffer();
        const reason =
          callStatusEvent.errorMessage ||
          (st === 'REJECTED'
            ? `Call declined by ${current.contactName}`
            : `Meta could not connect call to ${current.contactName}`);
        setCallError({
          message: reason,
          needsConsent: /138006|permission/i.test(reason),
          pendingDial: {
            phone: current.contactPhone,
            name: current.contactName,
            contactId: current.contactId,
          },
        });
        setExpanded(true);
        void onCallEnded({
          callId: current.callId,
          contactId: current.contactId,
          contactPhone: current.contactPhone,
          contactName: current.contactName,
          direction: current.direction,
          status: st === 'REJECTED' ? 'rejected' : 'missed',
          durationSec: 0,
          startedAt: current.startedAt,
        });
        onToast(reason, 'error');
      } else if (st === 'RINGING') {
        onToast(`Ringing ${session.contactName} on WhatsApp...`, 'info');
      }
    }
    onClearCallStatusEvent?.();
  }, [callStatusEvent]);

  // Remote party terminated or declined call via Meta webhook
  useEffect(() => {
    if (!terminatedCallId || !session) return;
    if (session.callId === terminatedCallId) {
      const current = session;
      const finalDuration = current.connectedAt
        ? Math.max(1, Math.floor((Date.now() - current.connectedAt) / 1000))
        : 0;
      cleanupWebRtc();
      setSession(null);
      onClearIncomingOffer();
      onClearTerminatedCall?.();
      void onCallEnded({
        callId: current.callId,
        contactId: current.contactId,
        contactPhone: current.contactPhone,
        contactName: current.contactName,
        direction: current.direction,
        status: current.connectedAt ? 'ended' : 'missed',
        durationSec: finalDuration,
        startedAt: current.startedAt,
      });
      onToast(`Call ended by ${current.contactName}`, 'info');
    } else {
      onClearTerminatedCall?.();
    }
  }, [terminatedCallId]);

  // Triggered from Inbox "Call on WhatsApp" button
  useEffect(() => {
    if (!outboundRequest) return;
    void startOutboundCall(outboundRequest.phone, outboundRequest.name, outboundRequest.contactId);
    onClearOutboundRequest();
  }, [outboundRequest]);

  // Live duration ticker
  useEffect(() => {
    if (!session || (session.state !== 'active' && session.state !== 'held')) {
      setElapsedSec(0);
      return;
    }
    const base = session.connectedAt || Date.now();
    const timer = window.setInterval(() => {
      setElapsedSec(Math.max(0, Math.floor((Date.now() - base) / 1000)));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [session?.state, session?.connectedAt]);

  const matchedContact = session
    ? contacts.find(
        (c) =>
          c.id === session.contactId ||
          c.phone.replace(/[^\d]/g, '') === session.contactPhone.replace(/[^\d]/g, '')
      )
    : undefined;

  const acquireAudioAndPeer = async (): Promise<{
    pc: RTCPeerConnection;
    stream: MediaStream | null;
  }> => {
    const pc = new RTCPeerConnection({
      iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' },
        { urls: 'stun:stun2.l.google.com:19302' },
      ],
    });
    pcRef.current = pc;

    pc.ontrack = (event) => {
      if (remoteAudioRef.current) {
        const remoteStream = event.streams[0] || new MediaStream([event.track]);
        remoteAudioRef.current.srcObject = remoteStream;
        void remoteAudioRef.current.play().catch(() => undefined);
      }
    };

    let stream: MediaStream | null = null;
    try {
      if (navigator.mediaDevices?.getUserMedia) {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        });
        localStreamRef.current = stream;
        stream.getAudioTracks().forEach((track) => {
          pc.addTrack(track, stream as MediaStream);
        });
      }
    } catch {
      setMicWarning('Microphone unavailable or denied; allow microphone permission for two-way voice.');
      try {
        pc.addTransceiver('audio', { direction: 'sendrecv' });
      } catch {
        // Ignore if browser does not support addTransceiver
      }
    }

    return { pc, stream };
  };

  const handleAcceptCall = async (): Promise<void> => {
    if (!session) return;
    const current = session;
    stopRingtone();
    onClearIncomingOffer();
    setSession((prev) => (prev ? { ...prev, state: 'connecting' } : null));

    try {
      // Step 1: Prepare local WebRTC audio tracks & generate SDP answer with ICE candidates
      const { pc } = await acquireAudioAndPeer();
      let sdpAnswer = 'v=0\r\no=- 0 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n';

      if (!current.isSimulated && current.sdpOffer && current.sdpOffer.includes('v=0')) {
        await pc.setRemoteDescription({ type: 'offer', sdp: current.sdpOffer });
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        await waitForIceGathering(pc, 2500);
        sdpAnswer = pc.localDescription?.sdp || answer.sdp || sdpAnswer;
      }

      // Step 2: Optional pre_accept to warm up Meta's SRTP media path (non-fatal if skipped)
      try {
        await apiFetch('/api/calls/signal', {
          method: 'POST',
          body: JSON.stringify({
            action: 'pre_accept',
            callId: current.callId,
            sdp: sdpAnswer,
            sdpType: 'answer',
          }),
        });
      } catch {
        // pre_accept is optional per Meta Calling API spec; proceed directly to accept
      }

      // Step 3: Officially accept via Graph API /calls endpoint
      await apiFetch('/api/calls/signal', {
        method: 'POST',
        body: JSON.stringify({
          action: 'accept',
          callId: current.callId,
          sdp: sdpAnswer,
          sdpType: 'answer',
        }),
      });

      setSession((prev) =>
        prev
          ? {
              ...prev,
              state: 'active',
              connectedAt: Date.now(),
            }
          : null
      );
      onToast(`Connected WhatsApp voice call with ${current.contactName}`, 'success');
    } catch (err) {
      cleanupWebRtc();
      onClearIncomingOffer();
      setSession(null);
      const errMsg = err instanceof Error ? err.message : 'Unable to answer WhatsApp call';
      setCallError({ message: errMsg });
      onToast(errMsg, 'error');
    }
  };

  const handleRejectCall = async (): Promise<void> => {
    if (!session) return;
    const current = session;
    cleanupWebRtc();
    setSession(null);
    onClearIncomingOffer();

    try {
      await apiFetch('/api/calls/signal', {
        method: 'POST',
        body: JSON.stringify({ action: 'reject', callId: current.callId }),
      });
    } catch {
      // Best-effort reject signal
    }

    await onCallEnded({
      callId: current.callId,
      contactId: current.contactId,
      contactPhone: current.contactPhone,
      contactName: current.contactName,
      direction: current.direction,
      status: 'rejected',
      durationSec: 0,
      startedAt: current.startedAt,
    });
    onToast(`Rejected call from ${current.contactName}`, 'info');
  };

  const handleEndCall = async (): Promise<void> => {
    if (!session) return;
    const current = session;
    const finalDuration = current.connectedAt
      ? Math.max(1, Math.floor((Date.now() - current.connectedAt) / 1000))
      : 0;

    cleanupWebRtc();
    setSession(null);
    onClearIncomingOffer();

    try {
      await apiFetch('/api/calls/signal', {
        method: 'POST',
        body: JSON.stringify({ action: 'terminate', callId: current.callId }),
      });
    } catch {
      // Best-effort terminate
    }

    await onCallEnded({
      callId: current.callId,
      contactId: current.contactId,
      contactPhone: current.contactPhone,
      contactName: current.contactName,
      direction: current.direction,
      status: current.connectedAt ? 'ended' : 'missed',
      durationSec: finalDuration,
      startedAt: current.startedAt,
    });
    onToast(`Call ended (${formatDuration(finalDuration)})`, 'info');
  };

  const startOutboundCall = async (
    phone: string,
    name?: string,
    contactId?: string
  ): Promise<void> => {
    let digits = phone.replace(/[^\d]/g, '');
    if (digits.length === 11 && digits.startsWith('0')) {
      digits = digits.slice(1);
    }
    if (digits.length === 10 && /^[6-9]/.test(digits)) {
      digits = `91${digits}`;
    }
    if (!digits) return;
    const clean = `+${digits}`;

    const matched = contactsRef.current.find(
      (c) => c.id === contactId || c.phone.replace(/[^\d]/g, '') === digits
    );

    setExpanded(true);
    setCallError(null);

    const tempId = `wacid.OUT_${Date.now()}`;
    setSession({
      callId: tempId,
      contactId: matched?.id || contactId,
      contactPhone: clean,
      contactName: matched?.name || name || clean,
      direction: 'outbound',
      state: 'connecting',
      startedAt: Date.now(),
      isSimulated: false,
    });

    try {
      const { pc } = await acquireAudioAndPeer();
      const offer = await pc.createOffer({ offerToReceiveAudio: true });
      await pc.setLocalDescription(offer);
      await waitForIceGathering(pc, 2500);

      const res = await apiFetch<{ callId: string; mode: 'live' | 'simulator' }>(
        '/api/calls/signal',
        {
          method: 'POST',
          body: JSON.stringify({
            action: 'connect',
            to: digits,
            sdp: pc.localDescription?.sdp || offer.sdp,
            sdpType: 'offer',
          }),
        }
      );

      if (res.mode === 'simulator') {
        setSession((prev) =>
          prev
            ? {
                ...prev,
                callId: res.callId || prev.callId,
                state: 'active',
                connectedAt: Date.now(),
                isSimulated: true,
              }
            : null
        );
        onToast(`Simulator call connected to ${matched?.name || clean}`, 'success');
      } else {
        setSession((prev) =>
          prev
            ? {
                ...prev,
                callId: res.callId || prev.callId,
                state: 'connecting',
                isSimulated: false,
              }
            : null
        );
        onToast(`Ringing ${matched?.name || clean} on WhatsApp...`, 'info');
      }
    } catch (err) {
      cleanupWebRtc();
      setSession(null);
      const errMsg = err instanceof Error ? err.message : 'Outbound call failed';
      setCallError({
        message: errMsg,
        needsConsent: /138006|permission/i.test(errMsg),
        pendingDial: {
          phone: clean,
          name: matched?.name || name || clean,
          contactId: matched?.id || contactId,
        },
      });
      onToast(errMsg, 'error');
    }
  };

  const toggleMute = (): void => {
    const nextMuted = !muted;
    setMuted(nextMuted);
    if (localStreamRef.current) {
      localStreamRef.current.getAudioTracks().forEach((track) => {
        track.enabled = !nextMuted;
      });
    }
  };

  const toggleHold = (): void => {
    setSession((prev) => {
      if (!prev) return null;
      const nextState = prev.state === 'held' ? 'active' : 'held';
      if (localStreamRef.current) {
        localStreamRef.current.getAudioTracks().forEach((track) => {
          track.enabled = nextState === 'active' && !muted;
        });
      }
      return { ...prev, state: nextState };
    });
  };

  return (
    <div className="relative">
      <audio ref={remoteAudioRef} autoPlay playsInline className="hidden" />
      {/* Compact Top-Right Persistent Softphone Trigger */}
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className={`inline-flex items-center gap-1.5 sm:gap-2.5 px-2.5 sm:px-4 py-2 min-h-[40px] rounded-xl text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer ${
          session?.state === 'ringing'
            ? 'btn-4d-emerald'
            : session?.state === 'active' || session?.state === 'held'
            ? 'btn-4d-primary'
            : 'btn-4d-white text-slate-800 dark:text-slate-200'
        }`}
      >
        {session?.state === 'ringing' ? (
          <PhoneIncoming className="w-3.5 h-3.5" />
        ) : session ? (
          <PhoneCall className="w-3.5 h-3.5" />
        ) : (
          <Phone className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
        )}

        {session ? (
          <span className="font-mono tabular-nums max-w-[110px] sm:max-w-none truncate">
            {session.state === 'ringing'
              ? `Incoming: ${session.contactName}`
              : session.state === 'held'
              ? `Hold · ${formatDuration(elapsedSec)}`
              : `${formatDuration(elapsedSec)}`}
          </span>
        ) : (
          <>
            <span className="hidden sm:inline">WebRTC Softphone</span>
            <span className="sm:hidden">Call</span>
          </>
        )}

        {expanded ? <ChevronUp className="w-3.5 h-3.5 opacity-75" /> : <ChevronDown className="w-3.5 h-3.5 opacity-75" />}
      </button>

      {/* Expanded Floating 3D Porcelain Softphone Drawer */}
      {expanded && (
        <div className="fixed sm:absolute right-3 sm:right-0 top-[60px] sm:top-auto sm:mt-2.5 w-[calc(100vw-24px)] sm:w-80 max-w-sm modal-3d rounded-2xl z-50 overflow-hidden animate-modal-pop">
          <div className="px-4 py-3 bg-gradient-to-r from-emerald-50/75 dark:from-emerald-950/50 via-sky-50/60 dark:via-sky-950/40 to-white dark:to-[#11192A] border-b border-[#E6EDF6] dark:border-slate-800/80 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Volume2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
              <span className="text-xs font-bold text-slate-900 dark:text-slate-100">WhatsApp Business Calling</span>
            </div>
            <span className="text-[11px] font-mono font-semibold text-emerald-700 dark:text-emerald-300">
              {session ? session.state.toUpperCase() : 'READY'}
            </span>
          </div>

          {session ? (
            <div className="p-4">
              {/* Caller CRM Info Popup */}
              <div className="flex items-center gap-3 mb-4">
                {matchedContact?.avatarUrl ? (
                  <img
                    src={matchedContact.avatarUrl}
                    alt={session.contactName}
                    referrerPolicy="no-referrer"
                    className="w-11 h-11 rounded-full object-cover border border-[#E2EBF5] dark:border-slate-800/80 shadow-sm shrink-0"
                  />
                ) : (
                  <div className="w-11 h-11 rounded-full bg-sky-50 dark:bg-sky-950/45 border border-sky-100 dark:border-sky-500/30 text-sky-700 dark:text-sky-300 font-bold text-sm flex items-center justify-center shrink-0">
                    {session.contactName.slice(0, 2).toUpperCase()}
                  </div>
                )}
                <div className="min-w-0">
                  <p className="text-sm font-bold text-slate-900 dark:text-slate-100 truncate">
                    {session.contactName}
                  </p>
                  <p className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                    {session.contactPhone}
                  </p>
                  {matchedContact && (
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                      {matchedContact.company || 'CRM Contact'} · {matchedContact.leadStage}
                    </p>
                  )}
                </div>
              </div>

              {session.state === 'ringing' ? (
                <div className="space-y-3">
                  <p className="text-xs text-emerald-800 dark:text-emerald-200 bg-emerald-50/80 dark:bg-emerald-950/45 border border-emerald-200 dark:border-emerald-500/35 rounded-xl px-3 py-2">
                    Incoming WhatsApp WebRTC voice call (Opus 48kHz)
                  </p>
                  <div className="grid grid-cols-2 gap-2.5">
                    <button
                      type="button"
                      onClick={() => void handleAcceptCall()}
                      className="btn-4d-emerald inline-flex items-center justify-center gap-1.5 px-3 py-2.5 text-xs font-semibold rounded-xl cursor-pointer"
                    >
                      <PhoneCall className="w-3.5 h-3.5" />
                      Accept
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleRejectCall()}
                      className="btn-4d-danger inline-flex items-center justify-center gap-1.5 px-3 py-2.5 text-xs font-semibold rounded-xl cursor-pointer"
                    >
                      <PhoneOff className="w-3.5 h-3.5" />
                      Reject
                    </button>
                  </div>
                </div>
              ) : (
                <div className="space-y-4">
                  <div className="text-center py-3.5 well-3d rounded-xl">
                    <p className="text-2xl font-mono font-bold tabular-nums text-slate-900 dark:text-slate-100">
                      {formatDuration(elapsedSec)}
                    </p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                      {session.state === 'held'
                        ? 'Call on Hold · Audio Paused'
                        : session.state === 'connecting'
                        ? 'Negotiating WebRTC SDP...'
                        : 'Encrypted SRTP Voice Connected'}
                    </p>
                  </div>

                  {micWarning && (
                    <p className="text-[11px] text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/45 border border-amber-200 dark:border-amber-500/40 rounded-lg px-2.5 py-1.5">
                      {micWarning}
                    </p>
                  )}

                  <div className="grid grid-cols-3 gap-2.5">
                    <button
                      type="button"
                      onClick={toggleMute}
                      className={`flex flex-col items-center justify-center gap-1 py-2.5 rounded-xl text-xs font-semibold cursor-pointer ${
                        muted
                          ? 'btn-4d-amber'
                          : 'btn-4d-white text-slate-700 dark:text-slate-300'
                      }`}
                    >
                      {muted ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
                      <span>{muted ? 'Unmute' : 'Mute'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={toggleHold}
                      className={`flex flex-col items-center justify-center gap-1 py-2.5 rounded-xl text-xs font-semibold cursor-pointer ${
                        session.state === 'held'
                          ? 'btn-4d-amber'
                          : 'btn-4d-white text-slate-700 dark:text-slate-300'
                      }`}
                    >
                      {session.state === 'held' ? (
                        <Play className="w-4 h-4" />
                      ) : (
                        <Pause className="w-4 h-4" />
                      )}
                      <span>{session.state === 'held' ? 'Resume' : 'Hold'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleEndCall()}
                      className="btn-4d-danger flex flex-col items-center justify-center gap-1 py-2.5 rounded-xl text-xs font-semibold cursor-pointer"
                    >
                      <PhoneOff className="w-4 h-4" />
                      <span>End</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="p-4 space-y-3.5">
              {callError && (
                <div className="p-3 bg-red-50/90 dark:bg-rose-950/50 border border-red-200 dark:border-rose-500/40 rounded-xl space-y-2">
                  <p className="text-[11px] font-semibold text-red-900 dark:text-rose-200 leading-relaxed">
                    {callError.message}
                  </p>
                  <div className="flex items-center gap-2 flex-wrap">
                    {callError.needsConsent && callError.pendingDial && onRequestCallConsent && (
                      <button
                        type="button"
                        disabled={sendingConsent}
                        onClick={async () => {
                          if (!callError.pendingDial) return;
                          setSendingConsent(true);
                          try {
                            await onRequestCallConsent(
                              callError.pendingDial.phone,
                              callError.pendingDial.name
                            );
                            setCallError(null);
                          } catch (err) {
                            setCallError((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    message:
                                      err instanceof Error
                                        ? err.message
                                        : 'Failed to send call permission request',
                                  }
                                : null
                            );
                          } finally {
                            setSendingConsent(false);
                          }
                        }}
                        className="btn-4d-emerald px-2.5 py-1.5 text-[11px] font-semibold rounded-lg cursor-pointer disabled:opacity-50"
                      >
                        {sendingConsent ? 'Sending...' : 'Send Call Consent on WhatsApp'}
                      </button>
                    )}
                    {callError.pendingDial && (
                      <button
                        type="button"
                        onClick={() =>
                          void startOutboundCall(
                            callError.pendingDial!.phone,
                            callError.pendingDial!.name,
                            callError.pendingDial!.contactId
                          )
                        }
                        className="btn-4d-white px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 dark:text-slate-300 rounded-lg cursor-pointer"
                      >
                        Retry Call
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setCallError(null)}
                      className="px-2 py-1 text-[11px] font-medium text-red-700 dark:text-rose-300 hover:underline cursor-pointer"
                    >
                      Dismiss
                    </button>
                  </div>
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                  Outbound WhatsApp Number
                </label>
                <div className="flex gap-2">
                  <input
                    type="tel"
                    value={dialInput}
                    onChange={(e) => setDialInput(e.target.value)}
                    placeholder="919266424088"
                    className="input-3d flex-1 px-3 py-2 text-xs font-mono rounded-xl"
                  />
                  <button
                    type="button"
                    onClick={() => void startOutboundCall(dialInput)}
                    disabled={!dialInput.trim()}
                    className="btn-4d-primary px-4 py-2 text-xs font-semibold disabled:opacity-40 rounded-xl cursor-pointer whitespace-nowrap"
                  >
                    Call
                  </button>
                </div>
              </div>

              <div className="pt-2.5 border-t border-[#E6EDF6] dark:border-slate-800/80">
                <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 mb-2">
                  Permitted Contacts Quick-Dial
                </p>
                <div className="space-y-1.5 max-h-44 overflow-y-auto pr-0.5">
                  {contacts.slice(0, 4).map((c) => (
                    <div
                      key={c.id}
                      className="flex items-center justify-between py-2 px-2.5 rounded-xl bg-white dark:bg-[#11192A] hover:bg-[#F7FAFE] dark:hover:bg-slate-800/60 border border-transparent hover:border-[#E2EBF5] dark:hover:border-slate-700/80 transition-colors"
                    >
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-slate-800 dark:text-slate-200 truncate">{c.name}</p>
                        <p className="text-[11px] font-mono text-slate-400 dark:text-slate-500">
                          {c.phone} ·{' '}
                          <span
                            className={
                              c.callPermissionStatus === 'granted'
                                ? 'text-emerald-600 dark:text-emerald-400 font-medium'
                                : 'text-slate-400 dark:text-slate-500'
                            }
                          >
                            {c.callPermissionStatus === 'granted' ? 'Permitted' : 'No consent'}
                          </span>
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => void startOutboundCall(c.phone, c.name, c.id)}
                        className="btn-4d-icon p-2 text-sky-600 dark:text-sky-400 rounded-lg cursor-pointer shrink-0"
                        title={`Call ${c.name}`}
                      >
                        <PhoneCall className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
