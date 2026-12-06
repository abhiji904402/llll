import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Video,
  VideoOff,
  Mic,
  MicOff,
  Monitor,
  MonitorOff,
  PhoneOff,
  Users,
  Plus,
  Clock,
  Play,
  MessageSquare,
  Send,
  Copy,
  Trash2,
  RefreshCw,
  AlertTriangle,
  Wifi,
  WifiOff,
  KeyRound,
  Camera,
  Loader2,
  Power,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { subscribeRtdbMeetingsPulse } from '../lib/realtimeDb';
import type {
  AgentProfile,
  MeetingChatMessage,
  MeetingParticipant,
  MeetingRoom,
} from '../types';

interface MeetingsManagerProps {
  currentUserId: string;
  currentUserName: string;
  isAdmin: boolean;
  agents: AgentProfile[];
  wsConnected: boolean;
  sendWsMessage: (msg: Record<string, unknown>) => boolean;
  subscribeMeetingEvents: (
    handler: (event: string, payload: Record<string, unknown>) => void
  ) => () => void;
  onToast: (message: string, tone?: 'info' | 'success' | 'error') => void;
}

const RTC_CONFIG: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
  ],
};

function formatMediaError(err: unknown, kind: 'camera' | 'microphone'): string {
  const label = kind === 'camera' ? 'Camera' : 'Microphone';
  const name = err instanceof DOMException ? err.name : '';
  const msg = err instanceof Error ? err.message : '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return `${label} permission is blocked. Allow ${label} in your browser site permissions (lock/camera icon in the address bar) and click Retry.`;
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return `No ${label.toLowerCase()} device detected on this device.`;
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return `${label} is already in use by another app or tab. Close the other app and click Retry.`;
  }
  if (name === 'OverconstrainedError') {
    return `${label} constraints are not supported by your hardware.`;
  }
  if (typeof window !== 'undefined' && !window.isSecureContext) {
    return `${label} requires HTTPS to work in browser.`;
  }
  return msg
    ? `${label} error: ${msg}`
    : `Unable to access ${label.toLowerCase()}. Check browser permissions and try again.`;
}

interface RemoteParticipantTileProps {
  participant: MeetingParticipant;
  stream?: MediaStream;
}

const RemoteParticipantTile: React.FC<RemoteParticipantTileProps> = ({ participant, stream }) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [hasActiveVideo, setHasActiveVideo] = useState(false);

  useEffect(() => {
    const videoEl = videoRef.current;
    const audioEl = audioRef.current;

    if (!stream) {
      if (videoEl) videoEl.srcObject = null;
      if (audioEl) audioEl.srcObject = null;
      setHasActiveVideo(false);
      return undefined;
    }

    const videoTracks = stream.getVideoTracks().filter((t) => t.readyState === 'live');
    const audioTracks = stream.getAudioTracks().filter((t) => t.readyState === 'live');

    if (videoEl) {
      if (videoTracks.length > 0) {
        videoEl.srcObject = new MediaStream(videoTracks);
        void videoEl.play().catch(() => undefined);
      } else {
        videoEl.srcObject = null;
      }
    }

    if (audioEl) {
      if (audioTracks.length > 0) {
        audioEl.srcObject = new MediaStream(audioTracks);
        void audioEl.play().catch(() => undefined);
      } else {
        audioEl.srcObject = null;
      }
    }

    const checkTracks = () => {
      const liveVid = stream
        .getVideoTracks()
        .some((t) => t.readyState === 'live' && t.enabled && !t.muted);
      setHasActiveVideo(liveVid && (!participant.isVideoMuted || participant.isScreenSharing));
    };
    checkTracks();

    const tracks = stream.getTracks();
    tracks.forEach((t) => {
      t.addEventListener('unmute', checkTracks);
      t.addEventListener('mute', checkTracks);
      t.addEventListener('ended', checkTracks);
    });
    return () => {
      tracks.forEach((t) => {
        t.removeEventListener('unmute', checkTracks);
        t.removeEventListener('mute', checkTracks);
        t.removeEventListener('ended', checkTracks);
      });
    };
  }, [stream, participant.isVideoMuted, participant.isScreenSharing]);

  const showVideo = Boolean(
    stream && hasActiveVideo && (!participant.isVideoMuted || participant.isScreenSharing)
  );

  return (
    <div className="bg-slate-900 rounded-2xl overflow-hidden relative border border-slate-800 flex flex-col items-center justify-center min-h-[220px]">
      {/* Dedicated remote audio element ensures voice always plays even when remote camera is off */}
      <audio ref={audioRef} autoPlay playsInline />
      {/* Keep video mounted without display:none so frames paint immediately when camera turns on */}
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted
        onLoadedMetadata={(e) => {
          void e.currentTarget.play().catch(() => undefined);
        }}
        className={`w-full h-full object-cover transition-opacity duration-150 ${
          showVideo ? 'opacity-100' : 'opacity-0 pointer-events-none absolute inset-0'
        }`}
      />
      {!showVideo && (
        <div className="flex flex-col items-center justify-center gap-2 p-4 z-10">
          <div className="w-16 h-16 rounded-full bg-sky-900/80 text-sky-200 font-bold text-lg flex items-center justify-center border border-sky-700">
            {participant.name.slice(0, 2).toUpperCase()}
          </div>
          <p className="text-xs font-semibold text-white">{participant.name}</p>
          <span className="text-[11px] text-slate-400 dark:text-slate-500">
            {participant.isVideoMuted ? 'Camera off' : 'Connecting video...'}
          </span>
        </div>
      )}
      <div className="absolute bottom-3 left-3 right-3 flex items-center justify-between gap-2 pointer-events-none z-10">
        <span className="bg-black/65 backdrop-blur-md px-2.5 py-1 rounded-lg text-xs font-medium text-white inline-flex items-center gap-1.5 truncate">
          <span className="truncate">{participant.name}</span>
          {participant.isScreenSharing && (
            <span className="text-[10px] font-semibold text-emerald-400">· Screen</span>
          )}
        </span>
        <span
          className={`px-2 py-1 rounded-lg text-[11px] font-medium backdrop-blur-md ${
            participant.isAudioMuted ? 'bg-red-600/80 text-white' : 'bg-black/65 text-emerald-400'
          }`}
        >
          {participant.isAudioMuted ? 'Muted' : 'Mic On'}
        </span>
      </div>
    </div>
  );
};

export const MeetingsManager: React.FC<MeetingsManagerProps> = ({
  currentUserId,
  currentUserName,
  isAdmin,
  wsConnected,
  sendWsMessage,
  subscribeMeetingEvents,
  onToast,
}) => {
  const [meetings, setMeetings] = useState<MeetingRoom[]>([]);
  const [loadingRooms, setLoadingRooms] = useState(true);
  const [creatingRoom, setCreatingRoom] = useState(false);

  // Active room state (strictly server-authoritative — never faked as "live" until server confirms)
  const [activeMeeting, setActiveMeeting] = useState<MeetingRoom | null>(null);
  const [roomJoined, setRoomJoined] = useState(false);
  const [selfPeerId, setSelfPeerId] = useState<string | null>(null);
  const [remoteParticipants, setRemoteParticipants] = useState<MeetingParticipant[]>([]);
  const [remoteStreams, setRemoteStreams] = useState<Record<string, MediaStream>>({});
  const [chatMessages, setChatMessages] = useState<MeetingChatMessage[]>([]);
  const [chatInput, setChatInput] = useState('');

  // Local media state (strictly reflects actual live hardware MediaStreamTracks)
  const [isAudioMuted, setIsAudioMuted] = useState(true);
  const [isVideoMuted, setIsVideoMuted] = useState(true);
  const [isScreenSharing, setIsScreenSharing] = useState(false);
  const [cameraBusy, setCameraBusy] = useState(false);
  const [micBusy, setMicBusy] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [micError, setMicError] = useState<string | null>(null);
  const [videoDevices, setVideoDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedCameraId, setSelectedCameraId] = useState<string>('');
  const [localStreamTick, setLocalStreamTick] = useState(0);
  const [screenStreamTick, setScreenStreamTick] = useState(0);

  // Lobby modals / inputs
  const [showScheduleModal, setShowScheduleModal] = useState(false);
  const [titleInput, setTitleInput] = useState('');
  const [durationInput, setDurationInput] = useState('30');
  const [scheduleTimeInput, setScheduleTimeInput] = useState('');
  const [joinCodeInput, setJoinCodeInput] = useState('');

  // Refs for WebRTC, media cleanup & async session guards
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const screenVideoRef = useRef<HTMLVideoElement | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const boundLocalVideoTrackIdRef = useRef<string | null>(null);
  const peerConnectionsRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const remoteMediaStreamsRef = useRef<Map<string, MediaStream>>(new Map());
  const pendingIceRef = useRef<Map<string, RTCIceCandidateInit[]>>(new Map());
  const activeMeetingRef = useRef<MeetingRoom | null>(null);
  const roomJoinedRef = useRef<boolean>(false);
  const selfPeerIdRef = useRef<string | null>(null);
  const isAudioMutedRef = useRef<boolean>(true);
  const isVideoMutedRef = useRef<boolean>(true);
  const isScreenSharingRef = useRef<boolean>(false);
  const joinSessionIdRef = useRef<number>(0);
  const chatEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    activeMeetingRef.current = activeMeeting;
  }, [activeMeeting]);
  useEffect(() => {
    roomJoinedRef.current = roomJoined;
  }, [roomJoined]);
  useEffect(() => {
    selfPeerIdRef.current = selfPeerId;
  }, [selfPeerId]);
  useEffect(() => {
    isAudioMutedRef.current = isAudioMuted;
  }, [isAudioMuted]);
  useEffect(() => {
    isVideoMutedRef.current = isVideoMuted;
  }, [isVideoMuted]);
  useEffect(() => {
    isScreenSharingRef.current = isScreenSharing;
  }, [isScreenSharing]);

  const fetchMeetings = useCallback(
    async (silent = false): Promise<MeetingRoom[]> => {
      if (!silent) setLoadingRooms(true);
      try {
        const res = await apiFetch<{ ok: boolean; meetings: MeetingRoom[] }>('/api/meetings');
        if (Array.isArray(res.meetings)) {
          setMeetings(res.meetings);
          return res.meetings;
        }
        return [];
      } catch (err) {
        if (!silent) {
          onToast(err instanceof Error ? err.message : 'Unable to load meeting rooms', 'error');
        }
        return [];
      } finally {
        if (!silent) setLoadingRooms(false);
      }
    },
    [onToast]
  );

  useEffect(() => {
    void fetchMeetings(false);
    let pulseDebounce: number | null = null;
    const unsubPulse = subscribeRtdbMeetingsPulse(() => {
      if (pulseDebounce !== null) window.clearTimeout(pulseDebounce);
      pulseDebounce = window.setTimeout(() => {
        void fetchMeetings(true);
      }, 120);
    });
    return () => {
      unsubPulse();
      if (pulseDebounce !== null) window.clearTimeout(pulseDebounce);
    };
  }, [fetchMeetings]);

  const refreshVideoDevices = useCallback(async (): Promise<void> => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const cams = devices.filter((d) => d.kind === 'videoinput');
      setVideoDevices(cams);
    } catch {
      // Ignore device enumeration errors
    }
  }, []);

  const ensureLocalStream = useCallback((): MediaStream => {
    if (!localStreamRef.current) {
      localStreamRef.current = new MediaStream();
    }
    return localStreamRef.current;
  }, []);

  const pushMediaStateToServer = useCallback(
    (audioMuted: boolean, videoMuted: boolean, screenSharing: boolean): void => {
      if (!activeMeetingRef.current || !roomJoinedRef.current) return;
      sendWsMessage({
        type: 'meeting:media_state',
        roomId: activeMeetingRef.current.id,
        isAudioMuted: audioMuted,
        isVideoMuted: videoMuted,
        isScreenSharing: screenSharing,
      });
    },
    [sendWsMessage]
  );

  const syncTrackToAllPeers = useCallback(
    async (kind: 'audio' | 'video', newTrack: MediaStreamTrack | null): Promise<void> => {
      const stream = ensureLocalStream();
      for (const [remotePeerId, pc] of peerConnectionsRef.current.entries()) {
        try {
          const transceiver = pc
            .getTransceivers()
            .find((t) => t.receiver.track?.kind === kind || t.sender.track?.kind === kind);

          if (transceiver) {
            const wasSending =
              transceiver.currentDirection === 'sendrecv' ||
              transceiver.currentDirection === 'sendonly';
            await transceiver.sender.replaceTrack(newTrack);
            const desiredDir: RTCRtpTransceiverDirection = newTrack ? 'sendrecv' : 'recvonly';
            if (transceiver.direction !== desiredDir) {
              transceiver.direction = desiredDir;
            }
            // Renegotiate when upgrading from recvonly -> sendrecv so remote peers start receiving the new track
            if (newTrack && !wasSending && pc.signalingState === 'stable') {
              const offer = await pc.createOffer();
              await pc.setLocalDescription(offer);
              sendWsMessage({
                type: 'meeting:signal',
                targetPeerId: remotePeerId,
                signalType: 'offer',
                sdp: pc.localDescription,
              });
            }
          } else if (newTrack) {
            pc.addTrack(newTrack, stream);
            if (pc.signalingState === 'stable') {
              const offer = await pc.createOffer();
              await pc.setLocalDescription(offer);
              sendWsMessage({
                type: 'meeting:signal',
                targetPeerId: remotePeerId,
                signalType: 'offer',
                sdp: pc.localDescription,
              });
            }
          }
        } catch {
          // Non-fatal per-peer sync failure
        }
      }
    },
    [ensureLocalStream, sendWsMessage]
  );

  const acquireCameraTrack = useCallback(
    async (deviceId?: string, expectedSessionId?: number): Promise<MediaStreamTrack | null> => {
      const sessionId = expectedSessionId ?? joinSessionIdRef.current;
      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraError('Browser does not support camera capture (HTTPS required).');
        setIsVideoMuted(true);
        return null;
      }
      const attempts: MediaStreamConstraints[] = deviceId
        ? [
            {
              video: { deviceId: { exact: deviceId }, width: { ideal: 1280 }, height: { ideal: 720 } },
              audio: false,
            },
            { video: { deviceId: { ideal: deviceId } }, audio: false },
            { video: true, audio: false },
          ]
        : [
            { video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false },
            { video: true, audio: false },
          ];

      let lastErr: unknown = null;
      for (const constraints of attempts) {
        try {
          const tempStream = await navigator.mediaDevices.getUserMedia(constraints);
          // Guard against user leaving the room while permission prompt was open
          if (joinSessionIdRef.current !== sessionId || !activeMeetingRef.current) {
            tempStream.getTracks().forEach((t) => t.stop());
            return null;
          }

          const videoTrack = tempStream.getVideoTracks()[0];
          if (!videoTrack || videoTrack.readyState !== 'live') {
            tempStream.getTracks().forEach((t) => t.stop());
            continue;
          }

          const stream = ensureLocalStream();
          stream.getVideoTracks().forEach((old) => {
            old.onended = null;
            old.stop();
            stream.removeTrack(old);
          });
          videoTrack.enabled = true;
          stream.addTrack(videoTrack);

          const activeDeviceId = videoTrack.getSettings?.().deviceId;
          if (activeDeviceId) {
            setSelectedCameraId(activeDeviceId);
          }

          videoTrack.onended = () => {
            boundLocalVideoTrackIdRef.current = null;
            setIsVideoMuted(true);
            setLocalStreamTick((v) => v + 1);
            pushMediaStateToServer(isAudioMutedRef.current, true, isScreenSharingRef.current);
          };

          setCameraError(null);
          setIsVideoMuted(false);
          setLocalStreamTick((v) => v + 1);
          void refreshVideoDevices();

          if (!isScreenSharingRef.current) {
            await syncTrackToAllPeers('video', videoTrack);
          }
          return videoTrack;
        } catch (err) {
          lastErr = err;
          const name = err instanceof DOMException ? err.name : '';
          if (
            name === 'NotAllowedError' ||
            name === 'PermissionDeniedError' ||
            name === 'NotFoundError' ||
            name === 'DevicesNotFoundError'
          ) {
            break;
          }
        }
      }

      if (joinSessionIdRef.current === sessionId) {
        setCameraError(formatMediaError(lastErr, 'camera'));
        setIsVideoMuted(true);
      }
      return null;
    },
    [ensureLocalStream, pushMediaStateToServer, refreshVideoDevices, syncTrackToAllPeers]
  );

  const acquireAudioTrack = useCallback(
    async (expectedSessionId?: number): Promise<MediaStreamTrack | null> => {
      const sessionId = expectedSessionId ?? joinSessionIdRef.current;
      if (!navigator.mediaDevices?.getUserMedia) {
        setMicError('Browser does not support microphone capture.');
        setIsAudioMuted(true);
        return null;
      }
      const attempts: MediaStreamConstraints[] = [
        { audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false },
        { audio: true, video: false },
      ];

      let lastErr: unknown = null;
      for (const constraints of attempts) {
        try {
          const tempStream = await navigator.mediaDevices.getUserMedia(constraints);
          if (joinSessionIdRef.current !== sessionId || !activeMeetingRef.current) {
            tempStream.getTracks().forEach((t) => t.stop());
            return null;
          }

          const audioTrack = tempStream.getAudioTracks()[0];
          if (!audioTrack || audioTrack.readyState !== 'live') {
            tempStream.getTracks().forEach((t) => t.stop());
            continue;
          }

          const stream = ensureLocalStream();
          stream.getAudioTracks().forEach((old) => {
            old.onended = null;
            old.stop();
            stream.removeTrack(old);
          });
          audioTrack.enabled = true;
          stream.addTrack(audioTrack);

          audioTrack.onended = () => {
            setIsAudioMuted(true);
            pushMediaStateToServer(true, isVideoMutedRef.current, isScreenSharingRef.current);
          };

          setMicError(null);
          setIsAudioMuted(false);
          await syncTrackToAllPeers('audio', audioTrack);
          return audioTrack;
        } catch (err) {
          lastErr = err;
          const name = err instanceof DOMException ? err.name : '';
          if (
            name === 'NotAllowedError' ||
            name === 'PermissionDeniedError' ||
            name === 'NotFoundError' ||
            name === 'DevicesNotFoundError'
          ) {
            break;
          }
        }
      }

      if (joinSessionIdRef.current === sessionId) {
        setMicError(formatMediaError(lastErr, 'microphone'));
        setIsAudioMuted(true);
      }
      return null;
    },
    [ensureLocalStream, pushMediaStateToServer, syncTrackToAllPeers]
  );

  const closePeerConnection = useCallback((remotePeerId: string): void => {
    const pc = peerConnectionsRef.current.get(remotePeerId);
    if (pc) {
      pc.onicecandidate = null;
      pc.ontrack = null;
      pc.onconnectionstatechange = null;
      pc.close();
      peerConnectionsRef.current.delete(remotePeerId);
    }
    remoteMediaStreamsRef.current.delete(remotePeerId);
    pendingIceRef.current.delete(remotePeerId);
    setRemoteStreams((prev) => {
      if (!prev[remotePeerId]) return prev;
      const next = { ...prev };
      delete next[remotePeerId];
      return next;
    });
  }, []);

  const createPeerConnection = useCallback(
    (remotePeerId: string): RTCPeerConnection => {
      const existing = peerConnectionsRef.current.get(remotePeerId);
      if (existing) return existing;

      const pc = new RTCPeerConnection(RTC_CONFIG);
      peerConnectionsRef.current.set(remotePeerId, pc);

      // Attach current live local audio + video/screen tracks cleanly
      const localStream = localStreamRef.current;
      const audioTrack =
        localStream?.getAudioTracks().find((t) => t.readyState === 'live') || null;
      const activeVideoTrack =
        screenStreamRef.current?.getVideoTracks().find((t) => t.readyState === 'live') ||
        localStream?.getVideoTracks().find((t) => t.readyState === 'live') ||
        null;

      const outboundStream = localStream || new MediaStream();
      if (audioTrack) {
        pc.addTrack(audioTrack, outboundStream);
      } else {
        try {
          pc.addTransceiver('audio', { direction: 'recvonly' });
        } catch {
          // Ignore
        }
      }
      if (activeVideoTrack) {
        pc.addTrack(activeVideoTrack, screenStreamRef.current || outboundStream);
      } else {
        try {
          pc.addTransceiver('video', { direction: 'recvonly' });
        } catch {
          // Ignore
        }
      }

      pc.onicecandidate = (evt) => {
        if (evt.candidate) {
          sendWsMessage({
            type: 'meeting:signal',
            targetPeerId: remotePeerId,
            signalType: 'ice',
            candidate: evt.candidate.toJSON(),
          });
        }
      };

      pc.ontrack = (evt) => {
        let peerStream = remoteMediaStreamsRef.current.get(remotePeerId);
        if (!peerStream) {
          peerStream = new MediaStream();
          remoteMediaStreamsRef.current.set(remotePeerId, peerStream);
        }

        const incomingTracks = evt.streams[0]?.getTracks().length
          ? evt.streams[0].getTracks()
          : [evt.track];

        for (const track of incomingTracks) {
          const alreadyPresent = peerStream.getTracks().some((t) => t.id === track.id);
          if (!alreadyPresent) {
            // Remove ended tracks of the same kind before adding the live replacement
            peerStream.getTracks().forEach((existingTrack) => {
              if (existingTrack.kind === track.kind && existingTrack.readyState === 'ended') {
                peerStream?.removeTrack(existingTrack);
              }
            });
            peerStream.addTrack(track);
          }
        }

        // Create a fresh MediaStream wrapper reference so RemoteParticipantTile re-binds tracks
        const snapshot = new MediaStream(peerStream.getTracks());
        setRemoteStreams((prev) => ({
          ...prev,
          [remotePeerId]: snapshot,
        }));
      };

      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
          closePeerConnection(remotePeerId);
        }
      };

      return pc;
    },
    [closePeerConnection, sendWsMessage]
  );

  const initiateOfferToPeer = useCallback(
    async (remotePeerId: string): Promise<void> => {
      try {
        const pc = createPeerConnection(remotePeerId);
        if (pc.signalingState !== 'stable') return;
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        sendWsMessage({
          type: 'meeting:signal',
          targetPeerId: remotePeerId,
          signalType: 'offer',
          sdp: pc.localDescription,
        });
      } catch {
        // Non-fatal offer retry handled by peer
      }
    },
    [createPeerConnection, sendWsMessage]
  );

  const stopAllMediaAndPeers = useCallback((): void => {
    for (const remotePeerId of Array.from(peerConnectionsRef.current.keys())) {
      closePeerConnection(remotePeerId);
    }
    remoteMediaStreamsRef.current.clear();
    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((t) => {
        t.onended = null;
        t.stop();
      });
      localStreamRef.current = null;
    }
    if (screenStreamRef.current) {
      screenStreamRef.current.getTracks().forEach((t) => {
        t.onended = null;
        t.stop();
      });
      screenStreamRef.current = null;
    }
    boundLocalVideoTrackIdRef.current = null;
    if (localVideoRef.current) {
      localVideoRef.current.srcObject = null;
    }
    if (screenVideoRef.current) {
      screenVideoRef.current.srcObject = null;
    }
  }, [closePeerConnection]);

  const resetActiveRoomState = useCallback((): void => {
    joinSessionIdRef.current += 1;
    stopAllMediaAndPeers();
    setActiveMeeting(null);
    activeMeetingRef.current = null;
    setRoomJoined(false);
    roomJoinedRef.current = false;
    setSelfPeerId(null);
    selfPeerIdRef.current = null;
    setRemoteParticipants([]);
    setRemoteStreams({});
    setChatMessages([]);
    setIsAudioMuted(true);
    setIsVideoMuted(true);
    setIsScreenSharing(false);
    setCameraBusy(false);
    setMicBusy(false);
    setCameraError(null);
    setMicError(null);
  }, [stopAllMediaAndPeers]);

  // Cleanup everything on tab unmount
  useEffect(() => {
    return () => {
      joinSessionIdRef.current += 1;
      if (activeMeetingRef.current) {
        sendWsMessage({ type: 'meeting:leave' });
      }
      stopAllMediaAndPeers();
    };
  }, [sendWsMessage, stopAllMediaAndPeers]);

  // Reliably bind local webcam video track to <video> whenever the track ID changes or element mounts
  useEffect(() => {
    const el = localVideoRef.current;
    const stream = localStreamRef.current;
    if (!activeMeeting || !el) return;

    const liveVideoTrack =
      stream?.getVideoTracks().find((t) => t.readyState === 'live' && t.enabled) || null;

    if (liveVideoTrack && !isVideoMuted) {
      if (boundLocalVideoTrackIdRef.current !== liveVideoTrack.id || !el.srcObject) {
        el.srcObject = new MediaStream([liveVideoTrack]);
        boundLocalVideoTrackIdRef.current = liveVideoTrack.id;
      }
      void el.play().catch(() => undefined);
    } else {
      if (el.srcObject) {
        el.srcObject = null;
      }
      boundLocalVideoTrackIdRef.current = null;
    }
  }, [activeMeeting, isVideoMuted, isScreenSharing, localStreamTick]);

  // Bind screen share stream reliably
  useEffect(() => {
    const el = screenVideoRef.current;
    const stream = screenStreamRef.current;
    if (activeMeeting && isScreenSharing && el && stream) {
      const liveScreenTrack = stream.getVideoTracks().find((t) => t.readyState === 'live');
      if (liveScreenTrack) {
        el.srcObject = new MediaStream([liveScreenTrack]);
        void el.play().catch(() => undefined);
      }
    } else if (el && !isScreenSharing) {
      el.srcObject = null;
    }
  }, [activeMeeting, isScreenSharing, screenStreamTick]);

  // Auto-scroll meeting chat
  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [chatMessages.length]);

  // Subscribe to real-time server WebSocket meeting events
  useEffect(() => {
    return subscribeMeetingEvents((event, payload) => {
      if (event === 'meeting:rooms_updated') {
        const list = payload.meetings as MeetingRoom[] | undefined;
        if (Array.isArray(list)) {
          setMeetings(list);
          if (activeMeetingRef.current) {
            const refreshed = list.find((r) => r.id === activeMeetingRef.current?.id);
            if (refreshed) {
              setActiveMeeting(refreshed);
            }
          }
        }
        return;
      }

      if (event === 'meeting:joined') {
        const room = payload.room as MeetingRoom | undefined;
        const myPeerId = String(payload.selfPeerId || '');
        const allParticipants = (payload.participants as MeetingParticipant[] | undefined) || [];
        const history = (payload.messages as MeetingChatMessage[] | undefined) || [];
        if (room) {
          setActiveMeeting(room);
          activeMeetingRef.current = room;
        }
        if (myPeerId) {
          setSelfPeerId(myPeerId);
          selfPeerIdRef.current = myPeerId;
          setRoomJoined(true);
          roomJoinedRef.current = true;
        }
        const others = allParticipants.filter((p) => p.peerId !== myPeerId);
        setRemoteParticipants(others);
        setChatMessages(history);

        // Initiate WebRTC offers to existing peers where our peerId sorts first (prevents SDP glare)
        for (const peer of others) {
          if (myPeerId && myPeerId < peer.peerId) {
            void initiateOfferToPeer(peer.peerId);
          }
        }
        return;
      }

      if (event === 'meeting:participant_joined') {
        const roomId = String(payload.roomId || '');
        const participant = payload.participant as MeetingParticipant | undefined;
        if (!participant || activeMeetingRef.current?.id !== roomId) return;
        if (participant.peerId === selfPeerIdRef.current) return;

        setRemoteParticipants((prev) =>
          prev.some((p) => p.peerId === participant.peerId) ? prev : [...prev, participant]
        );
        onToast(`${participant.name} joined the meeting.`, 'info');

        if (selfPeerIdRef.current && selfPeerIdRef.current < participant.peerId) {
          void initiateOfferToPeer(participant.peerId);
        }
        return;
      }

      if (event === 'meeting:participant_left') {
        const roomId = String(payload.roomId || '');
        const peerId = String(payload.peerId || '');
        if (!peerId || activeMeetingRef.current?.id !== roomId) return;
        closePeerConnection(peerId);
        setRemoteParticipants((prev) => prev.filter((p) => p.peerId !== peerId));
        return;
      }

      if (event === 'meeting:participant_updated') {
        const roomId = String(payload.roomId || '');
        const updated = payload.participant as MeetingParticipant | undefined;
        if (!updated || activeMeetingRef.current?.id !== roomId) return;
        setRemoteParticipants((prev) =>
          prev.map((p) => (p.peerId === updated.peerId ? updated : p))
        );
        return;
      }

      if (event === 'meeting:signal') {
        const roomId = String(payload.roomId || '');
        const fromPeerId = String(payload.fromPeerId || '');
        const signalType = String(payload.signalType || '');
        if (!fromPeerId || activeMeetingRef.current?.id !== roomId) return;

        void (async () => {
          try {
            const pc = createPeerConnection(fromPeerId);
            if (signalType === 'offer' && payload.sdp) {
              const isPolite = Boolean(selfPeerIdRef.current && selfPeerIdRef.current > fromPeerId);
              if (pc.signalingState !== 'stable') {
                if (!isPolite) {
                  // Impolite peer ignores colliding offer while waiting for answer
                  return;
                }
                await pc.setLocalDescription({ type: 'rollback' }).catch(() => undefined);
              }
              await pc.setRemoteDescription(
                new RTCSessionDescription(payload.sdp as RTCSessionDescriptionInit)
              );
              const queued = pendingIceRef.current.get(fromPeerId) || [];
              pendingIceRef.current.delete(fromPeerId);
              for (const cand of queued) {
                await pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => undefined);
              }
              const answer = await pc.createAnswer();
              await pc.setLocalDescription(answer);
              sendWsMessage({
                type: 'meeting:signal',
                targetPeerId: fromPeerId,
                signalType: 'answer',
                sdp: pc.localDescription,
              });
            } else if (signalType === 'answer' && payload.sdp) {
              if (pc.signalingState === 'have-local-offer') {
                await pc.setRemoteDescription(
                  new RTCSessionDescription(payload.sdp as RTCSessionDescriptionInit)
                );
                const queued = pendingIceRef.current.get(fromPeerId) || [];
                pendingIceRef.current.delete(fromPeerId);
                for (const cand of queued) {
                  await pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => undefined);
                }
              }
            } else if (signalType === 'ice' && payload.candidate) {
              const cand = payload.candidate as RTCIceCandidateInit;
              if (pc.remoteDescription && pc.remoteDescription.type) {
                await pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => undefined);
              } else {
                const list = pendingIceRef.current.get(fromPeerId) || [];
                list.push(cand);
                pendingIceRef.current.set(fromPeerId, list);
              }
            }
          } catch {
            // Non-fatal signaling error
          }
        })();
        return;
      }

      if (event === 'meeting:chat_message') {
        const roomId = String(payload.roomId || '');
        const msg = payload.message as MeetingChatMessage | undefined;
        if (!msg || activeMeetingRef.current?.id !== roomId) return;
        setChatMessages((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]));
        return;
      }

      if (event === 'meeting:ended') {
        const roomId = String(payload.roomId || '');
        if (activeMeetingRef.current?.id === roomId) {
          resetActiveRoomState();
          onToast(`Meeting was ended by ${String(payload.endedBy || 'Host')}.`, 'info');
          void fetchMeetings(true);
        }
        return;
      }

      if (event === 'meeting:error') {
        const errMsg = String(payload.message || 'Meeting room error');
        onToast(errMsg, 'error');
        if (activeMeetingRef.current && !roomJoinedRef.current) {
          resetActiveRoomState();
          void fetchMeetings(true);
        }
      }
    });
  }, [
    subscribeMeetingEvents,
    initiateOfferToPeer,
    closePeerConnection,
    createPeerConnection,
    sendWsMessage,
    resetActiveRoomState,
    fetchMeetings,
    onToast,
  ]);

  // Re-join active meeting automatically whenever WebSocket reconnects
  useEffect(() => {
    if (!wsConnected) {
      if (roomJoinedRef.current) {
        setRoomJoined(false);
        roomJoinedRef.current = false;
      }
      return;
    }
    if (activeMeetingRef.current) {
      sendWsMessage({
        type: 'meeting:join',
        roomId: activeMeetingRef.current.id,
        displayName: currentUserName,
        isAudioMuted: isAudioMutedRef.current,
        isVideoMuted: isVideoMutedRef.current,
        isScreenSharing: isScreenSharingRef.current,
      });
    }
  }, [wsConnected, currentUserName, sendWsMessage]);

  const joinMeeting = async (meeting: MeetingRoom): Promise<void> => {
    const sessionId = joinSessionIdRef.current + 1;
    joinSessionIdRef.current = sessionId;

    stopAllMediaAndPeers();
    setCameraError(null);
    setMicError(null);
    setRoomJoined(false);
    roomJoinedRef.current = false;
    setSelfPeerId(null);
    selfPeerIdRef.current = null;
    setRemoteParticipants([]);
    setRemoteStreams({});
    setChatMessages([]);
    setIsAudioMuted(true);
    setIsVideoMuted(true);
    setIsScreenSharing(false);
    setActiveMeeting(meeting);
    activeMeetingRef.current = meeting;

    // Join the server room immediately (honest audio/video off until hardware tracks resolve)
    const sent = sendWsMessage({
      type: 'meeting:join',
      roomId: meeting.id,
      displayName: currentUserName,
      isAudioMuted: true,
      isVideoMuted: true,
      isScreenSharing: false,
    });

    if (!sent) {
      onToast('Connecting to live meeting server... please wait.', 'info');
    }

    // Acquire camera & microphone independently so one failing never blocks the other
    setCameraBusy(true);
    setMicBusy(true);
    const [videoTrack, audioTrack] = await Promise.all([
      acquireCameraTrack(selectedCameraId || undefined, sessionId),
      acquireAudioTrack(sessionId),
    ]);

    if (joinSessionIdRef.current !== sessionId || !activeMeetingRef.current) {
      return;
    }

    setCameraBusy(false);
    setMicBusy(false);

    const videoOff = !videoTrack;
    const audioOff = !audioTrack;

    // Push verified hardware state to the server so peers see accurate camera/mic indicators
    pushMediaStateToServer(audioOff, videoOff, false);

    if (videoOff && audioOff) {
      onToast('Joined room without camera/mic — allow browser permissions and click Retry.', 'info');
    } else if (videoOff) {
      onToast('Joined with mic only — camera permission blocked or unavailable.', 'info');
    }
  };

  const leaveMeeting = (): void => {
    if (activeMeetingRef.current) {
      sendWsMessage({ type: 'meeting:leave' });
    }
    resetActiveRoomState();
    onToast('Left meeting room.', 'info');
    void fetchMeetings(true);
  };

  const handleEndMeetingForAll = async (): Promise<void> => {
    const room = activeMeetingRef.current;
    if (!room) return;
    try {
      await apiFetch(`/api/meetings/${encodeURIComponent(room.id)}`, { method: 'DELETE' });
      resetActiveRoomState();
      setMeetings((prev) => prev.filter((m) => m.id !== room.id));
      onToast(`Ended meeting "${room.title}" for all participants.`, 'info');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to end meeting', 'error');
    }
  };

  const toggleAudio = async (): Promise<void> => {
    if (micBusy) return;
    const existingTrack = localStreamRef.current
      ?.getAudioTracks()
      .find((t) => t.readyState === 'live');

    if (isAudioMuted) {
      if (existingTrack) {
        existingTrack.enabled = true;
        setIsAudioMuted(false);
        setMicError(null);
        pushMediaStateToServer(false, isVideoMutedRef.current, isScreenSharingRef.current);
      } else {
        setMicBusy(true);
        const track = await acquireAudioTrack(joinSessionIdRef.current);
        setMicBusy(false);
        pushMediaStateToServer(!track, isVideoMutedRef.current, isScreenSharingRef.current);
        if (!track) {
          onToast('Unable to turn microphone on — check browser mic permission.', 'error');
        }
      }
    } else {
      if (existingTrack) {
        existingTrack.enabled = false;
      }
      setIsAudioMuted(true);
      pushMediaStateToServer(true, isVideoMutedRef.current, isScreenSharingRef.current);
    }
  };

  const toggleVideo = async (): Promise<void> => {
    if (cameraBusy) return;
    const existingTrack = localStreamRef.current
      ?.getVideoTracks()
      .find((t) => t.readyState === 'live');

    if (isVideoMuted || !existingTrack) {
      setCameraBusy(true);
      const track = await acquireCameraTrack(selectedCameraId || undefined, joinSessionIdRef.current);
      setCameraBusy(false);
      pushMediaStateToServer(isAudioMutedRef.current, !track, isScreenSharingRef.current);
      if (track) {
        onToast('Camera turned on.', 'success');
      } else {
        onToast('Could not turn camera on — check browser camera permission.', 'error');
      }
    } else {
      // Stop hardware camera track completely so webcam indicator LED turns off
      if (localStreamRef.current) {
        localStreamRef.current.getVideoTracks().forEach((t) => {
          t.onended = null;
          t.stop();
          localStreamRef.current?.removeTrack(t);
        });
      }
      boundLocalVideoTrackIdRef.current = null;
      setIsVideoMuted(true);
      setLocalStreamTick((v) => v + 1);
      if (!isScreenSharingRef.current) {
        await syncTrackToAllPeers('video', null);
      }
      pushMediaStateToServer(isAudioMutedRef.current, true, isScreenSharingRef.current);
    }
  };

  const handleSwitchCamera = async (deviceId: string): Promise<void> => {
    setSelectedCameraId(deviceId);
    if (!isVideoMuted) {
      setCameraBusy(true);
      await acquireCameraTrack(deviceId, joinSessionIdRef.current);
      setCameraBusy(false);
    }
  };

  const stopScreenShare = useCallback(async (): Promise<void> => {
    if (screenStreamRef.current) {
      screenStreamRef.current.getTracks().forEach((t) => {
        t.onended = null;
        t.stop();
      });
      screenStreamRef.current = null;
    }
    setIsScreenSharing(false);
    const camTrack =
      localStreamRef.current?.getVideoTracks().find((t) => t.readyState === 'live' && t.enabled) ||
      null;
    await syncTrackToAllPeers('video', camTrack);
    pushMediaStateToServer(isAudioMutedRef.current, isVideoMutedRef.current, false);
  }, [pushMediaStateToServer, syncTrackToAllPeers]);

  const toggleScreenShare = async (): Promise<void> => {
    if (isScreenSharing) {
      await stopScreenShare();
      onToast('Stopped screen sharing.', 'info');
      return;
    }

    if (!navigator.mediaDevices?.getDisplayMedia) {
      onToast('Screen sharing is not supported in this browser.', 'error');
      return;
    }

    const sessionId = joinSessionIdRef.current;
    try {
      const screenStream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: false,
      });
      if (joinSessionIdRef.current !== sessionId || !activeMeetingRef.current) {
        screenStream.getTracks().forEach((t) => t.stop());
        return;
      }
      const screenTrack = screenStream.getVideoTracks()[0];
      if (!screenTrack) {
        screenStream.getTracks().forEach((t) => t.stop());
        return;
      }
      screenStreamRef.current = screenStream;
      setIsScreenSharing(true);
      setScreenStreamTick((v) => v + 1);
      await syncTrackToAllPeers('video', screenTrack);
      pushMediaStateToServer(isAudioMutedRef.current, isVideoMutedRef.current, true);

      screenTrack.onended = () => {
        void stopScreenShare();
      };
      onToast('Screen sharing live.', 'success');
    } catch {
      onToast('Screen sharing cancelled or blocked by browser.', 'info');
    }
  };

  const handleSendChat = (e: React.FormEvent): void => {
    e.preventDefault();
    const text = chatInput.trim();
    if (!text || !activeMeeting || !roomJoined) return;
    const ok = sendWsMessage({
      type: 'meeting:chat',
      roomId: activeMeeting.id,
      text,
    });
    if (!ok) {
      onToast('Connection interrupted — reconnecting to meeting room...', 'error');
      return;
    }
    setChatInput('');
  };

  const handleStartInstantMeeting = async (): Promise<void> => {
    if (creatingRoom) return;
    setCreatingRoom(true);
    try {
      const res = await apiFetch<{ ok: boolean; meeting: MeetingRoom }>('/api/meetings', {
        method: 'POST',
        body: JSON.stringify({
          title: `${currentUserName}'s Team Room`,
          durationMinutes: 45,
          scheduledAt: Date.now(),
        }),
      });
      if (res.meeting) {
        setMeetings((prev) => [res.meeting, ...prev.filter((m) => m.id !== res.meeting.id)]);
        await joinMeeting(res.meeting);
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to start meeting', 'error');
    } finally {
      setCreatingRoom(false);
    }
  };

  const handleScheduleMeeting = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    const title = titleInput.trim();
    if (!title || creatingRoom) return;
    setCreatingRoom(true);
    try {
      const parsedTime = scheduleTimeInput
        ? new Date(scheduleTimeInput).getTime()
        : Date.now() + 5 * 60 * 1000;
      const scheduledAt = Number.isFinite(parsedTime) ? parsedTime : Date.now() + 5 * 60 * 1000;
      const res = await apiFetch<{ ok: boolean; meeting: MeetingRoom }>('/api/meetings', {
        method: 'POST',
        body: JSON.stringify({
          title,
          durationMinutes: Number(durationInput) || 30,
          scheduledAt,
        }),
      });
      if (res.meeting) {
        setMeetings((prev) => [res.meeting, ...prev.filter((m) => m.id !== res.meeting.id)]);
      }
      setTitleInput('');
      setScheduleTimeInput('');
      setShowScheduleModal(false);
      onToast(`Meeting "${title}" created & synced with team.`, 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to schedule meeting', 'error');
    } finally {
      setCreatingRoom(false);
    }
  };

  const handleDeleteRoom = async (room: MeetingRoom): Promise<void> => {
    try {
      await apiFetch(`/api/meetings/${encodeURIComponent(room.id)}`, { method: 'DELETE' });
      setMeetings((prev) => prev.filter((m) => m.id !== room.id));
      onToast(`Removed meeting "${room.title}".`, 'info');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to delete meeting', 'error');
    }
  };

  const handleJoinByCode = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    const code = joinCodeInput.trim().toUpperCase();
    if (!code) return;
    let found = meetings.find(
      (m) => m.code.toUpperCase() === code || m.id.toUpperCase() === code
    );
    if (!found) {
      const freshList = await fetchMeetings(true);
      found = freshList.find(
        (m) => m.code.toUpperCase() === code || m.id.toUpperCase() === code
      );
    }
    if (!found) {
      onToast(`No meeting found with code "${code}".`, 'error');
      return;
    }
    setJoinCodeInput('');
    await joinMeeting(found);
  };

  const handleCopyCode = async (code: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(code);
      onToast(`Copied room code ${code}. Share with team members to join.`, 'success');
    } catch {
      onToast(`Room code: ${code}`, 'info');
    }
  };

  const hasLiveLocalVideo = useMemo(() => {
    return (
      !isVideoMuted &&
      Boolean(localStreamRef.current?.getVideoTracks().some((t) => t.readyState === 'live' && t.enabled))
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isVideoMuted, localStreamTick]);

  const totalConnectedCount = roomJoined ? 1 + remoteParticipants.length : 0;

  // ---------------------------------------------------------------------------
  // ACTIVE MEETING ROOM VIEW
  // ---------------------------------------------------------------------------
  if (activeMeeting) {
    const canEndForAll = isAdmin || activeMeeting.hostUid === currentUserId;
    return (
      <div className="h-full flex flex-col bg-slate-950 rounded-2xl overflow-hidden relative text-white">
        {/* Top Meeting Bar */}
        <div className="px-4 sm:px-6 py-3 bg-slate-900/95 border-b border-slate-800 flex flex-wrap items-center justify-between gap-3 z-10">
          <div className="flex items-center gap-3 min-w-0">
            <span
              className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                roomJoined && wsConnected ? 'bg-emerald-500 animate-pulse' : 'bg-amber-500'
              }`}
            />
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-sm font-bold text-white truncate">{activeMeeting.title}</h2>
                <button
                  type="button"
                  onClick={() => void handleCopyCode(activeMeeting.code)}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[11px] font-mono text-sky-300 cursor-pointer"
                  title="Copy Room Code"
                >
                  <Copy className="w-3 h-3" />
                  {activeMeeting.code}
                </button>
              </div>
              <p className="text-[11px] text-slate-400 dark:text-slate-500 font-mono flex items-center gap-2 mt-0.5 flex-wrap">
                <span>Host: {activeMeeting.hostName}</span>
                <span>·</span>
                {roomJoined && wsConnected ? (
                  <>
                    <span className="text-emerald-400">
                      {totalConnectedCount}{' '}
                      {totalConnectedCount === 1 ? 'participant' : 'participants'} in room
                    </span>
                    <span>·</span>
                    <span className="inline-flex items-center gap-1 text-emerald-400">
                      <Wifi className="w-3 h-3" />
                      Live Connected
                    </span>
                  </>
                ) : (
                  <span className="inline-flex items-center gap-1.5 text-amber-400">
                    {wsConnected ? (
                      <>
                        <Loader2 className="w-3 h-3 animate-spin" />
                        Joining room on server...
                      </>
                    ) : (
                      <>
                        <WifiOff className="w-3 h-3" />
                        Reconnecting to server...
                      </>
                    )}
                  </span>
                )}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {videoDevices.length > 1 && (
              <select
                value={selectedCameraId}
                onChange={(e) => void handleSwitchCamera(e.target.value)}
                className="bg-slate-800 border border-slate-700 text-slate-200 text-xs rounded-xl px-2.5 py-1.5 max-w-[180px]"
                title="Select Camera"
              >
                {videoDevices.map((d, idx) => (
                  <option key={d.deviceId || idx} value={d.deviceId}>
                    {d.label || `Camera ${idx + 1}`}
                  </option>
                ))}
              </select>
            )}
            {canEndForAll && (
              <button
                type="button"
                onClick={() => void handleEndMeetingForAll()}
                className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-red-700 border border-slate-700 text-xs font-semibold text-slate-200 hover:text-white inline-flex items-center gap-1.5 cursor-pointer"
                title="End meeting for all participants"
              >
                <Power className="w-3.5 h-3.5" />
                End for All
              </button>
            )}
            <button
              type="button"
              onClick={leaveMeeting}
              className="btn-4d-danger inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-xl cursor-pointer"
            >
              <PhoneOff className="w-4 h-4" />
              Leave
            </button>
          </div>
        </div>

        {/* Hardware / Permission Diagnostic Banner */}
        {(cameraError || micError) && (
          <div className="px-4 sm:px-6 py-2.5 bg-amber-950/90 border-b border-amber-700/60 flex flex-wrap items-center justify-between gap-3 text-xs text-amber-100">
            <div className="flex items-start gap-2 min-w-0">
              <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <div className="space-y-0.5">
                {cameraError && <p>{cameraError}</p>}
                {micError && <p>{micError}</p>}
              </div>
            </div>
            <button
              type="button"
              disabled={cameraBusy || micBusy}
              onClick={async () => {
                setCameraBusy(true);
                setMicBusy(true);
                const [v, a] = await Promise.all([
                  acquireCameraTrack(selectedCameraId || undefined, joinSessionIdRef.current),
                  acquireAudioTrack(joinSessionIdRef.current),
                ]);
                setCameraBusy(false);
                setMicBusy(false);
                pushMediaStateToServer(!a, !v, isScreenSharingRef.current);
              }}
              className="px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs inline-flex items-center gap-1.5 cursor-pointer shrink-0 disabled:opacity-60"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${cameraBusy || micBusy ? 'animate-spin' : ''}`} />
              Retry Camera &amp; Mic
            </button>
          </div>
        )}

        {/* Main Video Grid + Real-Time Chat Sidebar */}
        <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 gap-4 p-4 min-h-0 overflow-y-auto">
          <div className="lg:col-span-9 flex flex-col gap-4 min-h-0">
            {isScreenSharing && (
              <div className="flex-1 min-h-[240px] bg-black rounded-2xl overflow-hidden relative border border-slate-800">
                <video
                  ref={screenVideoRef}
                  autoPlay
                  playsInline
                  muted
                  onLoadedMetadata={(e) => {
                    void e.currentTarget.play().catch(() => undefined);
                  }}
                  className="w-full h-full object-contain"
                />
                <span className="absolute bottom-3 left-3 bg-black/70 backdrop-blur-md px-3 py-1 rounded-lg text-xs font-medium text-emerald-400">
                  Your Shared Screen (Live to room)
                </span>
              </div>
            )}

            <div
              className={`grid gap-4 ${
                remoteParticipants.length === 0
                  ? 'grid-cols-1 md:grid-cols-2'
                  : remoteParticipants.length === 1
                  ? 'grid-cols-1 sm:grid-cols-2'
                  : 'grid-cols-1 sm:grid-cols-2 xl:grid-cols-3'
              } ${isScreenSharing ? 'h-48 shrink-0' : 'flex-1'}`}
            >
              {/* Local Real Camera Tile */}
              <div className="bg-slate-900 rounded-2xl overflow-hidden relative border border-slate-800 flex items-center justify-center min-h-[220px]">
                {/* Always keep <video> mounted without display:none so frames render immediately */}
                <video
                  ref={localVideoRef}
                  autoPlay
                  playsInline
                  muted
                  onLoadedMetadata={(e) => {
                    void e.currentTarget.play().catch(() => undefined);
                  }}
                  className={`w-full h-full object-cover -scale-x-100 transition-opacity duration-150 ${
                    hasLiveLocalVideo ? 'opacity-100' : 'opacity-0 pointer-events-none absolute inset-0'
                  }`}
                />
                {!hasLiveLocalVideo && (
                  <div className="flex flex-col items-center justify-center gap-2.5 p-4 text-center z-10">
                    <div className="w-16 h-16 rounded-full bg-slate-800 text-slate-200 font-bold text-lg flex items-center justify-center border border-slate-700">
                      {currentUserName.slice(0, 2).toUpperCase()}
                    </div>
                    <p className="text-xs font-semibold text-white">{currentUserName} (You)</p>
                    <button
                      type="button"
                      disabled={cameraBusy}
                      onClick={() => void toggleVideo()}
                      className="px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                    >
                      <Camera className="w-3.5 h-3.5" />
                      {cameraBusy ? 'Starting Camera...' : 'Turn Camera On'}
                    </button>
                  </div>
                )}
                <div className="absolute bottom-3 left-3 right-3 flex items-center justify-between gap-2 pointer-events-none z-10">
                  <span className="bg-black/65 backdrop-blur-md px-2.5 py-1 rounded-lg text-xs font-medium text-white truncate">
                    {currentUserName} (You)
                  </span>
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`px-2 py-1 rounded-lg text-[11px] font-medium backdrop-blur-md ${
                        hasLiveLocalVideo
                          ? 'bg-black/65 text-emerald-400'
                          : 'bg-slate-800/90 text-slate-300'
                      }`}
                    >
                      {hasLiveLocalVideo ? 'Cam On' : 'Cam Off'}
                    </span>
                    <span
                      className={`px-2 py-1 rounded-lg text-[11px] font-medium backdrop-blur-md ${
                        isAudioMuted ? 'bg-red-600/80 text-white' : 'bg-black/65 text-emerald-400'
                      }`}
                    >
                      {isAudioMuted ? 'Muted' : 'Mic On'}
                    </span>
                  </div>
                </div>
              </div>

              {/* Real Connected Remote Participants */}
              {remoteParticipants.map((peer) => (
                <RemoteParticipantTile
                  key={peer.peerId}
                  participant={peer}
                  stream={remoteStreams[peer.peerId]}
                />
              ))}

              {/* Honest Waiting Tile when alone in the room (ZERO fake participants) */}
              {remoteParticipants.length === 0 && !isScreenSharing && (
                <div className="bg-slate-900/60 rounded-2xl border border-dashed border-slate-700 p-6 flex flex-col items-center justify-center text-center gap-3 min-h-[220px]">
                  <div className="w-12 h-12 rounded-2xl bg-slate-800 border border-slate-700 flex items-center justify-center text-sky-400">
                    <Users className="w-6 h-6" />
                  </div>
                  <div className="space-y-1 max-w-xs">
                    <p className="text-sm font-semibold text-white">
                      {roomJoined ? 'Waiting for team members to join' : 'Connecting to meeting room...'}
                    </p>
                    <p className="text-xs text-slate-400 dark:text-slate-500 leading-relaxed">
                      {roomJoined ? (
                        <>
                          Only you are currently in this room. Any logged-in Admin or Employee can
                          open Team Meetings and join with code{' '}
                          <span className="font-mono text-sky-300 font-semibold">
                            {activeMeeting.code}
                          </span>
                          .
                        </>
                      ) : (
                        'Establishing live WebSocket session with the meeting server...'
                      )}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleCopyCode(activeMeeting.code)}
                    className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-semibold text-sky-300 inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    Copy Room Code ({activeMeeting.code})
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* Right Sidebar: Live Participants + Real-Time Room Chat */}
          <div className="lg:col-span-3 bg-slate-900/90 rounded-2xl border border-slate-800 flex flex-col overflow-hidden min-h-[260px]">
            <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between text-xs font-bold text-white">
              <span className="inline-flex items-center gap-2">
                <MessageSquare className="w-4 h-4 text-sky-400" />
                Live Room Chat
              </span>
              <span
                className={`text-[11px] font-mono ${
                  roomJoined ? 'text-emerald-400' : 'text-amber-400'
                }`}
              >
                {roomJoined ? `${totalConnectedCount} online` : 'connecting...'}
              </span>
            </div>

            <div className="flex-1 p-3 overflow-y-auto space-y-2.5">
              {chatMessages.length === 0 ? (
                <p className="text-xs text-slate-500 dark:text-slate-400 text-center py-6">
                  No messages yet. Messages sent here appear live for everyone in this room.
                </p>
              ) : (
                chatMessages.map((m) => {
                  const isMine = m.senderPeerId === selfPeerId;
                  return (
                    <div
                      key={m.id}
                      className={`p-2.5 rounded-xl text-xs space-y-1 ${
                        isMine
                          ? 'bg-sky-900/40 border border-sky-800/70'
                          : 'bg-slate-800/80 border border-slate-700/60'
                      }`}
                    >
                      <div className="flex items-center justify-between text-[11px] text-slate-400 dark:text-slate-500 gap-2">
                        <span className="font-semibold text-sky-300 truncate">
                          {isMine ? `${m.senderName} (You)` : m.senderName}
                        </span>
                        <span className="font-mono shrink-0">
                          {new Date(m.time).toLocaleTimeString([], {
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </span>
                      </div>
                      <p className="text-slate-200 leading-snug break-words">{m.text}</p>
                    </div>
                  );
                })
              )}
              <div ref={chatEndRef} />
            </div>

            <form onSubmit={handleSendChat} className="p-3 border-t border-slate-800 flex gap-2">
              <input
                type="text"
                value={chatInput}
                onChange={(e) => setChatInput(e.target.value)}
                disabled={!roomJoined}
                placeholder={roomJoined ? 'Send message to room...' : 'Connecting...'}
                className="flex-1 bg-slate-950 border border-slate-700 px-3 py-2 text-xs rounded-xl text-white placeholder-slate-500 focus:outline-none focus:border-sky-500 disabled:opacity-50"
              />
              <button
                type="submit"
                disabled={!roomJoined || !chatInput.trim()}
                className="btn-4d-primary p-2 rounded-xl text-white cursor-pointer disabled:opacity-40"
              >
                <Send className="w-3.5 h-3.5" />
              </button>
            </form>
          </div>
        </div>

        {/* Bottom Hardware Control Bar */}
        <div className="px-4 sm:px-6 py-3.5 bg-slate-900 border-t border-slate-800 flex flex-wrap items-center justify-center gap-3 z-10">
          <button
            type="button"
            disabled={micBusy}
            onClick={() => void toggleAudio()}
            className={`px-4 py-2.5 rounded-2xl text-xs font-semibold flex items-center gap-2 cursor-pointer disabled:opacity-60 ${
              isAudioMuted
                ? 'bg-red-600 hover:bg-red-500 text-white'
                : 'bg-slate-800 text-slate-100 hover:bg-slate-700'
            }`}
            title={isAudioMuted ? 'Turn Microphone On' : 'Mute Microphone'}
          >
            {isAudioMuted ? (
              <MicOff className="w-4 h-4" />
            ) : (
              <Mic className="w-4 h-4 text-emerald-400" />
            )}
            <span>{micBusy ? 'Mic...' : isAudioMuted ? 'Mic Off' : 'Mic On'}</span>
          </button>

          <button
            type="button"
            disabled={cameraBusy}
            onClick={() => void toggleVideo()}
            className={`px-4 py-2.5 rounded-2xl text-xs font-semibold flex items-center gap-2 cursor-pointer disabled:opacity-60 ${
              !hasLiveLocalVideo
                ? 'bg-red-600 hover:bg-red-500 text-white'
                : 'bg-slate-800 text-slate-100 hover:bg-slate-700'
            }`}
            title={hasLiveLocalVideo ? 'Turn Camera Off' : 'Turn Camera On'}
          >
            {hasLiveLocalVideo ? (
              <Video className="w-4 h-4 text-emerald-400" />
            ) : (
              <VideoOff className="w-4 h-4" />
            )}
            <span>{cameraBusy ? 'Camera...' : hasLiveLocalVideo ? 'Camera On' : 'Camera Off'}</span>
          </button>

          <button
            type="button"
            onClick={() => void toggleScreenShare()}
            className={`px-4 py-2.5 rounded-2xl text-xs font-semibold flex items-center gap-2 cursor-pointer ${
              isScreenSharing
                ? 'bg-emerald-600 hover:bg-emerald-500 text-white'
                : 'bg-slate-800 text-slate-100 hover:bg-slate-700'
            }`}
            title={isScreenSharing ? 'Stop Screen Share' : 'Share Screen'}
          >
            {isScreenSharing ? <Monitor className="w-4 h-4" /> : <MonitorOff className="w-4 h-4" />}
            <span>{isScreenSharing ? 'Stop Sharing' : 'Share Screen'}</span>
          </button>

          <button
            type="button"
            onClick={leaveMeeting}
            className="btn-4d-danger px-5 py-2.5 rounded-2xl text-xs font-semibold flex items-center gap-2 cursor-pointer"
          >
            <PhoneOff className="w-4 h-4" />
            <span>Leave Meeting</span>
          </button>
        </div>
      </div>
    );
  }

  // ---------------------------------------------------------------------------
  // MEETINGS LOBBY VIEW (100% SERVER-SYNCED REAL ROOMS)
  // ---------------------------------------------------------------------------
  return (
    <div className="space-y-6">
      {/* Header & Instant / Schedule Controls */}
      <div className="card-3d rounded-2xl p-6 flex flex-wrap items-center justify-between gap-4 bg-gradient-to-b from-white dark:from-[#162036] to-[#FAFBFD] dark:to-[#11192A]">
        <div>
          <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">Team Meetings &amp; Live Video Rooms</h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Real-time multi-user WebRTC video conferences, live screen sharing, and synced room chat
            for Admins &amp; Employees.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            disabled={loadingRooms}
            onClick={() => void fetchMeetings(false)}
            className="btn-4d-white inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-700 dark:text-slate-300 rounded-xl cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingRooms ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => setShowScheduleModal(true)}
            className="btn-4d-white inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-sky-700 dark:text-sky-300 rounded-xl cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            Schedule Room
          </button>
          <button
            type="button"
            disabled={creatingRoom}
            onClick={() => void handleStartInstantMeeting()}
            className="btn-4d-emerald inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-xl cursor-pointer disabled:opacity-60"
          >
            <Video className="w-4 h-4" />
            {creatingRoom ? 'Starting...' : 'Start Instant Meeting'}
          </button>
        </div>
      </div>

      {/* Quick Join by Room Code */}
      <form
        onSubmit={(e) => void handleJoinByCode(e)}
        className="card-3d rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3"
      >
        <div className="flex items-center gap-2.5 text-xs text-slate-600 dark:text-slate-400">
          <KeyRound className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0" />
          <span>Have a room code from a teammate? Enter it to join immediately:</span>
        </div>
        <div className="flex items-center gap-2">
          <input
            type="text"
            value={joinCodeInput}
            onChange={(e) => setJoinCodeInput(e.target.value)}
            placeholder="e.g., VC-4821"
            className="input-3d px-3 py-2 text-xs font-mono uppercase rounded-xl w-40"
          />
          <button
            type="submit"
            disabled={!joinCodeInput.trim()}
            className="btn-4d-primary px-4 py-2 text-xs font-semibold rounded-xl cursor-pointer disabled:opacity-40"
          >
            Join Room
          </button>
        </div>
      </form>

      {/* Real Server-Synced Rooms Grid */}
      {loadingRooms ? (
        <div className="card-3d rounded-2xl p-10 text-center text-xs text-slate-500 dark:text-slate-400">
          Loading live team meeting rooms...
        </div>
      ) : meetings.length === 0 ? (
        <div className="card-3d rounded-2xl p-10 text-center space-y-3">
          <div className="w-12 h-12 rounded-2xl bg-sky-50 dark:bg-sky-950/45 border border-sky-100 dark:border-sky-500/30 text-sky-600 dark:text-sky-400 flex items-center justify-center mx-auto">
            <Video className="w-6 h-6" />
          </div>
          <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">No active or scheduled meetings</h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
            Click &ldquo;Start Instant Meeting&rdquo; to launch a real live video room right now, or
            schedule a room for your team. Any logged-in teammate will see it appear here instantly.
          </p>
          <div className="pt-1 flex items-center justify-center gap-2.5">
            <button
              type="button"
              disabled={creatingRoom}
              onClick={() => void handleStartInstantMeeting()}
              className="btn-4d-emerald inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-xl cursor-pointer"
            >
              <Play className="w-3.5 h-3.5" />
              Start Instant Meeting
            </button>
            <button
              type="button"
              onClick={() => setShowScheduleModal(true)}
              className="btn-4d-white inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-slate-700 dark:text-slate-300 rounded-xl cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              Schedule Room
            </button>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          {meetings.map((m) => {
            const isLive = m.participantsCount > 0;
            const canDelete = isAdmin || m.hostUid === currentUserId;
            return (
              <div
                key={m.id}
                className="card-3d-lift rounded-2xl p-6 space-y-4 flex flex-col justify-between"
              >
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-2">
                      {isLive ? (
                        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-bold bg-emerald-50 dark:bg-emerald-950/45 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-500/35 rounded-lg">
                          <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                          LIVE · {m.participantsCount} in room
                        </span>
                      ) : (
                        <span className="px-2.5 py-1 text-[11px] font-semibold bg-slate-100 dark:bg-slate-800/80 text-slate-600 dark:text-slate-400 border border-slate-200 dark:border-slate-800 rounded-lg">
                          Scheduled · 0 in room
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => void handleCopyCode(m.code)}
                        className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-mono font-semibold bg-sky-50 dark:bg-sky-950/45 text-sky-700 dark:text-sky-300 border border-sky-100 dark:border-sky-500/30 rounded-lg cursor-pointer hover:bg-sky-100 dark:hover:bg-sky-900/55"
                        title="Copy Room Code"
                      >
                        <Copy className="w-3 h-3" />
                        {m.code}
                      </button>
                    </div>
                    <span className="text-xs font-mono text-slate-500 dark:text-slate-400 flex items-center gap-1">
                      <Clock className="w-3.5 h-3.5" />
                      {new Date(m.scheduledAt).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}{' '}
                      · {m.durationMinutes}m
                    </span>
                  </div>

                  <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">{m.title}</h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Host: <strong className="text-slate-700 dark:text-slate-300">{m.hostName}</strong>
                  </p>

                  {isLive && m.participants && m.participants.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5 pt-1">
                      {m.participants.map((p) => (
                        <span
                          key={p.peerId}
                          className="px-2 py-0.5 rounded-md bg-emerald-50 dark:bg-emerald-950/45 border border-emerald-200 dark:border-emerald-500/35 text-[11px] font-medium text-emerald-800 dark:text-emerald-200"
                        >
                          {p.name}
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                <div className="flex items-center justify-between pt-4 border-t border-[#E6EDF6] dark:border-slate-800/80 gap-2">
                  <div className="flex items-center gap-2">
                    <span className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
                      <Users className="w-4 h-4 text-sky-600 dark:text-sky-400" />
                      <span>
                        {isLive
                          ? `${m.participantsCount} active now`
                          : 'Waiting for first participant'}
                      </span>
                    </span>
                  </div>

                  <div className="flex items-center gap-2">
                    {canDelete && (
                      <button
                        type="button"
                        onClick={() => void handleDeleteRoom(m)}
                        className="btn-4d-icon p-2 text-slate-400 dark:text-slate-500 hover:text-red-600 dark:hover:text-rose-400 rounded-xl cursor-pointer"
                        title="Delete Meeting Room"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void joinMeeting(m)}
                      className={`${
                        isLive ? 'btn-4d-emerald' : 'btn-4d-primary'
                      } inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-xl cursor-pointer`}
                    >
                      <Play className="w-3.5 h-3.5" />
                      {isLive ? 'Join Live' : 'Start & Join'}
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Schedule Meeting Modal */}
      {showScheduleModal && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="w-full max-w-md modal-3d rounded-2xl p-6 space-y-4 animate-modal-pop">
            <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">Schedule Team Video Meeting</h3>
            <form onSubmit={(e) => void handleScheduleMeeting(e)} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Meeting Title
                </label>
                <input
                  type="text"
                  value={titleInput}
                  onChange={(e) => setTitleInput(e.target.value)}
                  placeholder="e.g., Daily Sales Standup"
                  required
                  autoFocus
                  className="input-3d w-full px-3 py-2 text-xs rounded-xl"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Scheduled Time (Optional)
                  </label>
                  <input
                    type="datetime-local"
                    value={scheduleTimeInput}
                    onChange={(e) => setScheduleTimeInput(e.target.value)}
                    className="input-3d w-full px-3 py-2 text-xs rounded-xl"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Duration
                  </label>
                  <select
                    value={durationInput}
                    onChange={(e) => setDurationInput(e.target.value)}
                    className="input-3d w-full px-3 py-2 text-xs rounded-xl"
                  >
                    <option value="15">15 minutes</option>
                    <option value="30">30 minutes</option>
                    <option value="45">45 minutes</option>
                    <option value="60">60 minutes</option>
                    <option value="90">90 minutes</option>
                  </select>
                </div>
              </div>
              <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-[#E6EDF6] dark:border-slate-800/80">
                <button
                  type="button"
                  onClick={() => setShowScheduleModal(false)}
                  className="btn-4d-white px-4 py-2 text-xs font-semibold text-slate-700 dark:text-slate-300 rounded-xl cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creatingRoom}
                  className="btn-4d-primary px-5 py-2 text-xs font-semibold rounded-xl cursor-pointer disabled:opacity-60"
                >
                  {creatingRoom ? 'Creating...' : 'Create Room'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
