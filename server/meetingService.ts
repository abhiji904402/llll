import crypto from 'crypto';
import type { WebSocket } from 'ws';
import type {
  MeetingChatMessage,
  MeetingParticipant,
  MeetingRoom,
  UserRole,
} from '../src/types.ts';

const DEFAULT_RTDB_URL =
  'https://perestier-default-rtdb.asia-southeast1.firebasedatabase.app';

interface ConnectedPeer {
  socket: WebSocket;
  participant: MeetingParticipant;
}

interface InternalMeetingRoom {
  id: string;
  code: string;
  title: string;
  scheduledAt: number;
  durationMinutes: number;
  hostName: string;
  hostUid: string;
  peers: Map<string, ConnectedPeer>;
  messages: MeetingChatMessage[];
  createdAt: number;
}

interface PersistedMeetingMeta {
  id: string;
  code: string;
  title: string;
  scheduledAt: number;
  durationMinutes: number;
  hostName: string;
  hostUid: string;
  createdAt: number;
}

const rooms = new Map<string, InternalMeetingRoom>();
const socketToRoom = new Map<WebSocket, { roomId: string; peerId: string }>();
let meetingsHydrated = false;
let hydratePromise: Promise<void> | null = null;
let meetingsUpdatedAt = 0;
let lastMeetingsPulseCheckAt = 0;

function getRtdbBaseUrl(): string {
  const raw =
    process.env.FIREBASE_DATABASE_URL ||
    process.env.RTDB_DATABASE_URL ||
    process.env.VITE_RTDB_DATABASE_URL ||
    DEFAULT_RTDB_URL;
  return raw.trim().replace(/^["']|["']$/g, '').replace(/\/$/, '');
}

async function persistMeetingsMeta(): Promise<void> {
  const baseUrl = getRtdbBaseUrl();
  if (!baseUrl) return;
  const now = Date.now();
  meetingsUpdatedAt = now;
  lastMeetingsPulseCheckAt = now;
  const payload: Record<string, PersistedMeetingMeta> = {};
  for (const room of rooms.values()) {
    payload[room.id] = {
      id: room.id,
      code: room.code,
      title: room.title,
      scheduledAt: room.scheduledAt,
      durationMinutes: room.durationMinutes,
      hostName: room.hostName,
      hostUid: room.hostUid,
      createdAt: room.createdAt,
    };
  }
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    await Promise.all([
      fetch(`${baseUrl}/voxcloud/meetings.json`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      }),
      fetch(`${baseUrl}/voxcloud/meetingsPulse.json`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ updatedAt: now }),
        signal: controller.signal,
      }),
    ]);
    clearTimeout(timer);
  } catch {
    // Best-effort persistence; in-memory server state remains authoritative
  }
}

export async function ensureMeetingsHydrated(forceCheck = false): Promise<void> {
  if (meetingsHydrated && !forceCheck) return;
  if (meetingsHydrated && forceCheck) {
    if (Date.now() - lastMeetingsPulseCheckAt < 400) return;
    lastMeetingsPulseCheckAt = Date.now();
    const baseUrl = getRtdbBaseUrl();
    if (!baseUrl) return;
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 2500);
      const pulseResp = await fetch(`${baseUrl}/voxcloud/meetingsPulse.json`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (!pulseResp.ok) return;
      const pulseVal = (await pulseResp.json()) as { updatedAt?: number } | number | null;
      const remoteTs =
        typeof pulseVal === 'number' ? pulseVal : Number(pulseVal?.updatedAt || 0);
      if (!remoteTs || remoteTs <= meetingsUpdatedAt) return;

      const c2 = new AbortController();
      const t2 = setTimeout(() => c2.abort(), 3000);
      const resp = await fetch(`${baseUrl}/voxcloud/meetings.json`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: c2.signal,
      });
      clearTimeout(t2);
      if (!resp.ok) return;
      const data = (await resp.json()) as Record<string, PersistedMeetingMeta> | null;
      const remoteIds = new Set<string>();
      if (data && typeof data === 'object') {
        for (const meta of Object.values(data)) {
          if (!meta?.id || !meta?.title) continue;
          remoteIds.add(meta.id);
          if (!rooms.has(meta.id)) {
            rooms.set(meta.id, {
              id: String(meta.id),
              code: String(meta.code || generateRoomCode()),
              title: String(meta.title).slice(0, 120),
              scheduledAt: Number(meta.scheduledAt || Date.now()),
              durationMinutes: Math.max(5, Math.min(240, Number(meta.durationMinutes || 30))),
              hostName: String(meta.hostName || 'Host').slice(0, 120),
              hostUid: String(meta.hostUid || ''),
              peers: new Map(),
              messages: [],
              createdAt: Number(meta.createdAt || Date.now()),
            });
          }
        }
      }
      // Remove rooms that were deleted remotely (unless local peers are actively inside)
      for (const [id, room] of Array.from(rooms.entries())) {
        if (!remoteIds.has(id) && room.peers.size === 0) {
          rooms.delete(id);
        }
      }
      meetingsUpdatedAt = remoteTs;
    } catch {
      // Non-fatal sync error
    }
    return;
  }

  if (hydratePromise) return hydratePromise;
  hydratePromise = (async () => {
    const baseUrl = getRtdbBaseUrl();
    if (!baseUrl) {
      meetingsHydrated = true;
      return;
    }
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3000);
      const [resp, pulseResp] = await Promise.all([
        fetch(`${baseUrl}/voxcloud/meetings.json`, {
          method: 'GET',
          headers: { Accept: 'application/json' },
          signal: controller.signal,
        }),
        fetch(`${baseUrl}/voxcloud/meetingsPulse.json`, {
          method: 'GET',
          headers: { Accept: 'application/json' },
          signal: controller.signal,
        }),
      ]);
      clearTimeout(timer);
      if (resp.ok) {
        const data = (await resp.json()) as Record<string, PersistedMeetingMeta> | null;
        if (data && typeof data === 'object') {
          for (const meta of Object.values(data)) {
            if (!meta?.id || !meta?.title || rooms.has(meta.id)) continue;
            rooms.set(meta.id, {
              id: String(meta.id),
              code: String(meta.code || generateRoomCode()),
              title: String(meta.title).slice(0, 120),
              scheduledAt: Number(meta.scheduledAt || Date.now()),
              durationMinutes: Math.max(5, Math.min(240, Number(meta.durationMinutes || 30))),
              hostName: String(meta.hostName || 'Host').slice(0, 120),
              hostUid: String(meta.hostUid || ''),
              peers: new Map(),
              messages: [],
              createdAt: Number(meta.createdAt || Date.now()),
            });
          }
        }
      }
      if (pulseResp.ok) {
        const pulseVal = (await pulseResp.json()) as { updatedAt?: number } | number | null;
        const remoteTs =
          typeof pulseVal === 'number' ? pulseVal : Number(pulseVal?.updatedAt || 0);
        if (remoteTs > meetingsUpdatedAt) meetingsUpdatedAt = remoteTs;
      }
      lastMeetingsPulseCheckAt = Date.now();
    } catch {
      // Non-fatal on boot
    } finally {
      meetingsHydrated = true;
    }
  })();
  return hydratePromise;
}

function generateRoomCode(): string {
  const existingCodes = new Set(Array.from(rooms.values()).map((r) => r.code.toUpperCase()));
  for (let i = 0; i < 20; i += 1) {
    const candidate = `VC-${crypto.randomInt(1000, 9999)}`;
    if (!existingCodes.has(candidate)) {
      return candidate;
    }
  }
  return `VC-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
}

function findRoomByIdOrCode(roomIdOrCode: string): InternalMeetingRoom | undefined {
  const clean = String(roomIdOrCode || '').trim();
  if (!clean) return undefined;
  const direct = rooms.get(clean);
  if (direct) return direct;
  const upper = clean.toUpperCase();
  for (const r of rooms.values()) {
    if (r.code.toUpperCase() === upper) {
      return r;
    }
  }
  return undefined;
}

function toPublicRoom(room: InternalMeetingRoom): MeetingRoom {
  const participants = Array.from(room.peers.values()).map((p) => ({ ...p.participant }));
  return {
    id: room.id,
    code: room.code,
    title: room.title,
    scheduledAt: room.scheduledAt,
    durationMinutes: room.durationMinutes,
    hostName: room.hostName,
    hostUid: room.hostUid,
    status: participants.length > 0 ? 'live' : 'scheduled',
    participantsCount: participants.length,
    participants,
  };
}

export async function listPublicMeetings(): Promise<MeetingRoom[]> {
  await ensureMeetingsHydrated(true);
  return Array.from(rooms.values())
    .sort((a, b) => {
      const aLive = a.peers.size > 0 ? 1 : 0;
      const bLive = b.peers.size > 0 ? 1 : 0;
      if (aLive !== bLive) return bLive - aLive;
      return b.createdAt - a.createdAt;
    })
    .map(toPublicRoom);
}

export async function createMeetingRoom(params: {
  title: string;
  durationMinutes?: number;
  scheduledAt?: number;
  hostUid: string;
  hostName: string;
}): Promise<MeetingRoom> {
  await ensureMeetingsHydrated();
  const cleanTitle = String(params.title || '').trim().slice(0, 120);
  if (!cleanTitle) {
    throw new Error('Meeting title is required.');
  }
  const id = `meet_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const now = Date.now();
  const room: InternalMeetingRoom = {
    id,
    code: generateRoomCode(),
    title: cleanTitle,
    scheduledAt: Number(params.scheduledAt || now),
    durationMinutes: Math.max(5, Math.min(240, Number(params.durationMinutes || 30))),
    hostName: String(params.hostName || 'Host').trim().slice(0, 120) || 'Host',
    hostUid: params.hostUid,
    peers: new Map(),
    messages: [],
    createdAt: now,
  };
  rooms.set(id, room);
  void persistMeetingsMeta();
  return toPublicRoom(room);
}

export async function deleteMeetingRoom(params: {
  roomId: string;
  actorUid: string;
  isAdmin: boolean;
}): Promise<{ affectedSockets: WebSocket[] }> {
  await ensureMeetingsHydrated();
  const room = rooms.get(params.roomId);
  if (!room) {
    throw new Error('Meeting room not found.');
  }
  if (!params.isAdmin && room.hostUid !== params.actorUid) {
    throw new Error('Only the meeting host or an Admin can delete this meeting.');
  }
  const affectedSockets: WebSocket[] = [];
  for (const peer of room.peers.values()) {
    affectedSockets.push(peer.socket);
    socketToRoom.delete(peer.socket);
  }
  rooms.delete(params.roomId);
  void persistMeetingsMeta();
  return { affectedSockets };
}

export function leaveMeetingRoom(socket: WebSocket): {
  roomId: string;
  peerId: string;
  remainingSockets: WebSocket[];
} | null {
  const membership = socketToRoom.get(socket);
  if (!membership) return null;
  socketToRoom.delete(socket);
  const room = rooms.get(membership.roomId);
  if (!room) return null;
  room.peers.delete(membership.peerId);
  const remainingSockets = Array.from(room.peers.values()).map((p) => p.socket);
  return {
    roomId: room.id,
    peerId: membership.peerId,
    remainingSockets,
  };
}

export async function joinMeetingRoom(params: {
  roomId: string;
  socket: WebSocket;
  peerId: string;
  uid: string;
  name: string;
  role?: UserRole;
  isAudioMuted: boolean;
  isVideoMuted: boolean;
  isScreenSharing: boolean;
}): Promise<{
  alreadyJoined: boolean;
  previousLeave: { roomId: string; peerId: string; remainingSockets: WebSocket[] } | null;
  room: MeetingRoom;
  participant: MeetingParticipant;
  otherSockets: WebSocket[];
  messages: MeetingChatMessage[];
}> {
  await ensureMeetingsHydrated();
  const room = findRoomByIdOrCode(params.roomId);
  if (!room) {
    throw new Error('Meeting room does not exist or has ended.');
  }

  // Idempotent guard: if this exact socket is already in this exact room, keep its peerId
  // and simply refresh its media flags instead of tearing down active WebRTC peer connections.
  const existingMembership = socketToRoom.get(params.socket);
  if (existingMembership && existingMembership.roomId === room.id) {
    const existingEntry = room.peers.get(existingMembership.peerId);
    if (existingEntry) {
      existingEntry.participant.isAudioMuted = Boolean(params.isAudioMuted);
      existingEntry.participant.isVideoMuted = Boolean(params.isVideoMuted);
      existingEntry.participant.isScreenSharing = Boolean(params.isScreenSharing);
      const otherSockets: WebSocket[] = [];
      for (const [pid, peer] of room.peers.entries()) {
        if (pid !== existingMembership.peerId) {
          otherSockets.push(peer.socket);
        }
      }
      return {
        alreadyJoined: true,
        previousLeave: null,
        room: toPublicRoom(room),
        participant: { ...existingEntry.participant },
        otherSockets,
        messages: [...room.messages],
      };
    }
  }

  const previousLeave = leaveMeetingRoom(params.socket);

  const participant: MeetingParticipant = {
    peerId: params.peerId,
    uid: params.uid,
    name: String(params.name || 'Team Member').trim().slice(0, 120) || 'Team Member',
    role: params.role,
    isAudioMuted: Boolean(params.isAudioMuted),
    isVideoMuted: Boolean(params.isVideoMuted),
    isScreenSharing: Boolean(params.isScreenSharing),
    joinedAt: Date.now(),
  };

  const otherSockets = Array.from(room.peers.values()).map((p) => p.socket);
  room.peers.set(params.peerId, { socket: params.socket, participant });
  socketToRoom.set(params.socket, { roomId: room.id, peerId: params.peerId });

  return {
    alreadyJoined: false,
    previousLeave,
    room: toPublicRoom(room),
    participant,
    otherSockets,
    messages: [...room.messages],
  };
}

export function updateParticipantMedia(params: {
  socket: WebSocket;
  isAudioMuted?: boolean;
  isVideoMuted?: boolean;
  isScreenSharing?: boolean;
}): {
  roomId: string;
  participant: MeetingParticipant;
  otherSockets: WebSocket[];
} | null {
  const membership = socketToRoom.get(params.socket);
  if (!membership) return null;
  const room = rooms.get(membership.roomId);
  if (!room) return null;
  const entry = room.peers.get(membership.peerId);
  if (!entry) return null;

  if (typeof params.isAudioMuted === 'boolean') {
    entry.participant.isAudioMuted = params.isAudioMuted;
  }
  if (typeof params.isVideoMuted === 'boolean') {
    entry.participant.isVideoMuted = params.isVideoMuted;
  }
  if (typeof params.isScreenSharing === 'boolean') {
    entry.participant.isScreenSharing = params.isScreenSharing;
  }

  const otherSockets: WebSocket[] = [];
  for (const [pid, peer] of room.peers.entries()) {
    if (pid !== membership.peerId) {
      otherSockets.push(peer.socket);
    }
  }

  return {
    roomId: room.id,
    participant: { ...entry.participant },
    otherSockets,
  };
}

export function resolveMeetingSignalTarget(params: {
  senderSocket: WebSocket;
  targetPeerId: string;
}): { roomId: string; fromPeerId: string; targetSocket: WebSocket } | null {
  const membership = socketToRoom.get(params.senderSocket);
  if (!membership) return null;
  const room = rooms.get(membership.roomId);
  if (!room) return null;
  const target = room.peers.get(params.targetPeerId);
  if (!target) return null;
  return {
    roomId: room.id,
    fromPeerId: membership.peerId,
    targetSocket: target.socket,
  };
}

export function addMeetingChatMessage(params: {
  socket: WebSocket;
  text: string;
}): {
  roomId: string;
  message: MeetingChatMessage;
  allSockets: WebSocket[];
} | null {
  const membership = socketToRoom.get(params.socket);
  if (!membership) return null;
  const room = rooms.get(membership.roomId);
  if (!room) return null;
  const sender = room.peers.get(membership.peerId);
  if (!sender) return null;

  const cleanText = String(params.text || '').trim().slice(0, 1000);
  if (!cleanText) return null;

  const message: MeetingChatMessage = {
    id: `mchat_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
    senderPeerId: membership.peerId,
    senderUid: sender.participant.uid,
    senderName: sender.participant.name,
    text: cleanText,
    time: Date.now(),
  };

  room.messages.push(message);
  if (room.messages.length > 200) {
    room.messages.shift();
  }

  return {
    roomId: room.id,
    message,
    allSockets: Array.from(room.peers.values()).map((p) => p.socket),
  };
}
