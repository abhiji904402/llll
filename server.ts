import 'dotenv/config';
import crypto from 'crypto';
import http from 'http';
import path from 'path';
import express, { type Request, type Response } from 'express';
import { WebSocketServer, WebSocket } from 'ws';
import { requireFirebaseAuth, verifyWorkspaceAuthToken } from './server/authVerify.ts';
import {
  canUserAccessConversation,
  canUserAccessPhone,
  checkAuthRateLimit,
  clearTombstonesInWorkspace,
  createEmployee,
  deleteConversationInWorkspace,
  deleteEmployee,
  ensureEmployeesHydrated,
  ensureWorkspaceHydrated,
  findEmployeeByPhone,
  findLastOutboundMessageForPhone,
  findMessageByWaMessageId,
  getAssignedAgentForPhone,
  getFilteredWorkspaceForUser,
  getWorkspacePulseTimestamp,
  listEmployees,
  listWorkspaceTemplates,
  logActivity,
  loginEmployeeWithPassword,
  markConversationReadInWorkspace,
  markPhoneGreeted,
  mergeAdminWorkspaceSnapshot,
  recordCallLogInWorkspace,
  recordInboundWebhookMessageInWorkspace,
  recordOutboundMessageInWorkspace,
  registerAdminProfile,
  saveFlowInWorkspace,
  setupEmployeePassword,
  shouldSendGreetingToPhone,
  toggleResolveConversationInWorkspace,
  transferConversationInWorkspace,
  updateCallLogInWorkspace,
  updateContactInWorkspace,
  updateEmployee,
  updateMessageStatusInWorkspace,
  updateMessageTemplateTextInWorkspace,
  deleteContactInWorkspace,
} from './server/employeeService.ts';
import {
  addWhatsAppAccount,
  createWabaTemplate,
  deleteWabaTemplate,
  deleteWhatsAppAccount,
  downloadWhatsAppMedia,
  enableWhatsAppCallingSettings,
  ensureLiveMetaMetadata,
  fetchWabaTemplates,
  findWhatsAppAccountByPhoneNumberId,
  getActiveIvrFlow,
  getActivePhoneNumberId,
  getActiveWhatsAppAccountId,
  getMetaConfig,
  getPublicMetaStatus,
  getRevealableAccountCredentials,
  getRevealableMetaCredentials,
  getWhatsAppBusinessProfile,
  getWhatsAppCallingSettings,
  hasAnyConfiguredWhatsAppAccount,
  inferMediaFilename,
  isLiveMetaConfigured,
  isValidWebhookVerifyToken,
  isValidWhatsAppMediaId,
  isWithinBusinessHours,
  listWhatsAppAccounts,
  normalizeTemplateStatus,
  renderWabaTemplateFromPayload,
  sendWhatsAppCallSignal,
  sendWhatsAppGraphMessage,
  type MetaTemplateComponentInput,
  setActiveIvrFlow,
  switchActiveWhatsAppAccount,
  testMetaConnection,
  testWhatsAppAccountConnection,
  updateMetaConfig,
  updateWhatsAppAccount,
  updateWhatsAppBusinessProfile,
  uploadWhatsAppMedia,
  verifyMetaSignature,
} from './server/metaService.ts';
import {
  evaluateKeywordAndAiBot,
  testKeywordRule,
} from './server/geminiService.ts';
import {
  loadActiveFlowFromRtdb,
  mirrorMetaConfigToRtdb,
  pushCallSignalToRtdb,
  pushWebhookEventToRtdb,
  saveActiveFlowToRtdb,
} from './server/rtdbBridge.ts';
import {
  addMeetingChatMessage,
  createMeetingRoom,
  deleteMeetingRoom,
  joinMeetingRoom,
  leaveMeetingRoom,
  listPublicMeetings,
  resolveMeetingSignalTarget,
  updateParticipantMedia,
} from './server/meetingService.ts';
import {
  ensureWebhookHubHydrated,
  listConnectedApps,
  addConnectedApp,
  updateConnectedApp,
  deleteConnectedApp,
  listWebhookDispatchLogs,
  listWebhookLiveEvents,
  findConnectedAppBySecret,
  findConnectedAppByKey,
  recordWebhookLiveEvent,
  updateWebhookLiveEventStatus,
  dispatchWebhookToConnectedApps,
  testConnectedAppWebhook,
} from './server/webhookHubService.ts';
import type { IvrFlow, Message, UserRole, WhatsAppAccountSummary } from './src/types.ts';

interface RawBodyRequest extends Request {
  rawBody?: Buffer;
}

interface AuthenticatedSocket extends WebSocket {
  uid?: string;
  email?: string;
  name?: string;
  role?: UserRole;
  isAdmin?: boolean;
  isAlive?: boolean;
}

function resolveListenPort(): number {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--port' && args[i + 1]) {
      const parsed = Number(args[i + 1]);
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    } else if (args[i].startsWith('--port=')) {
      const parsed = Number(args[i].slice('--port='.length));
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
  }
  if (process.env.NODE_ENV !== 'production') {
    return 3000;
  }
  return Number(process.env.PORT || 3000);
}

const app = express();
app.set('trust proxy', 1);
const PORT = resolveListenPort();
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

process.on('unhandledRejection', (reason) => {
  console.error('Unhandled Promise Rejection in VoxCloud server:', reason);
});

process.on('uncaughtException', (err) => {
  console.error('Uncaught Exception in VoxCloud server:', err);
});

const recentWebhookEvents: Array<{ event: string; payload: unknown; ts: number }> = [];
const webhookDiagnostics: Array<{
  id: string;
  method: string;
  statusCode: number;
  field: string;
  phoneNumberId?: string;
  signatureStatus: 'VALID' | 'INVALID' | 'NOT_CONFIGURED' | 'VERIFY' | 'SENT' | 'SKIP' | 'ERROR' | 'FILTERED';
  summary: string;
  timestamp: number;
}> = [];

function recordWebhookDiagnostic(entry: {
  method: string;
  statusCode: number;
  field: string;
  phoneNumberId?: string;
  signatureStatus: 'VALID' | 'INVALID' | 'NOT_CONFIGURED' | 'VERIFY' | 'SENT' | 'SKIP' | 'ERROR' | 'FILTERED';
  summary: string;
}): void {
  webhookDiagnostics.unshift({
    id: `wh_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
    ...entry,
    timestamp: Date.now(),
  });
  if (webhookDiagnostics.length > 25) {
    webhookDiagnostics.pop();
  }
}

const activeCallAgentMap = new Map<string, string>();

function broadcastToAgents(
  event: string,
  payload: unknown,
  options?: { targetAgentUid?: string | null; adminOnly?: boolean; notifyAllRefresh?: boolean }
): void {
  const packet = JSON.stringify({ event, payload, ts: Date.now() });
  recentWebhookEvents.push({ event, payload, ts: Date.now() });
  if (recentWebhookEvents.length > 50) {
    recentWebhookEvents.shift();
  }

  const targetUid = options?.targetAgentUid || null;
  const adminOnly = Boolean(options?.adminOnly);
  const notifyAllRefresh = Boolean(options?.notifyAllRefresh);

  wss.clients.forEach((client) => {
    const sock = client as AuthenticatedSocket;
    if (sock.readyState !== WebSocket.OPEN || !sock.uid) return;
    if (sock.isAdmin) {
      sock.send(packet);
      return;
    }
    if (adminOnly) return;
    if (
      notifyAllRefresh ||
      event === 'workspace:refresh' ||
      event === 'webhook:message' ||
      event === 'webhook:bot_reply' ||
      event === 'webhook:status' ||
      event === 'webhook:call_permission'
    ) {
      sock.send(packet);
      return;
    }
    if (!targetUid || sock.uid === targetUid) {
      sock.send(packet);
    }
  });

  if (payload && typeof payload === 'object' && event.startsWith('webhook:')) {
    if (
      event === 'webhook:call_offer' ||
      event === 'webhook:call_answer' ||
      event === 'webhook:call_terminate' ||
      event === 'webhook:call_status'
    ) {
      void pushCallSignalToRtdb(
        event,
        payload as Record<string, unknown>,
        notifyAllRefresh ? null : targetUid
      );
    } else {
      void pushWebhookEventToRtdb(event, payload as Record<string, unknown>);
    }
  }
}

function sendWsPacket(sock: WebSocket, event: string, payload: unknown): void {
  if (sock.readyState !== WebSocket.OPEN) return;
  try {
    sock.send(JSON.stringify({ event, payload, ts: Date.now() }));
  } catch {
    // Ignore write failures on closing sockets
  }
}

async function broadcastMeetingsRoomsUpdate(): Promise<void> {
  try {
    const meetings = await listPublicMeetings();
    broadcastToAgents('meeting:rooms_updated', { meetings }, { notifyAllRefresh: true });
  } catch {
    // Non-fatal
  }
}

async function handleMeetingSocketLeave(socket: AuthenticatedSocket): Promise<void> {
  const left = leaveMeetingRoom(socket);
  if (!left) return;
  for (const peerSock of left.remainingSockets) {
    sendWsPacket(peerSock, 'meeting:participant_left', {
      roomId: left.roomId,
      peerId: left.peerId,
    });
  }
  await broadcastMeetingsRoomsUpdate();
}

async function handleSocketMessage(socket: AuthenticatedSocket, raw: WebSocket.RawData): Promise<void> {
  let msg: Record<string, unknown>;
  try {
    msg = JSON.parse(raw.toString()) as Record<string, unknown>;
  } catch {
    return;
  }

  const type = typeof msg.type === 'string' ? msg.type : '';
  if (!type) return;

  if (type === 'ping') {
    sendWsPacket(socket, 'pong', { ts: Date.now() });
    return;
  }

  if (type === 'meeting:join') {
    const roomId = typeof msg.roomId === 'string' ? msg.roomId.trim() : '';
    if (!roomId || !socket.uid) {
      sendWsPacket(socket, 'meeting:error', { message: 'Invalid meeting room ID.' });
      return;
    }
    const peerId = `peer_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const displayName =
      (typeof msg.displayName === 'string' && msg.displayName.trim()) ||
      socket.name ||
      socket.email ||
      'Team Member';
    try {
      const joined = await joinMeetingRoom({
        roomId,
        socket,
        peerId,
        uid: socket.uid,
        name: displayName,
        role: socket.role,
        isAudioMuted: Boolean(msg.isAudioMuted),
        isVideoMuted: Boolean(msg.isVideoMuted),
        isScreenSharing: Boolean(msg.isScreenSharing),
      });

      if (joined.previousLeave) {
        for (const peerSock of joined.previousLeave.remainingSockets) {
          sendWsPacket(peerSock, 'meeting:participant_left', {
            roomId: joined.previousLeave.roomId,
            peerId: joined.previousLeave.peerId,
          });
        }
      }

      sendWsPacket(socket, 'meeting:joined', {
        room: joined.room,
        selfPeerId: joined.participant.peerId,
        participants: joined.room.participants || [],
        messages: joined.messages,
      });

      if (joined.alreadyJoined) {
        for (const peerSock of joined.otherSockets) {
          sendWsPacket(peerSock, 'meeting:participant_updated', {
            roomId: joined.room.id,
            participant: joined.participant,
          });
        }
      } else {
        for (const peerSock of joined.otherSockets) {
          sendWsPacket(peerSock, 'meeting:participant_joined', {
            roomId: joined.room.id,
            participant: joined.participant,
          });
        }
      }

      await broadcastMeetingsRoomsUpdate();
    } catch (err) {
      sendWsPacket(socket, 'meeting:error', {
        message: err instanceof Error ? err.message : 'Unable to join meeting room.',
      });
    }
    return;
  }

  if (type === 'meeting:leave') {
    await handleMeetingSocketLeave(socket);
    return;
  }

  if (type === 'meeting:media_state') {
    const updated = updateParticipantMedia({
      socket,
      ...(typeof msg.isAudioMuted === 'boolean' ? { isAudioMuted: msg.isAudioMuted } : {}),
      ...(typeof msg.isVideoMuted === 'boolean' ? { isVideoMuted: msg.isVideoMuted } : {}),
      ...(typeof msg.isScreenSharing === 'boolean' ? { isScreenSharing: msg.isScreenSharing } : {}),
    });
    if (!updated) return;
    for (const peerSock of updated.otherSockets) {
      sendWsPacket(peerSock, 'meeting:participant_updated', {
        roomId: updated.roomId,
        participant: updated.participant,
      });
    }
    return;
  }

  if (type === 'meeting:signal') {
    const targetPeerId = typeof msg.targetPeerId === 'string' ? msg.targetPeerId.trim() : '';
    const signalType = typeof msg.signalType === 'string' ? msg.signalType : '';
    if (!targetPeerId || (signalType !== 'offer' && signalType !== 'answer' && signalType !== 'ice')) {
      return;
    }
    const route = resolveMeetingSignalTarget({
      senderSocket: socket,
      targetPeerId,
    });
    if (!route) return;
    sendWsPacket(route.targetSocket, 'meeting:signal', {
      roomId: route.roomId,
      fromPeerId: route.fromPeerId,
      signalType,
      ...(msg.sdp ? { sdp: msg.sdp } : {}),
      ...(msg.candidate ? { candidate: msg.candidate } : {}),
    });
    return;
  }

  if (type === 'meeting:chat') {
    const text = typeof msg.text === 'string' ? msg.text : '';
    const chatResult = addMeetingChatMessage({ socket, text });
    if (!chatResult) return;
    for (const peerSock of chatResult.allSockets) {
      sendWsPacket(peerSock, 'meeting:chat_message', {
        roomId: chatResult.roomId,
        message: chatResult.message,
      });
    }
  }
}

wss.on('connection', async (socket: AuthenticatedSocket, req) => {
  // Buffer any messages sent before async auth verification finishes so early meeting:join calls are never dropped
  const earlyQueue: WebSocket.RawData[] = [];
  let authenticated = false;
  let closedEarly = false;

  socket.on('message', (raw) => {
    if (!authenticated) {
      if (earlyQueue.length < 25) earlyQueue.push(raw);
      return;
    }
    void handleSocketMessage(socket, raw);
  });

  socket.on('close', () => {
    closedEarly = true;
    void handleMeetingSocketLeave(socket);
  });

  try {
    const reqUrl = new URL(req.url || '/ws', `http://${req.headers.host || 'localhost'}`);
    const token = reqUrl.searchParams.get('token') || '';
    const authType = reqUrl.searchParams.get('authType') === 'employee' ? 'employee' : undefined;
    if (!token) {
      socket.close(4001, 'Missing auth token');
      return;
    }
    const verified = await verifyWorkspaceAuthToken(token, authType);
    if (closedEarly || socket.readyState !== WebSocket.OPEN) {
      return;
    }
    socket.uid = verified.uid;
    socket.email = verified.email;
    socket.name = verified.name || verified.email;
    socket.role = verified.role;
    socket.isAdmin = verified.isAdmin;
    socket.isAlive = true;
    authenticated = true;

    sendWsPacket(socket, 'ws:ready', {
      uid: verified.uid,
      isAdmin: verified.isAdmin,
      connectedAt: Date.now(),
    });

    socket.on('pong', () => {
      socket.isAlive = true;
    });

    while (earlyQueue.length > 0) {
      const queued = earlyQueue.shift();
      if (queued !== undefined) {
        void handleSocketMessage(socket, queued);
      }
    }
  } catch {
    socket.close(4003, 'Invalid auth token');
  }
});

const heartbeatTimer = setInterval(() => {
  wss.clients.forEach((client) => {
    const sock = client as AuthenticatedSocket;
    if (sock.isAlive === false) {
      sock.terminate();
      return;
    }
    sock.isAlive = false;
    sock.ping();
  });
}, 30000);

wss.on('close', () => {
  clearInterval(heartbeatTimer);
});

app.use(
  express.json({
    limit: '30mb',
    verify: (req, _res, buf) => {
      (req as RawBodyRequest).rawBody = buf;
    },
  })
);

function resolveBaseUrl(req: Request): string {
  if (process.env.APP_URL && process.env.APP_URL !== 'MY_APP_URL') {
    return process.env.APP_URL.replace(/\/+$/, '');
  }
  if (process.env.SPACE_HOST) {
    return `https://${process.env.SPACE_HOST.replace(/^https?:\/\//, '').replace(/\/+$/, '')}`;
  }
  const proto = (req.headers['x-forwarded-proto'] as string) || req.protocol || 'https';
  const host = (req.headers['x-forwarded-host'] as string) || req.get('host') || `localhost:${PORT}`;
  return `${proto}://${host}`;
}

function isWorkspaceAdmin(req: Request): boolean {
  return Boolean(req.user?.isAdmin);
}

function matchesTriggerKeyword(lowerText: string, kw: string): boolean {
  const cleanKw = kw.trim().toLowerCase();
  if (!cleanKw) return false;
  const trimmedText = lowerText.replace(/^[.,!?;:'"()[\]\s]+|[.,!?;:'"()[\]\s]+$/g, '');
  if (trimmedText === cleanKw || lowerText === cleanKw) return true;
  if (cleanKw.length <= 3) {
    // Use word boundaries for short triggers (like "hi") so "shipping" or "which" won't falsely trigger
    const escaped = cleanKw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`\\b${escaped}\\b`, 'i').test(lowerText);
  }
  return lowerText.includes(cleanKw);
}

async function ensureActiveFlowHydrated(): Promise<IvrFlow | null> {
  const existing = getActiveIvrFlow();
  if (existing) return existing;
  const fromRtdb = await loadActiveFlowFromRtdb<IvrFlow>();
  if (fromRtdb && fromRtdb.id) {
    setActiveIvrFlow(fromRtdb);
    return fromRtdb;
  }
  return null;
}

async function evaluateIvrFlowForInbound(params: {
  fromPhone: string;
  contactName: string;
  text: string;
  selectedOptionId?: string;
  selectedOptionTitle?: string;
  phoneNumberId?: string;
  whatsappAccountId?: string;
  isActivePhoneMatch?: boolean;
}): Promise<void> {
  const targetPhoneNumberId = (params.phoneNumberId || getActivePhoneNumberId() || '').trim();
  const targetWaId = (params.whatsappAccountId || getActiveWhatsAppAccountId() || 'default').trim();
  const shouldBroadcastLive = params.isActivePhoneMatch !== false;
  const scopeMeta = {
    whatsappAccountId: targetWaId,
    ...(targetPhoneNumberId ? { phoneNumberId: targetPhoneNumberId } : {}),
  };

  const flow = await ensureActiveFlowHydrated();
  if (!flow || !flow.enabled) {
    recordWebhookDiagnostic({
      method: 'POST',
      statusCode: 200,
      field: 'auto_reply',
      phoneNumberId: targetPhoneNumberId || undefined,
      signatureStatus: 'SKIP',
      summary: !flow
        ? 'Auto-reply skipped: No IVR / Keyword Flow synced yet (open IVR Flow Builder and click Save & Publish).'
        : 'Auto-reply skipped: Automation is currently Paused.',
    });
    return;
  }

  const lowerText = params.text.trim().toLowerCase();

  // Helper to run an IVR target node for an interactive button/list option
  const runOptionNode = async (optionId: string): Promise<boolean> => {
    const edge = flow.edges.find(
      (e) =>
        e.optionId === optionId ||
        (e.conditionLabel && e.conditionLabel.toLowerCase() === optionId.toLowerCase())
    );
    const targetNode = edge ? flow.nodes.find((n) => n.id === edge.target) : undefined;

    if (targetNode?.kind === 'send_document') {
      const docUrl =
        targetNode.config.documentUrl ||
        'https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf';
      const docName = targetNode.config.documentName || 'VoxCloud_Enterprise_Catalog_2026.pdf';
      const caption =
        targetNode.config.bodyText ||
        'Here is our latest product catalog PDF. Reply anytime to speak with Sales.';
      const res = await sendWhatsAppGraphMessage({
        to: params.fromPhone,
        phoneNumberId: targetPhoneNumberId || undefined,
        type: 'document',
        mediaUrl: docUrl,
        mediaName: docName,
        body: caption,
      });
      const savedDoc = await recordOutboundMessageInWorkspace({
        toPhone: params.fromPhone,
        contactName: params.contactName,
        type: 'document',
        body: caption,
        mediaUrl: docUrl,
        mediaName: docName,
        waMessageId: res.waMessageId,
        status: 'delivered',
        senderId: 'ivr_bot',
        senderName: 'IVR Automation Bot',
        ...scopeMeta,
      });
      if (shouldBroadcastLive) {
        const assignedUid =
          savedDoc.conversation.assignedAgentId || (await getAssignedAgentForPhone(params.fromPhone, scopeMeta));
        broadcastToAgents(
          'webhook:bot_reply',
          {
            conversationId: savedDoc.conversation.id,
            contactId: savedDoc.conversation.contactId,
            assignedAgentId: savedDoc.conversation.assignedAgentId,
            assignedAgentName: savedDoc.conversation.assignedAgentName,
            assignedTeam: savedDoc.conversation.assignedTeam,
            toPhone: params.fromPhone,
            contactName: params.contactName,
            waMessageId: res.waMessageId,
            type: 'document',
            body: caption,
            mediaUrl: docUrl,
            mediaName: docName,
            senderName: 'IVR Automation Bot',
            timestamp: savedDoc.message.timestamp,
            ...scopeMeta,
          },
          { targetAgentUid: assignedUid }
        );
        broadcastToAgents(
          'workspace:refresh',
          { reason: 'bot_reply', conversationId: savedDoc.conversation.id, ...scopeMeta },
          { notifyAllRefresh: true }
        );
      }
      return true;
    }

    if (targetNode?.kind === 'route_team') {
      const team = targetNode.config.targetTeam || 'General';
      const note =
        targetNode.config.bodyText ||
        `Connecting you to our ${team} specialists now. An online agent will reply shortly.`;
      const res = await sendWhatsAppGraphMessage({
        to: params.fromPhone,
        phoneNumberId: targetPhoneNumberId || undefined,
        type: 'text',
        body: note,
      });
      const savedRoute = await recordOutboundMessageInWorkspace({
        toPhone: params.fromPhone,
        contactName: params.contactName,
        type: 'text',
        body: note,
        routeToTeam: team,
        waMessageId: res.waMessageId,
        status: 'delivered',
        senderId: 'ivr_bot',
        senderName: 'IVR Routing Bot',
        ...scopeMeta,
      });
      if (shouldBroadcastLive) {
        const assignedUid =
          savedRoute.conversation.assignedAgentId || (await getAssignedAgentForPhone(params.fromPhone, scopeMeta));
        broadcastToAgents(
          'webhook:bot_reply',
          {
            conversationId: savedRoute.conversation.id,
            contactId: savedRoute.conversation.contactId,
            assignedAgentId: savedRoute.conversation.assignedAgentId,
            assignedAgentName: savedRoute.conversation.assignedAgentName,
            assignedTeam: savedRoute.conversation.assignedTeam,
            toPhone: params.fromPhone,
            contactName: params.contactName,
            waMessageId: res.waMessageId,
            type: 'text',
            body: note,
            routeToTeam: team,
            senderName: 'IVR Routing Bot',
            timestamp: savedRoute.message.timestamp,
            ...scopeMeta,
          },
          { targetAgentUid: assignedUid }
        );
        broadcastToAgents(
          'workspace:refresh',
          { reason: 'bot_reply', conversationId: savedRoute.conversation.id, ...scopeMeta },
          { notifyAllRefresh: true }
        );
      }
      return true;
    }

    return false;
  };

  // 0. Business Hours Out-of-Office gate (timezone-aware)
  if (!isWithinBusinessHours(flow)) {
    const oooText =
      flow.outOfOfficeMessage ||
      'Thanks for messaging us! Our team is currently outside business hours and will reply shortly.';
    const reply = await sendWhatsAppGraphMessage({
      to: params.fromPhone,
      phoneNumberId: targetPhoneNumberId || undefined,
      type: 'text',
      body: oooText,
    });
    const savedOoo = await recordOutboundMessageInWorkspace({
      toPhone: params.fromPhone,
      contactName: params.contactName,
      type: 'text',
      body: oooText,
      waMessageId: reply.waMessageId,
      status: 'delivered',
      senderId: 'ivr_bot',
      senderName: 'IVR Business Hours Bot',
      ...scopeMeta,
    });
    if (shouldBroadcastLive) {
      const assignedUid =
        savedOoo.conversation.assignedAgentId || (await getAssignedAgentForPhone(params.fromPhone, scopeMeta));
      broadcastToAgents(
        'webhook:bot_reply',
        {
          conversationId: savedOoo.conversation.id,
          contactId: savedOoo.conversation.contactId,
          assignedAgentId: savedOoo.conversation.assignedAgentId,
          assignedAgentName: savedOoo.conversation.assignedAgentName,
          assignedTeam: savedOoo.conversation.assignedTeam,
          toPhone: params.fromPhone,
          contactName: params.contactName,
          waMessageId: reply.waMessageId,
          type: 'text',
          body: oooText,
          senderName: 'IVR Business Hours Bot',
          timestamp: savedOoo.message.timestamp,
          ...scopeMeta,
        },
        { targetAgentUid: assignedUid }
      );
      broadcastToAgents(
        'workspace:refresh',
        { reason: 'bot_reply', conversationId: savedOoo.conversation.id, ...scopeMeta },
        { notifyAllRefresh: true }
      );
    }
    recordWebhookDiagnostic({
      method: 'POST',
      statusCode: 200,
      field: 'auto_reply',
      phoneNumberId: targetPhoneNumberId || undefined,
      signatureStatus: 'SENT',
      summary: `Sent Out-of-Hours reply to ${params.fromPhone}`,
    });
    return;
  }

  const resolveAutoReplyDispatch = (config: {
    text?: string;
    mediaType?: 'text' | 'image' | 'video' | 'document';
    mediaUrl?: string;
    mediaId?: string;
    mediaName?: string;
    linkUrl?: string;
    linkTitle?: string;
  }): {
    hasContent: boolean;
    type: 'text' | 'image' | 'video' | 'document';
    body: string;
    mediaUrl?: string;
    mediaId?: string;
    mediaName?: string;
  } => {
    const trimmedText = (config.text || '').trim();
    const trimmedLinkUrl = (config.linkUrl || '').trim();
    const trimmedLinkTitle = (config.linkTitle || '').trim();
    const trimmedMediaUrl = (config.mediaUrl || '').trim();
    const trimmedMediaId = (config.mediaId || '').trim();
    const trimmedMediaName = (config.mediaName || '').trim();

    const bodyParts: string[] = [];
    if (trimmedText) bodyParts.push(trimmedText);
    if (trimmedLinkUrl && !trimmedText.includes(trimmedLinkUrl)) {
      bodyParts.push(
        trimmedLinkTitle ? `${trimmedLinkTitle}: ${trimmedLinkUrl}` : trimmedLinkUrl
      );
    }
    const body = bodyParts.join('\n\n').trim();

    const hasMedia = Boolean(trimmedMediaId || trimmedMediaUrl);
    const requestedType = config.mediaType || 'text';
    const type: 'text' | 'image' | 'video' | 'document' =
      hasMedia &&
      (requestedType === 'image' || requestedType === 'video' || requestedType === 'document')
        ? requestedType
        : 'text';

    return {
      hasContent: Boolean(body || hasMedia),
      type,
      body,
      mediaUrl: type !== 'text' ? trimmedMediaUrl || undefined : undefined,
      mediaId: type !== 'text' ? trimmedMediaId || undefined : undefined,
      mediaName: type !== 'text' ? trimmedMediaName || undefined : undefined,
    };
  };

  // 0.5 First-Time / Cooldown Greeting Message (sends automatically when a new customer messages)
  const greetingCfg = flow.greetingMessage;
  if (greetingCfg?.enabled) {
    const personalizedGreeting = (greetingCfg.message || '')
      .trim()
      .replace(/\{name\}/gi, params.contactName || 'there');
    const greetingDispatch = resolveAutoReplyDispatch({
      text: personalizedGreeting,
      mediaType: greetingCfg.mediaType,
      mediaUrl: greetingCfg.mediaUrl,
      mediaId: greetingCfg.mediaId,
      mediaName: greetingCfg.mediaName,
      linkUrl: greetingCfg.linkUrl,
      linkTitle: greetingCfg.linkTitle,
    });

    if (greetingDispatch.hasContent) {
      const cooldownHours =
        typeof greetingCfg.cooldownHours === 'number' ? greetingCfg.cooldownHours : 24;
      const due = await shouldSendGreetingToPhone(params.fromPhone, cooldownHours);
      if (due) {
        const greetRes = await sendWhatsAppGraphMessage({
          to: params.fromPhone,
          phoneNumberId: targetPhoneNumberId || undefined,
          type: greetingDispatch.type,
          body: greetingDispatch.body,
          mediaUrl: greetingDispatch.mediaUrl,
          mediaId: greetingDispatch.mediaId,
          mediaName: greetingDispatch.mediaName,
        });
        await markPhoneGreeted(params.fromPhone);
        const savedGreet = await recordOutboundMessageInWorkspace({
          toPhone: params.fromPhone,
          contactName: params.contactName,
          type: greetingDispatch.type,
          body: greetingDispatch.body || greetingDispatch.mediaName || `[${greetingDispatch.type}]`,
          mediaUrl: greetingDispatch.mediaUrl,
          mediaName: greetingDispatch.mediaName,
          waMessageId: greetRes.waMessageId,
          status: 'delivered',
          senderId: 'ivr_bot',
          senderName: 'Greeting Bot',
          ...scopeMeta,
        });
        await logActivity({
          type: 'greeting_sent',
          actorId: 'ivr_bot',
          actorName: 'Greeting Bot',
          actorRole: 'agent',
          contactName: params.contactName,
          contactPhone: params.fromPhone,
          details: `Sent automatic Greeting (${greetingDispatch.type}) to ${params.contactName} (${params.fromPhone}).`,
        });
        if (shouldBroadcastLive) {
          const assignedUid =
            savedGreet.conversation.assignedAgentId || (await getAssignedAgentForPhone(params.fromPhone, scopeMeta));
          broadcastToAgents(
            'webhook:bot_reply',
            {
              conversationId: savedGreet.conversation.id,
              contactId: savedGreet.conversation.contactId,
              assignedAgentId: savedGreet.conversation.assignedAgentId,
              assignedAgentName: savedGreet.conversation.assignedAgentName,
              assignedTeam: savedGreet.conversation.assignedTeam,
              toPhone: params.fromPhone,
              contactName: params.contactName,
              waMessageId: greetRes.waMessageId,
              type: greetingDispatch.type,
              body: greetingDispatch.body,
              mediaUrl: greetingDispatch.mediaUrl,
              mediaName: greetingDispatch.mediaName,
              senderName: 'Greeting Bot',
              timestamp: savedGreet.message.timestamp,
              ...scopeMeta,
            },
            { targetAgentUid: assignedUid }
          );
          broadcastToAgents(
            'workspace:refresh',
            { reason: 'bot_reply', conversationId: savedGreet.conversation.id, ...scopeMeta },
            { notifyAllRefresh: true }
          );
        }
        recordWebhookDiagnostic({
          method: 'POST',
          statusCode: 200,
          field: 'auto_reply',
          phoneNumberId: targetPhoneNumberId || undefined,
          signatureStatus: 'SENT',
          summary: `Greeting (${greetingDispatch.type}) sent to ${params.fromPhone} (${greetRes.mode})`,
        });
      }
    }
  }

  // 1. Explicit interactive button / list reply tap takes priority
  if (params.selectedOptionId) {
    const handled = await runOptionNode(params.selectedOptionId);
    if (handled) return;
  }

  // 2. Check ALL custom Keyword Auto-Reply rules FIRST (Exact / Contains / Regex)
  const sortedRules = [...(flow.keywordRules || [])].sort(
    (a, b) => (a.priority || 0) - (b.priority || 0)
  );
  for (const rule of sortedRules) {
    if (testKeywordRule(rule, params.text)) {
      const personalizedReply = (rule.replyText || '')
        .trim()
        .replace(/\{name\}/gi, params.contactName || 'there');
      const ruleDispatch = resolveAutoReplyDispatch({
        text: personalizedReply,
        mediaType: rule.mediaType,
        mediaUrl: rule.mediaUrl,
        mediaId: rule.mediaId,
        mediaName: rule.mediaName,
        linkUrl: rule.linkUrl,
        linkTitle: rule.linkTitle,
      });
      if (!ruleDispatch.hasContent) continue;

      const res = await sendWhatsAppGraphMessage({
        to: params.fromPhone,
        phoneNumberId: targetPhoneNumberId || undefined,
        type: ruleDispatch.type,
        body: ruleDispatch.body,
        mediaUrl: ruleDispatch.mediaUrl,
        mediaId: ruleDispatch.mediaId,
        mediaName: ruleDispatch.mediaName,
      });
      const savedRule = await recordOutboundMessageInWorkspace({
        toPhone: params.fromPhone,
        contactName: params.contactName,
        type: ruleDispatch.type,
        body: ruleDispatch.body || ruleDispatch.mediaName || `[${ruleDispatch.type}]`,
        mediaUrl: ruleDispatch.mediaUrl,
        mediaName: ruleDispatch.mediaName,
        routeToTeam: rule.routeTeam || undefined,
        waMessageId: res.waMessageId,
        status: 'delivered',
        senderId: 'ivr_bot',
        senderName: `Keyword Bot (${rule.label})`,
        ...scopeMeta,
      });
      if (shouldBroadcastLive) {
        const assignedUid =
          savedRule.conversation.assignedAgentId || (await getAssignedAgentForPhone(params.fromPhone, scopeMeta));
        broadcastToAgents(
          'webhook:bot_reply',
          {
            conversationId: savedRule.conversation.id,
            contactId: savedRule.conversation.contactId,
            assignedAgentId: savedRule.conversation.assignedAgentId,
            assignedAgentName: savedRule.conversation.assignedAgentName,
            assignedTeam: savedRule.conversation.assignedTeam,
            toPhone: params.fromPhone,
            contactName: params.contactName,
            waMessageId: res.waMessageId,
            type: ruleDispatch.type,
            body: ruleDispatch.body,
            mediaUrl: ruleDispatch.mediaUrl,
            mediaName: ruleDispatch.mediaName,
            routeToTeam: rule.routeTeam || undefined,
            senderName: `Keyword Bot (${rule.label})`,
            timestamp: savedRule.message.timestamp,
            ...scopeMeta,
          },
          { targetAgentUid: assignedUid }
        );
        broadcastToAgents(
          'workspace:refresh',
          { reason: 'bot_reply', conversationId: savedRule.conversation.id, ...scopeMeta },
          { notifyAllRefresh: true }
        );
      }
      recordWebhookDiagnostic({
        method: 'POST',
        statusCode: 200,
        field: 'auto_reply',
        phoneNumberId: targetPhoneNumberId || undefined,
        signatureStatus: 'SENT',
        summary: `Keyword rule "${rule.label}" (${ruleDispatch.type}) matched "${params.text.slice(0, 40)}" → replied to ${params.fromPhone} (${res.mode})`,
      });
      return;
    }
  }

  // 3. Fallback IVR text option shortcuts (1 / 2 / 3 / sales / support / catalog)
  const textOption =
    lowerText === '1' || lowerText === 'sales'
      ? 'opt_sales'
      : lowerText === '2' || lowerText === 'support'
      ? 'opt_support'
      : lowerText === '3' || lowerText === 'catalog'
      ? 'opt_catalog'
      : undefined;

  if (textOption) {
    const handled = await runOptionNode(textOption);
    if (handled) return;
  }

  // 4. IVR Welcome Menu keyword trigger -> send interactive menu
  const keywords = (flow.triggerKeywords || ['hi', 'hello', 'menu', 'start']).filter(Boolean);
  if (keywords.some((kw) => matchesTriggerKeyword(lowerText, kw))) {
    const menuNode = flow.nodes.find(
      (n) => n.kind === 'interactive_buttons' || n.kind === 'interactive_list'
    );
    if (menuNode && menuNode.kind === 'interactive_buttons') {
      const buttons = menuNode.config.buttons || [
        { id: 'opt_sales', title: '1. Sales' },
        { id: 'opt_support', title: '2. Support' },
        { id: 'opt_catalog', title: '3. Catalog' },
      ];
      const body =
        menuNode.config.bodyText ||
        'Welcome to VoxCloud! Please choose a department below so we can route you instantly.';
      const res = await sendWhatsAppGraphMessage({
        to: params.fromPhone,
        phoneNumberId: targetPhoneNumberId || undefined,
        type: 'interactive',
        interactive: {
          kind: 'button',
          header: 'VoxCloud Reception',
          body,
          footer: 'Powered by Meta WhatsApp Cloud API',
          buttons,
        },
      });
      const interactiveData = {
        kind: 'button' as const,
        header: 'VoxCloud Reception',
        body,
        footer: 'Powered by Meta WhatsApp Cloud API',
        buttons,
      };
      const savedBtn = await recordOutboundMessageInWorkspace({
        toPhone: params.fromPhone,
        contactName: params.contactName,
        type: 'interactive',
        body,
        interactiveData,
        waMessageId: res.waMessageId,
        status: 'delivered',
        senderId: 'ivr_bot',
        senderName: 'IVR Welcome Bot',
        ...scopeMeta,
      });
      if (shouldBroadcastLive) {
        const assignedUid =
          savedBtn.conversation.assignedAgentId || (await getAssignedAgentForPhone(params.fromPhone, scopeMeta));
        broadcastToAgents(
          'webhook:bot_reply',
          {
            conversationId: savedBtn.conversation.id,
            contactId: savedBtn.conversation.contactId,
            assignedAgentId: savedBtn.conversation.assignedAgentId,
            assignedAgentName: savedBtn.conversation.assignedAgentName,
            assignedTeam: savedBtn.conversation.assignedTeam,
            toPhone: params.fromPhone,
            contactName: params.contactName,
            waMessageId: res.waMessageId,
            type: 'interactive',
            body,
            interactiveData,
            senderName: 'IVR Welcome Bot',
            timestamp: savedBtn.message.timestamp,
            ...scopeMeta,
          },
          { targetAgentUid: assignedUid }
        );
        broadcastToAgents(
          'workspace:refresh',
          { reason: 'bot_reply', conversationId: savedBtn.conversation.id, ...scopeMeta },
          { notifyAllRefresh: true }
        );
      }
      recordWebhookDiagnostic({
        method: 'POST',
        statusCode: 200,
        field: 'auto_reply',
        phoneNumberId: targetPhoneNumberId || undefined,
        signatureStatus: 'SENT',
        summary: `IVR Welcome Menu triggered by "${params.text.slice(0, 30)}" → sent to ${params.fromPhone} (${res.mode})`,
      });
      return;
    } else if (menuNode && menuNode.kind === 'interactive_list') {
      const rows = menuNode.config.listRows || [
        { id: 'opt_sales', title: '1. Sales', description: 'Plans, quotes & enterprise onboarding' },
        { id: 'opt_support', title: '2. Support', description: 'Technical troubleshooting & tickets' },
        { id: 'opt_catalog', title: '3. Catalog', description: 'Instant PDF brochure download' },
      ];
      const body =
        menuNode.config.bodyText || 'Welcome! Open the menu below to choose how we can assist you.';
      const res = await sendWhatsAppGraphMessage({
        to: params.fromPhone,
        phoneNumberId: targetPhoneNumberId || undefined,
        type: 'interactive',
        interactive: {
          kind: 'list',
          header: 'VoxCloud Reception',
          body,
          listButtonText: menuNode.config.listButtonText || 'Choose Department',
          rows,
        },
      });
      const interactiveData = {
        kind: 'list' as const,
        header: 'VoxCloud Reception',
        body,
        listTitle: menuNode.config.listButtonText || 'Choose Department',
        rows,
      };
      const savedList = await recordOutboundMessageInWorkspace({
        toPhone: params.fromPhone,
        contactName: params.contactName,
        type: 'interactive',
        body,
        interactiveData,
        waMessageId: res.waMessageId,
        status: 'delivered',
        senderId: 'ivr_bot',
        senderName: 'IVR Welcome Bot',
        ...scopeMeta,
      });
      if (shouldBroadcastLive) {
        const assignedUid =
          savedList.conversation.assignedAgentId || (await getAssignedAgentForPhone(params.fromPhone, scopeMeta));
        broadcastToAgents(
          'webhook:bot_reply',
          {
            conversationId: savedList.conversation.id,
            contactId: savedList.conversation.contactId,
            assignedAgentId: savedList.conversation.assignedAgentId,
            assignedAgentName: savedList.conversation.assignedAgentName,
            assignedTeam: savedList.conversation.assignedTeam,
            toPhone: params.fromPhone,
            contactName: params.contactName,
            waMessageId: res.waMessageId,
            type: 'interactive',
            body,
            interactiveData,
            senderName: 'IVR Welcome Bot',
            timestamp: savedList.message.timestamp,
            ...scopeMeta,
          },
          { targetAgentUid: assignedUid }
        );
        broadcastToAgents(
          'workspace:refresh',
          { reason: 'bot_reply', conversationId: savedList.conversation.id, ...scopeMeta },
          { notifyAllRefresh: true }
        );
      }
      return;
    }
  }

  // 5. Gemini AI Intent Auto-Reply & Human Escalation Fallback
  if (flow.aiAutoReply?.enabled || flow.aiAutoReply?.fallbackToHuman) {
    const aiMatch = await evaluateKeywordAndAiBot({
      flow,
      messageText: params.text,
      contactName: params.contactName,
      withinBusinessHours: isWithinBusinessHours(flow),
    });
    if (aiMatch.matched && aiMatch.replyText) {
      const res = await sendWhatsAppGraphMessage({
        to: params.fromPhone,
        phoneNumberId: targetPhoneNumberId || undefined,
        type: 'text',
        body: aiMatch.replyText,
      });
      const botSenderName =
        aiMatch.source === 'gemini_ai'
          ? `Gemini AI Bot (${aiMatch.detectedIntent || 'Intent'})`
          : aiMatch.source === 'human_fallback'
          ? 'Human Handoff Bot'
          : 'Auto-Reply Bot';
      const savedAi = await recordOutboundMessageInWorkspace({
        toPhone: params.fromPhone,
        contactName: params.contactName,
        type: 'text',
        body: aiMatch.replyText,
        routeToTeam: aiMatch.routeToTeam,
        waMessageId: res.waMessageId,
        status: 'delivered',
        senderId: 'ivr_bot',
        senderName: botSenderName,
        ...scopeMeta,
      });
      if (shouldBroadcastLive) {
        const assignedUid =
          savedAi.conversation.assignedAgentId || (await getAssignedAgentForPhone(params.fromPhone, scopeMeta));
        broadcastToAgents(
          'webhook:bot_reply',
          {
            conversationId: savedAi.conversation.id,
            contactId: savedAi.conversation.contactId,
            assignedAgentId: savedAi.conversation.assignedAgentId,
            assignedAgentName: savedAi.conversation.assignedAgentName,
            assignedTeam: savedAi.conversation.assignedTeam,
            toPhone: params.fromPhone,
            contactName: params.contactName,
            waMessageId: res.waMessageId,
            type: 'text',
            body: aiMatch.replyText,
            routeToTeam: aiMatch.routeToTeam,
            senderName: botSenderName,
            timestamp: savedAi.message.timestamp,
            ...scopeMeta,
          },
          { targetAgentUid: assignedUid }
        );
        broadcastToAgents(
          'workspace:refresh',
          { reason: 'bot_reply', conversationId: savedAi.conversation.id, ...scopeMeta },
          { notifyAllRefresh: true }
        );
      }
      recordWebhookDiagnostic({
        method: 'POST',
        statusCode: 200,
        field: 'auto_reply',
        phoneNumberId: targetPhoneNumberId || undefined,
        signatureStatus: 'SENT',
        summary: `${aiMatch.source} replied to ${params.fromPhone} (${res.mode})`,
      });
    }
  }
}

interface ExtractedMetaMessage {
  body: string;
  selectedOptionId?: string;
  selectedOptionTitle?: string;
  mediaUrl?: string;
  mediaName?: string;
  templateName?: string;
  callPermissionAccepted?: boolean;
  unsupportedDetail?: string;
  editedOriginalMessageId?: string;
  revokedOriginalMessageId?: string;
}

function formatFlowFieldLabel(key: string): string {
  return key
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function extractMetaMessageDetails(
  m: Record<string, unknown>,
  options: {
    isEcho: boolean;
    targetPhoneNumberId?: string;
    isSimulated?: boolean;
  }
): ExtractedMetaMessage {
  const msgType = String(m.type || 'text').toLowerCase();
  let body = '';
  let selectedOptionId: string | undefined;
  let selectedOptionTitle: string | undefined;
  let mediaUrl: string | undefined;
  let mediaName: string | undefined;
  let templateName: string | undefined;
  let callPermissionAccepted: boolean | undefined;
  let unsupportedDetail: string | undefined;
  let editedOriginalMessageId: string | undefined;
  let revokedOriginalMessageId: string | undefined;

  if (msgType === 'edit') {
    const editObj = m.edit as
      | {
          original_message_id?: string;
          message?: Record<string, unknown>;
        }
      | undefined;
    editedOriginalMessageId =
      typeof editObj?.original_message_id === 'string' && editObj.original_message_id.trim()
        ? editObj.original_message_id.trim()
        : undefined;
    if (editObj?.message && typeof editObj.message === 'object') {
      const inner = extractMetaMessageDetails(editObj.message, options);
      body = inner.body;
      mediaUrl = inner.mediaUrl;
      mediaName = inner.mediaName;
    } else {
      body = String((m.text as { body?: string } | undefined)?.body || '').trim();
    }
    if (!body.trim()) {
      body = options.isEcho ? 'Edited message from phone' : 'Edited message';
    }
  } else if (msgType === 'revoke') {
    const revokeObj = m.revoke as { original_message_id?: string } | undefined;
    revokedOriginalMessageId =
      typeof revokeObj?.original_message_id === 'string' && revokeObj.original_message_id.trim()
        ? revokeObj.original_message_id.trim()
        : undefined;
    body = 'This message was deleted';
  } else if (msgType === 'text') {
    body = String((m.text as { body?: string } | undefined)?.body || '');
  } else if (msgType === 'template') {
    const tpl = m.template as
      | {
          name?: string;
          language?: { code?: string };
          components?: Array<{
            type?: string;
            parameters?: Array<{
              type?: string;
              text?: string;
              currency?: { fallback_value?: string };
              date_time?: { fallback_value?: string };
              document?: { filename?: string };
              image?: { link?: string };
            }>;
          }>;
        }
      | undefined;
    templateName = tpl?.name;
    const paramTexts = (tpl?.components || [])
      .flatMap((c) => c.parameters || [])
      .map(
        (p) =>
          p.text ||
          p.currency?.fallback_value ||
          p.date_time?.fallback_value ||
          p.document?.filename ||
          ''
      )
      .filter(Boolean);
    body = templateName
      ? `Template: ${templateName}${paramTexts.length ? ` (${paramTexts.join(', ')})` : ''}`
      : options.isEcho
      ? 'Template message sent from phone'
      : 'Template message';
  } else if (msgType === 'interactive') {
    const interactive = m.interactive as
      | {
          type?: string;
          button_reply?: { id?: string; title?: string };
          list_reply?: { id?: string; title?: string; description?: string };
          nfm_reply?: { response_json?: string; body?: string; name?: string };
          call_permission_reply?: { response?: string };
          header?: { text?: string };
          body?: { text?: string };
          footer?: { text?: string };
          action?: {
            button?: string;
            buttons?: Array<{ reply?: { title?: string } }>;
            parameters?: { flow_cta?: string };
          };
        }
      | undefined;

    if (interactive?.button_reply) {
      selectedOptionId = interactive.button_reply.id;
      selectedOptionTitle = interactive.button_reply.title;
      body = selectedOptionTitle || selectedOptionId || 'Button selected';
    } else if (interactive?.list_reply) {
      selectedOptionId = interactive.list_reply.id;
      selectedOptionTitle = interactive.list_reply.title;
      const desc = interactive.list_reply.description?.trim();
      body = selectedOptionTitle
        ? desc
          ? `${selectedOptionTitle} — ${desc}`
          : selectedOptionTitle
        : selectedOptionId || 'Menu option selected';
    } else if (interactive?.nfm_reply) {
      const nfm = interactive.nfm_reply;
      let parsedSummary = '';
      if (typeof nfm.response_json === 'string' && nfm.response_json.trim()) {
        try {
          const parsed = JSON.parse(nfm.response_json) as Record<string, unknown>;
          const entries = Object.entries(parsed)
            .filter(([k, v]) => k !== 'flow_token' && v !== null && v !== undefined && String(v).trim() !== '')
            .slice(0, 12)
            .map(([k, v]) => `${formatFlowFieldLabel(k)}: ${Array.isArray(v) ? v.join(', ') : String(v)}`);
          if (entries.length > 0) {
            parsedSummary = entries.join('\n');
          }
        } catch {
          parsedSummary = nfm.response_json.slice(0, 300);
        }
      }
      body =
        parsedSummary ||
        nfm.body ||
        (nfm.name ? `Flow response: ${nfm.name}` : 'Submitted WhatsApp Flow form');
    } else if (interactive?.call_permission_reply) {
      const accepted = interactive.call_permission_reply.response === 'accept';
      callPermissionAccepted = accepted;
      body = accepted
        ? 'Customer granted WhatsApp call permission (valid 7 days).'
        : 'Customer declined WhatsApp call permission.';
    } else {
      const textParts = [
        interactive?.header?.text,
        interactive?.body?.text,
        interactive?.footer?.text,
      ].filter(Boolean);
      const btnLabels = (interactive?.action?.buttons || [])
        .map((b) => b.reply?.title)
        .filter(Boolean);
      const cta = interactive?.action?.parameters?.flow_cta || interactive?.action?.button;
      if (btnLabels.length > 0) {
        textParts.push(`[${btnLabels.join(' | ')}]`);
      } else if (cta) {
        textParts.push(`[${cta}]`);
      }
      body =
        textParts.join('\n') ||
        (options.isEcho ? 'Interactive message sent from phone' : 'Interactive message');
    }
  } else if (msgType === 'button') {
    const btn = m.button as { text?: string; payload?: string } | undefined;
    selectedOptionId = btn?.payload;
    selectedOptionTitle = btn?.text;
    body =
      btn?.text ||
      btn?.payload ||
      (options.isEcho ? 'Button message sent from phone' : 'Quick reply button tapped');
  } else if (msgType === 'image') {
    const img = m.image as
      | { id?: string; caption?: string; link?: string; mime_type?: string }
      | undefined;
    body = img?.caption || 'Image attachment';
    const imgId = img?.id && isValidWhatsAppMediaId(img.id) ? img.id : '';
    mediaUrl = img?.link || (imgId ? `/api/whatsapp/media/${encodeURIComponent(imgId)}` : undefined);
    mediaName = inferMediaFilename(img?.mime_type, 'image');
    if (imgId && !options.isSimulated) {
      void downloadWhatsAppMedia(imgId, options.targetPhoneNumberId || undefined).catch(() => {});
    }
  } else if (msgType === 'document') {
    const docObj = m.document as
      | { id?: string; caption?: string; filename?: string; link?: string; mime_type?: string }
      | undefined;
    mediaName = inferMediaFilename(docObj?.mime_type, 'document', docObj?.filename);
    body = docObj?.caption || mediaName || 'Document attachment';
    const docId = docObj?.id && isValidWhatsAppMediaId(docObj.id) ? docObj.id : '';
    mediaUrl = docObj?.link || (docId ? `/api/whatsapp/media/${encodeURIComponent(docId)}` : undefined);
    if (docId && !options.isSimulated) {
      void downloadWhatsAppMedia(docId, options.targetPhoneNumberId || undefined).catch(() => {});
    }
  } else if (msgType === 'audio') {
    const aud = m.audio as
      | { id?: string; link?: string; mime_type?: string; voice?: boolean }
      | undefined;
    body = aud?.voice ? 'Voice note' : 'Audio attachment';
    const audId = aud?.id && isValidWhatsAppMediaId(aud.id) ? aud.id : '';
    mediaUrl = aud?.link || (audId ? `/api/whatsapp/media/${encodeURIComponent(audId)}` : undefined);
    mediaName = inferMediaFilename(aud?.mime_type, 'audio');
    if (audId && !options.isSimulated) {
      void downloadWhatsAppMedia(audId, options.targetPhoneNumberId || undefined).catch(() => {});
    }
  } else if (msgType === 'video') {
    const vid = m.video as
      | { id?: string; caption?: string; link?: string; mime_type?: string }
      | undefined;
    body = vid?.caption || 'Video attachment';
    const vidId = vid?.id && isValidWhatsAppMediaId(vid.id) ? vid.id : '';
    mediaUrl = vid?.link || (vidId ? `/api/whatsapp/media/${encodeURIComponent(vidId)}` : undefined);
    mediaName = inferMediaFilename(vid?.mime_type, 'video');
    if (vidId && !options.isSimulated) {
      void downloadWhatsAppMedia(vidId, options.targetPhoneNumberId || undefined).catch(() => {});
    }
  } else if (msgType === 'sticker') {
    const stk = m.sticker as { id?: string; link?: string; mime_type?: string } | undefined;
    body = 'Sticker';
    const stkId = stk?.id && isValidWhatsAppMediaId(stk.id) ? stk.id : '';
    mediaUrl = stk?.link || (stkId ? `/api/whatsapp/media/${encodeURIComponent(stkId)}` : undefined);
    mediaName = inferMediaFilename(stk?.mime_type, 'sticker');
    if (stkId && !options.isSimulated) {
      void downloadWhatsAppMedia(stkId, options.targetPhoneNumberId || undefined).catch(() => {});
    }
  } else if (msgType === 'location') {
    const loc = m.location as
      | { name?: string; address?: string; latitude?: number; longitude?: number }
      | undefined;
    const place = [loc?.name, loc?.address].filter(Boolean).join(' · ');
    const coords =
      loc?.latitude !== undefined && loc?.longitude !== undefined
        ? `(${loc.latitude}, ${loc.longitude})`
        : '';
    body = place ? `${place}${coords ? ` ${coords}` : ''}` : `Location ${coords}`.trim();
  } else if (msgType === 'reaction') {
    const react = m.reaction as { emoji?: string } | undefined;
    body = react?.emoji ? `Reacted with ${react.emoji}` : 'Removed reaction';
  } else if (msgType === 'contacts') {
    const sharedContacts = Array.isArray(m.contacts)
      ? (m.contacts as Array<{
          name?: { formatted_name?: string; first_name?: string; last_name?: string };
          phones?: Array<{ phone?: string; wa_id?: string }>;
        }>)
      : [];
    const formatted = sharedContacts
      .slice(0, 5)
      .map((c) => {
        const name =
          c.name?.formatted_name ||
          [c.name?.first_name, c.name?.last_name].filter(Boolean).join(' ') ||
          'Contact';
        const phone = c.phones?.[0]?.phone || c.phones?.[0]?.wa_id || '';
        return phone ? `${name} (${phone})` : name;
      })
      .filter(Boolean);
    body = formatted.length > 0 ? `Shared contact: ${formatted.join(', ')}` : 'Shared a contact card';
  } else if (msgType === 'order') {
    const order = m.order as
      | {
          text?: string;
          product_items?: Array<{
            product_retailer_id?: string;
            quantity?: number;
            item_price?: number;
            currency?: string;
          }>;
        }
      | undefined;
    const items = Array.isArray(order?.product_items) ? order.product_items : [];
    const itemLines = items.slice(0, 10).map((it) => {
      const qty = it.quantity ?? 1;
      const sku = it.product_retailer_id || 'Item';
      const price =
        it.item_price !== undefined ? ` @ ${it.currency || ''} ${it.item_price}`.trim() : '';
      return `${qty}x ${sku}${price}`;
    });
    const total = items.reduce(
      (sum, it) => sum + Number(it.quantity ?? 1) * Number(it.item_price ?? 0),
      0
    );
    const currency = items.find((it) => it.currency)?.currency || '';
    const parts = [
      itemLines.length > 0 ? `Catalog Order: ${itemLines.join(', ')}` : 'WhatsApp Catalog Order',
      total > 0 ? `Total: ${currency ? `${currency} ` : ''}${total}` : '',
      order?.text ? `Note: ${order.text}` : '',
    ].filter(Boolean);
    body = parts.join('\n');
  } else if (msgType === 'system') {
    const sys = m.system as { body?: string; type?: string } | undefined;
    body = sys?.body || (sys?.type ? `WhatsApp system update (${sys.type})` : 'WhatsApp system update');
  } else if (msgType === 'request_welcome') {
    body = 'Customer opened chat (Welcome trigger)';
  } else if (msgType === 'unsupported') {
    // Check if Meta attached any readable sub-payload despite type="unsupported"
    const fallbackText =
      (m.text as { body?: string } | undefined)?.body ||
      (m.button as { text?: string; payload?: string } | undefined)?.text ||
      (m.button as { payload?: string } | undefined)?.payload ||
      (m.system as { body?: string } | undefined)?.body ||
      (m.reaction as { emoji?: string } | undefined)?.emoji ||
      '';
    const unsup = m.unsupported as { type?: string } | undefined;
    const unsupType = String(unsup?.type || '').toLowerCase();
    const firstErr = Array.isArray(m.errors)
      ? (m.errors[0] as
          | { code?: number; title?: string; message?: string; error_data?: { details?: string } }
          | undefined)
      : undefined;
    const errCode = firstErr?.code;
    const errTitle = firstErr?.title || firstErr?.message || '';
    const errDetails = firstErr?.error_data?.details || '';
    const topKeys = Object.keys(m).filter(
      (k) => !['from', 'to', 'id', 'timestamp', 'type', 'context'].includes(k)
    );
    unsupportedDetail = [
      unsupType ? `unsupported.type=${unsupType}` : '',
      errCode ? `error=${errCode}` : '',
      errTitle ? `title=${errTitle}` : '',
      errDetails ? `details=${errDetails}` : '',
      topKeys.length ? `keys=[${topKeys.join(',')}]` : '',
    ]
      .filter(Boolean)
      .join(' · ');

    if (fallbackText.trim()) {
      body = fallbackText.trim();
    } else if (unsupType === 'edit') {
      body = options.isEcho
        ? 'Edited a message from WhatsApp Business Phone (Meta Cloud API hides edited text)'
        : 'Customer edited a message (Meta Cloud API hides edited text)';
    } else if (unsupType === 'revoke') {
      body = options.isEcho
        ? 'Deleted a message from WhatsApp Business Phone'
        : 'Customer deleted a message';
    } else if (unsupType === 'poll') {
      body = options.isEcho
        ? 'Sent a WhatsApp Poll from phone'
        : 'Customer sent or voted on a WhatsApp Poll';
    } else if (unsupType === 'button') {
      body = 'Button reply (unsupported by Meta Cloud API)';
    } else if (unsupType) {
      body = `WhatsApp ${unsupType} event (content not delivered by Meta Cloud API)`;
    } else if (errDetails && !/message type is not currently supported/i.test(errDetails)) {
      body = `WhatsApp item not supported by Cloud API (${errDetails})`;
    } else {
      body = options.isEcho
        ? 'Sent an unsupported WhatsApp item from phone (Poll / View-Once / Edit — hidden by Meta API)'
        : 'WhatsApp interactive/special item (Edited, Deleted, Poll, or View-Once — Meta Cloud API hides its content)';
    }
  } else {
    body = options.isEcho
      ? `Sent WhatsApp ${msgType} from phone`
      : `Received WhatsApp ${msgType} message`;
  }

  // Append Click-to-WhatsApp Ad referral info if present
  const referral = m.referral as { headline?: string; body?: string; source_type?: string } | undefined;
  if (referral && (referral.headline || referral.body)) {
    const adLabel = [referral.headline, referral.body].filter(Boolean).join(' — ').slice(0, 180);
    body = body ? `${body}\n[Ad Referral: ${adLabel}]` : `[Ad Referral: ${adLabel}]`;
  }

  if (!body.trim()) {
    body = options.isEcho
      ? `Sent WhatsApp ${msgType} from phone`
      : `Received WhatsApp ${msgType} message`;
  }

  return {
    body,
    selectedOptionId,
    selectedOptionTitle,
    mediaUrl,
    mediaName,
    templateName,
    callPermissionAccepted,
    unsupportedDetail,
    editedOriginalMessageId,
    revokedOriginalMessageId,
  };
}

async function processMetaWebhookPayload(payload: Record<string, unknown>, isSimulated: boolean): Promise<void> {
  const entries = Array.isArray(payload.entry) ? payload.entry : [];
  const activePhoneNumberId = getActivePhoneNumberId();
  const activeWaId = getActiveWhatsAppAccountId() || 'default';
  const hasConfiguredAccounts = hasAnyConfiguredWhatsAppAccount();

  for (const entry of entries) {
    const changes = Array.isArray((entry as { changes?: unknown[] }).changes)
      ? ((entry as { changes: Array<{ field?: string; value?: Record<string, unknown> }> }).changes)
      : [];

    for (const change of changes) {
      const field = change.field;
      const value = change.value || {};
      const metadataObj = (value.metadata || {}) as {
        phone_number_id?: string;
        display_phone_number?: string;
      };
      const incomingPhoneNumberId = String(metadataObj.phone_number_id || '').trim();

      // Always record and broadcast every incoming Meta webhook in real-time so no chat,
      // customer, or message is ever hidden or dropped across accounts or server restarts.
      if (
        field === 'messages' ||
        field === 'smb_message_echoes' ||
        field === 'message_echoes' ||
        field === 'calls'
      ) {
        let targetWaId = activeWaId;
        let targetPhoneNumberId = incomingPhoneNumberId || activePhoneNumberId;
        const isActivePhoneMatch = true;

        if (!isSimulated && incomingPhoneNumberId) {
          const matchedAcct = findWhatsAppAccountByPhoneNumberId(incomingPhoneNumberId);
          if (matchedAcct) {
            targetWaId = matchedAcct.id;
            targetPhoneNumberId = matchedAcct.phoneNumberId;
          } else {
            targetPhoneNumberId = incomingPhoneNumberId;
          }
        }

        const scopeMeta = {
          whatsappAccountId: targetWaId,
          ...(targetPhoneNumberId ? { phoneNumberId: targetPhoneNumberId } : {}),
        };

        if (field === 'messages') {
          const contacts = Array.isArray(value.contacts)
            ? (value.contacts as Array<{ wa_id?: string; profile?: { name?: string } }>)
            : [];
          const contactNameMap = new Map<string, string>();
          for (const c of contacts) {
            if (c.wa_id) {
              contactNameMap.set(c.wa_id, c.profile?.name || c.wa_id);
            }
          }

          const messages = Array.isArray(value.messages)
            ? (value.messages as Array<Record<string, unknown>>)
            : [];

          for (const m of messages) {
            const fromPhone = String(m.from || '');
            const waMessageId = String(m.id || `wamid.${Date.now()}`);
            const msgType = String(m.type || 'text');
            const contactName = contactNameMap.get(fromPhone) || `+${fromPhone}`;

            const extracted = extractMetaMessageDetails(m, {
              isEcho: false,
              targetPhoneNumberId,
              isSimulated,
            });
            const body = extracted.body;
            const selectedOptionId = extracted.selectedOptionId;
            const selectedOptionTitle = extracted.selectedOptionTitle;
            const mediaUrl = extracted.mediaUrl;
            const mediaName = extracted.mediaName;

            if (extracted.callPermissionAccepted !== undefined && isActivePhoneMatch) {
              const permPhone = fromPhone.startsWith('+') ? fromPhone : `+${fromPhone}`;
              const assignedPermUid = await getAssignedAgentForPhone(permPhone, scopeMeta);
              broadcastToAgents(
                'webhook:call_permission',
                {
                  fromPhone: permPhone,
                  contactName,
                  granted: extracted.callPermissionAccepted,
                  expiresAt: extracted.callPermissionAccepted
                    ? Date.now() + 7 * 24 * 60 * 60 * 1000
                    : undefined,
                  ...scopeMeta,
                },
                { targetAgentUid: assignedPermUid, notifyAllRefresh: !assignedPermUid }
              );
            }

            if (msgType === 'unsupported' && extracted.unsupportedDetail) {
              recordWebhookDiagnostic({
                method: 'POST',
                statusCode: 200,
                field: 'messages.unsupported',
                phoneNumberId: targetPhoneNumberId || undefined,
                signatureStatus: 'VALID',
                summary: `Unsupported inbound message from ${fromPhone}: ${extracted.unsupportedDetail}`,
              });
            }

            const normalizedFrom = fromPhone.startsWith('+') ? fromPhone : `+${fromPhone}`;

            // Handle in-place WhatsApp message edits & deletions so chat stays clean and readable
            if (msgType === 'edit' && extracted.editedOriginalMessageId) {
              const editedText = body.endsWith('(edited)') ? body : `${body}\n(edited)`;
              const updatedOrig = await updateMessageTemplateTextInWorkspace({
                messageId: extracted.editedOriginalMessageId,
                body: editedText,
                ...(mediaUrl ? { mediaUrl } : {}),
                ...(mediaName ? { mediaName } : {}),
              });
              if (updatedOrig) {
                broadcastToAgents(
                  'workspace:refresh',
                  { reason: 'message_edited', waMessageId: extracted.editedOriginalMessageId, ...scopeMeta },
                  { notifyAllRefresh: true }
                );
                continue;
              }
            }
            if (msgType === 'revoke' && extracted.revokedOriginalMessageId) {
              const updatedOrig = await updateMessageTemplateTextInWorkspace({
                messageId: extracted.revokedOriginalMessageId,
                body: 'This message was deleted',
              });
              if (updatedOrig) {
                broadcastToAgents(
                  'workspace:refresh',
                  { reason: 'message_revoked', waMessageId: extracted.revokedOriginalMessageId, ...scopeMeta },
                  { notifyAllRefresh: true }
                );
                continue;
              }
            }

            const mappedType =
              msgType === 'interactive' || msgType === 'edit' || msgType === 'revoke'
                ? 'text'
                : msgType === 'sticker'
                ? 'image'
                : msgType;
            const safeMsgType = (
              ['text', 'image', 'video', 'document', 'audio', 'interactive', 'template', 'call_permission', 'call_log'].includes(
                mappedType
              )
                ? mappedType
                : 'text'
            ) as Message['type'];

            // Only attach a reply quote when the customer actually swipe-replied to a specific message
            const contextObj = m.context as { id?: string; from?: string } | undefined;
            const explicitReplyWamid = typeof contextObj?.id === 'string' ? contextObj.id.trim() : '';
            const repliedTarget = explicitReplyWamid
              ? await findMessageByWaMessageId(explicitReplyWamid)
              : null;
            const replyToMessageId = explicitReplyWamid || undefined;
            const rawReplyBody = repliedTarget?.body ? repliedTarget.body.slice(0, 300) : undefined;
            const isPlaceholderReply =
              Boolean(rawReplyBody) &&
              rawReplyBody!.includes('Meta status webhook does not include message text');
            const replyToBody = isPlaceholderReply ? undefined : rawReplyBody;
            const replyToSender = replyToBody ? repliedTarget?.senderName || undefined : undefined;
            const finalInboundBody =
              msgType === 'edit' && !body.endsWith('(edited)') ? `${body} (edited)` : body;

            const saved = await recordInboundWebhookMessageInWorkspace({
              waMessageId,
              fromPhone: normalizedFrom,
              contactName,
              type: safeMsgType,
              body: finalInboundBody,
              mediaUrl,
              mediaName,
              timestamp: Date.now(),
              selectedOptionId,
              selectedOptionTitle,
              replyToMessageId,
              replyToBody,
              replyToSender,
              ...scopeMeta,
            });

            recordWebhookLiveEvent({
              kind: 'customer_response',
              direction: 'inbound',
              contactPhone: normalizedFrom,
              contactName: saved.conversation.contactName || contactName,
              messageType: msgType,
              body,
              source: 'Customer Response',
              waMessageId,
              status: 'received',
              ...(replyToMessageId ? { replyToMessageId } : {}),
              ...(replyToBody ? { replyToBody } : {}),
              ...(replyToSender ? { replyToSender } : {}),
              ...(selectedOptionTitle ? { buttonTitle: selectedOptionTitle } : {}),
              ...(selectedOptionId ? { buttonPayload: selectedOptionId } : {}),
              ...(targetPhoneNumberId ? { phoneNumberId: targetPhoneNumberId } : {}),
              timestamp: saved.message.timestamp,
            });

            if (isActivePhoneMatch) {
              broadcastToAgents(
                'webhook:message',
                {
                  conversationId: saved.conversation.id,
                  contactId: saved.conversation.contactId,
                  assignedAgentId: saved.conversation.assignedAgentId,
                  assignedAgentName: saved.conversation.assignedAgentName,
                  assignedTeam: saved.conversation.assignedTeam,
                  unreadCount: saved.conversation.unreadCount,
                  waMessageId,
                  fromPhone: normalizedFrom,
                  contactName: saved.conversation.contactName || contactName,
                  type: safeMsgType,
                  body,
                  mediaUrl,
                  mediaName,
                  selectedOptionId,
                  selectedOptionTitle,
                  replyToMessageId,
                  replyToBody,
                  replyToSender,
                  timestamp: saved.message.timestamp,
                  isSimulated,
                  ...scopeMeta,
                },
                { targetAgentUid: saved.conversation.assignedAgentId || null }
              );
              broadcastToAgents(
                'workspace:refresh',
                { reason: 'inbound_message', conversationId: saved.conversation.id, ...scopeMeta },
                { notifyAllRefresh: true }
              );
            }

            try {
              await evaluateIvrFlowForInbound({
                fromPhone: normalizedFrom,
                contactName,
                text: body,
                selectedOptionId,
                selectedOptionTitle,
                phoneNumberId: targetPhoneNumberId || undefined,
                whatsappAccountId: targetWaId,
                isActivePhoneMatch,
              });
            } catch (ivrErr) {
              const errMsg = ivrErr instanceof Error ? ivrErr.message : 'Auto-reply send failed';
              console.warn('IVR evaluation skipped/rejected by Meta:', errMsg);
              recordWebhookDiagnostic({
                method: 'POST',
                statusCode: 400,
                field: 'auto_reply',
                phoneNumberId: targetPhoneNumberId || undefined,
                signatureStatus: 'ERROR',
                summary: `Auto-reply failed for ${normalizedFrom}: ${errMsg.slice(0, 180)}`,
              });
            }
          }

          const statuses = Array.isArray(value.statuses)
            ? (value.statuses as Array<{
                id?: string;
                status?: string;
                recipient_id?: string;
                biz_opaque_callback_data?: string;
                pricing?: { category?: string };
                conversation?: { origin?: { type?: string } };
                errors?: Array<{
                  code?: number;
                  title?: string;
                  message?: string;
                  error_data?: { details?: string };
                }>;
              }>)
            : [];

          const activeConnectedAppNames =
            statuses.length > 0
              ? (await listConnectedApps())
                  .filter((a) => a.active !== false)
                  .map((a) => a.name.trim())
                  .filter(Boolean)
              : [];

          for (const st of statuses) {
            if (st.id && st.status) {
              const firstErr = st.errors?.[0];
              const errorMessage = firstErr
                ? `#${firstErr.code || ''} ${firstErr.title || firstErr.message || 'Delivery failed'}${
                    firstErr.error_data?.details ? ` — ${firstErr.error_data.details}` : ''
                  }`.trim()
                : undefined;

              const statusResult = await updateMessageStatusInWorkspace(
                st.id,
                st.status as Message['status'],
                errorMessage,
                {
                  recipientId: st.recipient_id,
                  pricingCategory: st.pricing?.category,
                  originType: st.conversation?.origin?.type,
                  bizOpaqueData: st.biz_opaque_callback_data,
                  connectedAppNames: activeConnectedAppNames,
                  ...scopeMeta,
                }
              );

              const updatedExistingLive = updateWebhookLiveEventStatus(st.id, st.status, errorMessage);

              if (statusResult?.created && statusResult.conversation) {
                const extConv = statusResult.conversation;
                const extMsg = statusResult.message;
                recordWebhookLiveEvent({
                  kind: 'outbound_message',
                  direction: 'outbound',
                  contactPhone: extConv.contactPhone,
                  contactName: extConv.contactName,
                  messageType: extMsg.type,
                  body: extMsg.body,
                  source: extMsg.senderName || 'External App / Device',
                  waMessageId: st.id,
                  status: st.status,
                  ...(errorMessage ? { errorMessage } : {}),
                  ...(targetPhoneNumberId ? { phoneNumberId: targetPhoneNumberId } : {}),
                  timestamp: extMsg.timestamp,
                });

                broadcastToAgents(
                  'webhook:bot_reply',
                  {
                    conversationId: extConv.id,
                    contactId: extConv.contactId,
                    assignedAgentId: extConv.assignedAgentId,
                    assignedAgentName: extConv.assignedAgentName,
                    assignedTeam: extConv.assignedTeam,
                    toPhone: extConv.contactPhone,
                    contactName: extConv.contactName,
                    waMessageId: st.id,
                    type: extMsg.type,
                    body: extMsg.body,
                    senderName: extMsg.senderName,
                    timestamp: extMsg.timestamp,
                    ...scopeMeta,
                  },
                  { targetAgentUid: extConv.assignedAgentId || null }
                );
              } else if (!updatedExistingLive && st.recipient_id) {
                const normRecip = st.recipient_id.startsWith('+') ? st.recipient_id : `+${st.recipient_id}`;
                recordWebhookLiveEvent({
                  kind: 'status_update',
                  direction: 'status',
                  contactPhone: normRecip,
                  contactName: statusResult?.conversation?.contactName || normRecip,
                  messageType: statusResult?.message?.type || 'status',
                  body: statusResult?.message?.body
                    ? `${st.status.toUpperCase()}: ${statusResult.message.body}`
                    : `Message delivery status: ${st.status}`,
                  source: 'Meta Delivery Status',
                  waMessageId: st.id,
                  status: st.status,
                  ...(errorMessage ? { errorMessage } : {}),
                  ...(targetPhoneNumberId ? { phoneNumberId: targetPhoneNumberId } : {}),
                });
              }

              if (isActivePhoneMatch) {
                const targetUid = st.recipient_id
                  ? await getAssignedAgentForPhone(st.recipient_id, scopeMeta)
                  : null;

                broadcastToAgents(
                  'webhook:status',
                  {
                    waMessageId: st.id,
                    status: st.status,
                    recipientId: st.recipient_id,
                    errorMessage,
                    timestamp: Date.now(),
                    ...scopeMeta,
                  },
                  { targetAgentUid: targetUid }
                );
                broadcastToAgents(
                  'workspace:refresh',
                  { reason: 'message_status', waMessageId: st.id, ...scopeMeta },
                  { notifyAllRefresh: true }
                );
              }
            }
          }
        }

        if (field === 'smb_message_echoes' || field === 'message_echoes') {
          const echoes = Array.isArray(value.message_echoes)
            ? (value.message_echoes as Array<Record<string, unknown>>)
            : [];
          for (const echo of echoes) {
            const toPhone = String(echo.to || '');
            if (!toPhone) continue;
            const waMessageId = String(echo.id || `wamid.echo.${Date.now()}`);
            const msgType = String(echo.type || 'text');
            const normalizedTo = toPhone.startsWith('+') ? toPhone : `+${toPhone}`;

            const extractedEcho = extractMetaMessageDetails(echo, {
              isEcho: true,
              targetPhoneNumberId,
              isSimulated,
            });
            let body = extractedEcho.body;
            let mediaUrl = extractedEcho.mediaUrl;
            let mediaName = extractedEcho.mediaName;
            const templateName = extractedEcho.templateName;
            let echoInteractive: Message['interactiveData'] | undefined;

            if (msgType === 'template' && echo.template && typeof echo.template === 'object') {
              const tplObj = echo.template as {
                name?: string;
                language?: { code?: string };
                components?: MetaTemplateComponentInput[];
              };
              if (tplObj.name) {
                const rendered = await renderWabaTemplateFromPayload({
                  templateName: tplObj.name,
                  languageCode: tplObj.language?.code,
                  components: tplObj.components,
                  fallbackTemplates: listWorkspaceTemplates(),
                });
                body = `[Template: ${rendered.templateName}]\n${rendered.renderedBody}`;
                if (!mediaUrl && rendered.headerMediaUrl) mediaUrl = rendered.headerMediaUrl;
                if (!mediaName && rendered.headerMediaName) mediaName = rendered.headerMediaName;
                if (rendered.buttons && rendered.buttons.length > 0) {
                  echoInteractive = { kind: 'button', buttons: rendered.buttons };
                }
              }
            }

            if (msgType === 'unsupported' && extractedEcho.unsupportedDetail) {
              recordWebhookDiagnostic({
                method: 'POST',
                statusCode: 200,
                field: 'smb_message_echoes.unsupported',
                phoneNumberId: targetPhoneNumberId || undefined,
                signatureStatus: 'VALID',
                summary: `Unsupported phone echo to ${normalizedTo}: ${extractedEcho.unsupportedDetail}`,
              });
            }

            if (msgType === 'edit' && extractedEcho.editedOriginalMessageId) {
              const editedText = body.endsWith('(edited)') ? body : `${body}\n(edited)`;
              const updatedOrig = await updateMessageTemplateTextInWorkspace({
                messageId: extractedEcho.editedOriginalMessageId,
                body: editedText,
                ...(mediaUrl ? { mediaUrl } : {}),
                ...(mediaName ? { mediaName } : {}),
              });
              if (updatedOrig) {
                broadcastToAgents(
                  'workspace:refresh',
                  { reason: 'echo_edited', waMessageId: extractedEcho.editedOriginalMessageId, ...scopeMeta },
                  { notifyAllRefresh: true }
                );
                continue;
              }
            }
            if (msgType === 'revoke' && extractedEcho.revokedOriginalMessageId) {
              const updatedOrig = await updateMessageTemplateTextInWorkspace({
                messageId: extractedEcho.revokedOriginalMessageId,
                body: 'This message was deleted',
              });
              if (updatedOrig) {
                broadcastToAgents(
                  'workspace:refresh',
                  { reason: 'echo_revoked', waMessageId: extractedEcho.revokedOriginalMessageId, ...scopeMeta },
                  { notifyAllRefresh: true }
                );
                continue;
              }
            }

            const mappedType =
              msgType === 'sticker'
                ? 'image'
                : msgType === 'edit' || msgType === 'revoke'
                ? 'text'
                : msgType;
            const safeMsgType = (
              ['text', 'image', 'video', 'document', 'audio', 'interactive', 'template', 'call_permission', 'call_log'].includes(
                mappedType
              )
                ? mappedType
                : 'text'
            ) as Message['type'];

            const savedEcho = await recordOutboundMessageInWorkspace({
              toPhone: normalizedTo,
              type: safeMsgType,
              body: body || `Sent ${safeMsgType}`,
              mediaUrl,
              mediaName,
              interactiveData: echoInteractive,
              waMessageId,
              status: 'sent',
              senderId: 'whatsapp_business_app',
              senderName: 'WhatsApp Business Phone',
              ...scopeMeta,
            });

            recordWebhookLiveEvent({
              kind: 'outbound_message',
              direction: 'outbound',
              contactPhone: normalizedTo,
              contactName: savedEcho.conversation.contactName || normalizedTo,
              messageType: safeMsgType,
              body: body || `Sent ${safeMsgType}`,
              source: 'WhatsApp Business Phone',
              waMessageId,
              status: 'sent',
              ...(templateName ? { templateName } : {}),
              ...(targetPhoneNumberId ? { phoneNumberId: targetPhoneNumberId } : {}),
              timestamp: savedEcho.message.timestamp,
            });

            if (isActivePhoneMatch) {
              const assignedUid =
                savedEcho.conversation.assignedAgentId || (await getAssignedAgentForPhone(normalizedTo, scopeMeta));
              broadcastToAgents(
                'webhook:bot_reply',
                {
                  conversationId: savedEcho.conversation.id,
                  contactId: savedEcho.conversation.contactId,
                  assignedAgentId: savedEcho.conversation.assignedAgentId,
                  assignedAgentName: savedEcho.conversation.assignedAgentName,
                  assignedTeam: savedEcho.conversation.assignedTeam,
                  toPhone: normalizedTo,
                  contactName: savedEcho.conversation.contactName,
                  waMessageId,
                  type: safeMsgType,
                  body: body || `Sent ${safeMsgType}`,
                  mediaUrl,
                  mediaName,
                  senderName: 'WhatsApp Business Phone',
                  timestamp: savedEcho.message.timestamp,
                  ...scopeMeta,
                },
                { targetAgentUid: assignedUid }
              );
              broadcastToAgents(
                'workspace:refresh',
                { reason: 'smb_message_echo', conversationId: savedEcho.conversation.id, ...scopeMeta },
                { notifyAllRefresh: true }
              );
            }
          }
        }

        if (field === 'calls') {
          const callContacts = Array.isArray(value.contacts)
            ? (value.contacts as Array<{ wa_id?: string; profile?: { name?: string } }>)
            : [];
          const callContactMap = new Map<string, string>();
          for (const c of callContacts) {
            if (c.wa_id) {
              callContactMap.set(c.wa_id, c.profile?.name || c.wa_id);
            }
          }

          const calls = Array.isArray(value.calls)
            ? (value.calls as Array<{
                id?: string;
                event?: string;
                direction?: string;
                from?: string;
                to?: string;
                caller_name?: string;
                session?: { sdp_type?: string; sdp?: string };
              }>)
            : [];

          for (const call of calls) {
            const callId = call.id || `wacid.${Date.now()}`;
            const rawFrom = String(call.from || '');
            const fromPhone = rawFrom
              ? rawFrom.startsWith('+')
                ? rawFrom
                : `+${rawFrom}`
              : '+919820144210';
            const callerName =
              callContactMap.get(rawFrom) ||
              callContactMap.get(rawFrom.replace(/^\+/, '')) ||
              call.caller_name ||
              fromPhone;

            const sdpType = String(call.session?.sdp_type || '').toLowerCase();
            const hasSdp = Boolean(call.session?.sdp && String(call.session.sdp).trim().length > 0);
            const ownerUid = activeCallAgentMap.get(callId) || null;

            if (!isActivePhoneMatch) {
              continue;
            }

            if (
              sdpType === 'answer' ||
              (call.event === 'connect' && call.direction === 'BUSINESS_INITIATED' && hasSdp)
            ) {
              broadcastToAgents(
                'webhook:call_answer',
                {
                  callId,
                  sdpAnswer: call.session?.sdp || '',
                  receivedAt: Date.now(),
                  ...scopeMeta,
                },
                { targetAgentUid: ownerUid, notifyAllRefresh: true }
              );
            } else if (call.event === 'connect' || (!call.event && hasSdp)) {
              const assignedUid = await getAssignedAgentForPhone(fromPhone, scopeMeta);
              broadcastToAgents(
                'webhook:call_offer',
                {
                  callId,
                  fromPhone,
                  fromName: callerName,
                  direction: call.direction === 'BUSINESS_INITIATED' ? 'outbound' : 'inbound',
                  sdpOffer: call.session?.sdp || '',
                  isSimulated,
                  receivedAt: Date.now(),
                  ...scopeMeta,
                },
                { targetAgentUid: assignedUid, notifyAllRefresh: true }
              );
            } else if (call.event === 'terminate') {
              activeCallAgentMap.delete(callId);
              broadcastToAgents(
                'webhook:call_terminate',
                {
                  callId,
                  fromPhone,
                  terminatedAt: Date.now(),
                  ...scopeMeta,
                },
                { targetAgentUid: ownerUid, notifyAllRefresh: true }
              );
            }
          }

          const callStatuses = Array.isArray(value.statuses)
            ? (value.statuses as Array<{
                id?: string;
                status?: string;
                recipient_id?: string;
                errors?: Array<{
                  code?: number;
                  title?: string;
                  message?: string;
                  error_data?: { details?: string };
                }>;
              }>)
            : [];

          for (const st of callStatuses) {
            if (!st.id || !st.status) continue;
            const upperStatus = String(st.status).toUpperCase();
            const firstErr = st.errors?.[0];
            const errorMessage = firstErr
              ? `#${firstErr.code || ''} ${firstErr.title || firstErr.message || 'Call failed'}${
                  firstErr.error_data?.details ? ` — ${firstErr.error_data.details}` : ''
                }`.trim()
              : undefined;
            const ownerUid = activeCallAgentMap.get(st.id) || null;

            if (isActivePhoneMatch) {
              broadcastToAgents(
                'webhook:call_status',
                {
                  callId: st.id,
                  status: upperStatus,
                  recipientId: st.recipient_id,
                  errorMessage,
                  timestamp: Date.now(),
                  ...scopeMeta,
                },
                { targetAgentUid: ownerUid, notifyAllRefresh: true }
              );
            }

            if (upperStatus === 'FAILED' || upperStatus === 'REJECTED' || upperStatus === 'TERMINATED') {
              activeCallAgentMap.delete(st.id);
            }
          }
        }
      }

      if (field === 'message_template_status_update') {
        const templateName = String(value.message_template_name || '').trim();
        const eventStatus = normalizeTemplateStatus(value.event);
        const reason =
          value.reason && String(value.reason) !== 'NONE'
            ? String(value.reason).slice(0, 200)
            : undefined;
        if (templateName) {
          broadcastToAgents('webhook:template_status', {
            metaTemplateId: value.message_template_id ? String(value.message_template_id) : undefined,
            name: templateName,
            language: value.message_template_language
              ? String(value.message_template_language)
              : undefined,
            status: eventStatus,
            rejectedReason: reason,
            timestamp: Date.now(),
          });
        }
      }

      if (field === 'message_template_quality_update') {
        const templateName = String(value.message_template_name || '').trim();
        const newQuality = String(value.new_quality_score || 'UNKNOWN').toUpperCase();
        if (templateName) {
          broadcastToAgents('webhook:template_quality', {
            metaTemplateId: value.message_template_id ? String(value.message_template_id) : undefined,
            name: templateName,
            qualityScore:
              newQuality === 'GREEN' || newQuality === 'YELLOW' || newQuality === 'RED'
                ? newQuality
                : 'UNKNOWN',
            timestamp: Date.now(),
          });
        }
      }
    }
  }
}

// ---------------------------------------------------------------------------
// 1. Official Meta Webhook Verification & Real-Time Event Receiver
// ---------------------------------------------------------------------------
const handleWebhookVerify = (req: Request, res: Response): void => {
  const mode = req.query['hub.mode'];
  const token = String(req.query['hub.verify_token'] || '');
  const challenge = req.query['hub.challenge'];

  if (mode === 'subscribe' && isValidWebhookVerifyToken(token)) {
    if (challenge !== 'voxcloud_self_probe') {
      recordWebhookDiagnostic({
        method: 'GET',
        statusCode: 200,
        field: 'verification',
        signatureStatus: 'VERIFY',
        summary: 'Meta webhook challenge verified successfully',
      });
    }
    res.type('text/plain').status(200).send(String(challenge || ''));
    return;
  }
  if (challenge !== 'voxcloud_self_probe') {
    recordWebhookDiagnostic({
      method: 'GET',
      statusCode: 403,
      field: 'verification',
      signatureStatus: 'INVALID',
      summary: 'Webhook verify token mismatch',
    });
  }
  res.status(403).json({ error: 'Webhook verify token mismatch' });
};

const handleWebhookReceive = async (req: RawBodyRequest, res: Response): Promise<void> => {
  const sigHeader = req.headers['x-hub-signature-256'] as string | undefined;
  const sha1Header = req.headers['x-hub-signature'] as string | undefined;
  const rawBody = req.rawBody || Buffer.from(JSON.stringify(req.body || {}));
  const cfg = getMetaConfig();

  if (!verifyMetaSignature(rawBody, sigHeader)) {
    recordWebhookDiagnostic({
      method: 'POST',
      statusCode: 401,
      field: 'unknown',
      signatureStatus: 'INVALID',
      summary: 'Rejected payload: X-Hub-Signature-256 mismatch (check App Secret)',
    });
    res.status(401).json({ error: 'Invalid X-Hub-Signature-256 signature' });
    return;
  }

  const bodyObj = (req.body || {}) as {
    entry?: Array<{ changes?: Array<{ field?: string; value?: Record<string, unknown> }> }>;
  };
  const firstChange = bodyObj.entry?.[0]?.changes?.[0];
  const firstField = firstChange?.field || 'unknown';
  const firstValue = (firstChange?.value || {}) as {
    metadata?: { phone_number_id?: string };
    calls?: Array<{ event?: string }>;
    messages?: Array<unknown>;
    statuses?: Array<unknown>;
  };
  const firstPhoneNumberId = String(firstValue.metadata?.phone_number_id || '').trim();
  const activePhoneNumberId = getActivePhoneNumberId();
  const matchedAcct = firstPhoneNumberId
    ? findWhatsAppAccountByPhoneNumberId(firstPhoneNumberId)
    : undefined;
  const effectiveAppSecret = (matchedAcct?.appSecret || cfg.appSecret || '').trim() || undefined;
  const callsArr = firstValue.calls;
  const msgsArr = firstValue.messages;
  const statusesArr = firstValue.statuses;

  const phoneTag = firstPhoneNumberId
    ? activePhoneNumberId
      ? firstPhoneNumberId === activePhoneNumberId
        ? ` · Phone ID: ${firstPhoneNumberId} (Active Match)`
        : ` · Phone ID: ${firstPhoneNumberId} (Active: ${activePhoneNumberId})`
      : ` · Phone ID: ${firstPhoneNumberId}`
    : '';

  const summary =
    firstField === 'calls'
      ? `Received Meta call event (${callsArr?.[0]?.event || 'signal'})${phoneTag} · Connected agents: ${wss.clients.size}`
      : firstField === 'messages'
      ? `Received Meta messages webhook (${msgsArr?.length || 0} msg, ${statusesArr?.length || 0} status)${phoneTag} · Connected agents: ${wss.clients.size}`
      : `Received Meta webhook (${firstField})${phoneTag}`;

  recordWebhookDiagnostic({
    method: 'POST',
    statusCode: 200,
    field: firstField,
    phoneNumberId: firstPhoneNumberId || undefined,
    signatureStatus: effectiveAppSecret ? 'VALID' : 'NOT_CONFIGURED',
    summary,
  });

  // Forward to all connected apps AND process workspace in parallel BEFORE sending 200 OK
  // (capped at 4.8s so Cloud Run keeps full CPU during dispatch while Meta always gets a fast 200 OK).
  const workPromise = Promise.allSettled([
    dispatchWebhookToConnectedApps(firstField, req.body, {
      phoneNumberId: firstPhoneNumberId || undefined,
      rawBody,
      originalSignature: sigHeader,
      originalSha1Signature: sha1Header,
      fallbackAppSecret: effectiveAppSecret,
    }).catch((err) => {
      console.error('Webhook Hub dispatch failure:', err);
    }),
    processMetaWebhookPayload(req.body as Record<string, unknown>, false).catch((err) => {
      console.error('Webhook processing failure:', err);
    }),
  ]);

  let ackTimer: ReturnType<typeof setTimeout> | null = null;
  await Promise.race([
    workPromise,
    new Promise<void>((resolve) => {
      ackTimer = setTimeout(resolve, 4800);
    }),
  ]);
  if (ackTimer) clearTimeout(ackTimer);

  if (!res.headersSent) {
    res.status(200).json({ status: 'EVENT_RECEIVED' });
  }
  await workPromise;
};

// Mount on all standard webhook paths so any Meta Callback URL configuration works
app.get(['/webhook', '/api/webhook', '/api/webhooks/whatsapp'], handleWebhookVerify);
app.post(['/webhook', '/api/webhook', '/api/webhooks/whatsapp'], (req, res) => {
  void handleWebhookReceive(req as RawBodyRequest, res);
});

// Webhook Hub Multi-App Dispatcher APIs (Admin Only)
app.get('/api/hub/apps', requireFirebaseAuth, async (req: Request, res: Response) => {
  if (!isWorkspaceAdmin(req)) {
    res.status(403).json({ error: 'Only workspace admins can access Webhook Hub endpoints.' });
    return;
  }
  const forceFresh = req.query.fresh === '1';
  const apps = await listConnectedApps(forceFresh);
  res.json({ ok: true, apps });
});

app.post('/api/hub/apps', requireFirebaseAuth, async (req: Request, res: Response) => {
  if (!isWorkspaceAdmin(req)) {
    res.status(403).json({ error: 'Only workspace admins can add Webhook Hub endpoints.' });
    return;
  }
  const { name, webhookUrl, secretToken, eventFilter, active } = req.body || {};
  if (!name || !webhookUrl) {
    res.status(400).json({ error: 'Name and webhookUrl are required' });
    return;
  }
  try {
    const result = await addConnectedApp({ name, webhookUrl, secretToken, eventFilter, active });
    if (!result.persistedToRtdb) {
      console.warn('Webhook Hub app saved locally, but failed to persist to Firebase Realtime Database.');
    }
    res.json({ ok: true, app: result.app, persistedToRtdb: result.persistedToRtdb });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Invalid webhook endpoint configuration',
    });
  }
});

app.put('/api/hub/apps/:id', requireFirebaseAuth, async (req: Request, res: Response) => {
  if (!isWorkspaceAdmin(req)) {
    res.status(403).json({ error: 'Only workspace admins can update Webhook Hub endpoints.' });
    return;
  }
  try {
    const updated = await updateConnectedApp(req.params.id, req.body || {});
    if (!updated) {
      res.status(404).json({ error: 'Connected app not found' });
      return;
    }
    if (!updated.persistedToRtdb) {
      console.warn('Webhook Hub app updated locally, but failed to persist to Firebase Realtime Database.');
    }
    res.json({ ok: true, app: updated.app, persistedToRtdb: updated.persistedToRtdb });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Invalid webhook endpoint update',
    });
  }
});

app.delete('/api/hub/apps/:id', requireFirebaseAuth, async (req: Request, res: Response) => {
  if (!isWorkspaceAdmin(req)) {
    res.status(403).json({ error: 'Only workspace admins can delete Webhook Hub endpoints.' });
    return;
  }
  const result = await deleteConnectedApp(req.params.id);
  if (!result.deleted) {
    res.status(404).json({ error: 'Connected app not found' });
    return;
  }
  res.json({ ok: true, persistedToRtdb: result.persistedToRtdb });
});

app.post('/api/hub/apps/:id/test', requireFirebaseAuth, async (req: Request, res: Response) => {
  if (!isWorkspaceAdmin(req)) {
    res.status(403).json({ error: 'Only workspace admins can test Webhook Hub endpoints.' });
    return;
  }
  const cfg = getMetaConfig();
  const log = await testConnectedAppWebhook(req.params.id, {
    fallbackAppSecret: cfg.appSecret || undefined,
    activePhoneNumberId: getActivePhoneNumberId() || undefined,
  });
  if (!log) {
    res.status(404).json({ error: 'Connected app not found' });
    return;
  }
  res.json({ ok: true, log });
});

app.get('/api/hub/logs', requireFirebaseAuth, async (req: Request, res: Response) => {
  if (!isWorkspaceAdmin(req)) {
    res.status(403).json({ error: 'Only workspace admins can view Webhook Hub logs.' });
    return;
  }
  const forceFresh = req.query.fresh === '1';
  const logs = await listWebhookDispatchLogs(forceFresh);
  res.json({ ok: true, logs });
});

app.get('/api/hub/events', requireFirebaseAuth, async (req: Request, res: Response) => {
  if (!isWorkspaceAdmin(req)) {
    res.status(403).json({ error: 'Only workspace admins can view live Webhook Hub activity.' });
    return;
  }
  const forceFresh = req.query.fresh === '1';
  const events = await listWebhookLiveEvents(forceFresh);
  res.json({ ok: true, events });
});

// Connected External App Send & Sync Relay:
// External apps (e.g. OMS / ERP) can send templates or messages via this endpoint using their
// Connected App Secret (X-Hub-Secret or Authorization: Bearer <secret>) so exact message/template
// text appears live in every VoxCloud inbox AND customer replies link directly to it.
app.post('/api/hub/send', async (req: Request, res: Response) => {
  try {
    const headerSecret = String(req.headers['x-hub-secret'] || '').trim();
    const authHeader = String(req.headers.authorization || '').trim();
    const bearerSecret = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const connectedApp =
      (headerSecret ? await findConnectedAppBySecret(headerSecret) : null) ||
      (bearerSecret ? await findConnectedAppBySecret(bearerSecret) : null);

    let senderId = '';
    let senderName = '';
    if (connectedApp) {
      senderId = `app_${connectedApp.id}`;
      senderName = `${connectedApp.name} (App)`;
    } else if (bearerSecret) {
      const verified = await verifyWorkspaceAuthToken(bearerSecret);
      if (verified?.isAdmin) {
        senderId = verified.uid;
        senderName = verified.name || verified.email || 'Admin API';
      }
    }

    if (!senderId) {
      res.status(401).json({
        ok: false,
        error: 'Unauthorized. Pass X-Hub-Secret matching an active Webhook Hub app secret.',
      });
      return;
    }

    const payload = (req.body || {}) as Parameters<typeof sendWhatsAppGraphMessage>[0] & {
      contactName?: string;
      conversationId?: string;
    };
    if (!payload.to || !payload.type) {
      res.status(400).json({ ok: false, error: 'Missing required fields: to and type' });
      return;
    }

    const result = await sendWhatsAppGraphMessage(payload);
    let bodyText = (payload.body && String(payload.body).trim()) || '';
    let resolvedMediaUrl = payload.mediaUrl;
    let resolvedMediaName = payload.mediaName;
    let resolvedInteractive = payload.interactive as Message['interactiveData'];

    if (!bodyText && payload.templateName) {
      const rendered = await renderWabaTemplateFromPayload({
        templateName: payload.templateName,
        languageCode: payload.templateLanguage,
        templateVariables: payload.templateVariables,
        fallbackTemplates: listWorkspaceTemplates(),
      });
      bodyText = `[Template: ${rendered.templateName}]\n${rendered.renderedBody}`;
      if (!resolvedMediaUrl && rendered.headerMediaUrl) resolvedMediaUrl = rendered.headerMediaUrl;
      if (!resolvedMediaName && rendered.headerMediaName) resolvedMediaName = rendered.headerMediaName;
      if (!resolvedInteractive && rendered.buttons && rendered.buttons.length > 0) {
        resolvedInteractive = { kind: 'button', buttons: rendered.buttons };
      }
    }
    if (!bodyText) {
      bodyText = payload.type;
    }

    const saved = await recordOutboundMessageInWorkspace({
      toPhone: payload.to,
      contactName: payload.contactName,
      conversationId: payload.conversationId,
      type: payload.type as Message['type'],
      body: bodyText,
      mediaUrl: resolvedMediaUrl,
      mediaName: resolvedMediaName,
      interactiveData: resolvedInteractive,
      waMessageId: result.waMessageId,
      status: 'sent',
      senderId,
      senderName,
    });

    recordWebhookLiveEvent({
      kind: 'outbound_message',
      direction: 'outbound',
      contactPhone: saved.conversation.contactPhone,
      contactName: saved.conversation.contactName,
      messageType: payload.type,
      body: bodyText,
      source: senderName,
      waMessageId: result.waMessageId,
      status: 'sent',
      ...(payload.templateName ? { templateName: payload.templateName } : {}),
      timestamp: saved.message.timestamp,
    });

    broadcastToAgents(
      'webhook:bot_reply',
      {
        conversationId: saved.conversation.id,
        contactId: saved.conversation.contactId,
        assignedAgentId: saved.conversation.assignedAgentId,
        assignedAgentName: saved.conversation.assignedAgentName,
        assignedTeam: saved.conversation.assignedTeam,
        toPhone: saved.conversation.contactPhone,
        contactName: saved.conversation.contactName,
        waMessageId: result.waMessageId,
        type: payload.type,
        body: bodyText,
        senderName,
        timestamp: saved.message.timestamp,
      },
      { targetAgentUid: saved.conversation.assignedAgentId || null }
    );
    broadcastToAgents(
      'workspace:refresh',
      { reason: 'hub_app_send', conversationId: saved.conversation.id },
      { notifyAllRefresh: true }
    );

    res.json({ ok: true, ...result, conversationId: saved.conversation.id, messageId: saved.message.id });
  } catch (err) {
    res.status(400).json({
      ok: false,
      error: err instanceof Error ? err.message : 'Hub WhatsApp send failed',
    });
  }
});

// Connected External App Outbound Log Endpoint:
// If an external app (e.g. OMS / ERP) sends directly to Meta Graph API and wants its exact
// message/template text to replace the status-only placeholder in VoxCloud, it can POST
// { to, body, templateName, waMessageId, type, contactName } here with X-Hub-Secret.
app.post('/api/hub/log-outbound', async (req: Request, res: Response) => {
  try {
    const headerSecret = String(req.headers['x-hub-secret'] || '').trim();
    const authHeader = String(req.headers.authorization || '').trim();
    const bearerSecret = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const connectedApp =
      (headerSecret ? await findConnectedAppBySecret(headerSecret) : null) ||
      (bearerSecret ? await findConnectedAppBySecret(bearerSecret) : null);

    let senderId = '';
    let senderName = '';
    if (connectedApp) {
      senderId = `app_${connectedApp.id}`;
      senderName = `${connectedApp.name} (App)`;
    } else if (bearerSecret) {
      const verified = await verifyWorkspaceAuthToken(bearerSecret);
      if (verified?.isAdmin) {
        senderId = verified.uid;
        senderName = verified.name || verified.email || 'Admin API';
      }
    }

    if (!senderId) {
      res.status(401).json({
        ok: false,
        error: 'Unauthorized. Pass X-Hub-Secret matching an active Webhook Hub app secret.',
      });
      return;
    }

    const payload = (req.body || {}) as {
      to?: string;
      body?: string;
      templateName?: string;
      templateLanguage?: string;
      templateVariables?: string[];
      components?: MetaTemplateComponentInput[];
      template?: {
        name?: string;
        language?: { code?: string };
        components?: MetaTemplateComponentInput[];
      };
      waMessageId?: string;
      type?: Message['type'];
      contactName?: string;
      conversationId?: string;
      mediaUrl?: string;
      mediaName?: string;
      senderName?: string;
      status?: Message['status'];
    };

    if (!payload.to) {
      res.status(400).json({ ok: false, error: 'Missing required field: to' });
      return;
    }

    const effectiveTemplateName = String(payload.templateName || payload.template?.name || '').trim();
    const resolvedType = (
      ['text', 'image', 'video', 'document', 'audio', 'interactive', 'template', 'call_permission', 'call_log'].includes(
        String(payload.type || '')
      )
        ? payload.type
        : effectiveTemplateName
        ? 'template'
        : 'text'
    ) as Message['type'];

    let bodyText = (payload.body && String(payload.body).trim()) || '';
    let resolvedMediaUrl = payload.mediaUrl;
    let resolvedMediaName = payload.mediaName;
    let resolvedInteractive: Message['interactiveData'] | undefined;

    if (!bodyText && effectiveTemplateName) {
      const rendered = await renderWabaTemplateFromPayload({
        templateName: effectiveTemplateName,
        languageCode: payload.templateLanguage || payload.template?.language?.code,
        components: payload.components || payload.template?.components,
        templateVariables: payload.templateVariables,
        fallbackTemplates: listWorkspaceTemplates(),
      });
      bodyText = `[Template: ${rendered.templateName}]\n${rendered.renderedBody}`;
      if (!resolvedMediaUrl && rendered.headerMediaUrl) resolvedMediaUrl = rendered.headerMediaUrl;
      if (!resolvedMediaName && rendered.headerMediaName) resolvedMediaName = rendered.headerMediaName;
      if (rendered.buttons && rendered.buttons.length > 0) {
        resolvedInteractive = { kind: 'button', buttons: rendered.buttons };
      }
    }

    if (!bodyText) {
      res.status(400).json({ ok: false, error: 'Missing required field: body or templateName' });
      return;
    }

    const finalSenderName = payload.senderName?.trim() || senderName;
    const saved = await recordOutboundMessageInWorkspace({
      toPhone: payload.to,
      contactName: payload.contactName,
      conversationId: payload.conversationId,
      type: resolvedType,
      body: bodyText,
      mediaUrl: resolvedMediaUrl,
      mediaName: resolvedMediaName,
      interactiveData: resolvedInteractive,
      waMessageId: payload.waMessageId,
      status: payload.status || 'sent',
      senderId,
      senderName: finalSenderName,
    });

    recordWebhookLiveEvent({
      kind: 'outbound_message',
      direction: 'outbound',
      contactPhone: saved.conversation.contactPhone,
      contactName: saved.conversation.contactName,
      messageType: resolvedType,
      body: bodyText,
      source: finalSenderName,
      waMessageId: payload.waMessageId,
      status: saved.message.status || 'sent',
      ...(payload.templateName ? { templateName: payload.templateName } : {}),
      timestamp: saved.message.timestamp,
    });

    broadcastToAgents(
      'webhook:bot_reply',
      {
        conversationId: saved.conversation.id,
        contactId: saved.conversation.contactId,
        assignedAgentId: saved.conversation.assignedAgentId,
        assignedAgentName: saved.conversation.assignedAgentName,
        assignedTeam: saved.conversation.assignedTeam,
        toPhone: saved.conversation.contactPhone,
        contactName: saved.conversation.contactName,
        waMessageId: payload.waMessageId,
        type: resolvedType,
        body: bodyText,
        mediaUrl: payload.mediaUrl,
        mediaName: payload.mediaName,
        senderName: finalSenderName,
        timestamp: saved.message.timestamp,
      },
      { targetAgentUid: saved.conversation.assignedAgentId || null }
    );
    broadcastToAgents(
      'workspace:refresh',
      { reason: 'hub_app_log_outbound', conversationId: saved.conversation.id },
      { notifyAllRefresh: true }
    );

    res.json({ ok: true, conversationId: saved.conversation.id, messageId: saved.message.id });
  } catch (err) {
    res.status(400).json({
      ok: false,
      error: err instanceof Error ? err.message : 'Hub outbound log failed',
    });
  }
});

// Drop-In Transparent Meta Graph API Outbound Proxy for Connected Apps (e.g. OMS / Shopify):
// External apps simply replace "https://graph.facebook.com" with
// "https://<your-voxcloud-domain>/api/hub/proxy/<app-name>" — zero code rewrite needed.
// VoxCloud forwards the exact standard Meta payload to graph.facebook.com, returns Meta's exact
// response, AND renders the full approved template message + variables into Shared Inbox live.
const handleMetaOutboundProxy = async (
  req: Request,
  res: Response,
  options?: { allowUnmatchedAppWithCallerToken?: boolean }
): Promise<void> => {
  try {
    const appKey = String(req.params.appKey || '').trim();
    const version = String(req.params.version || getMetaConfig().graphApiVersion || 'v21.0').trim();
    const phoneNumberId = String(req.params.phoneNumberId || '').trim();

    if (!/^v\d{1,2}\.\d{1,2}$/.test(version)) {
      res.status(400).json({ error: { message: 'Invalid Meta Graph API version segment.' } });
      return;
    }
    if (!/^\d{5,30}$/.test(phoneNumberId)) {
      res.status(400).json({ error: { message: 'Invalid WhatsApp phoneNumberId segment.' } });
      return;
    }

    const connectedApp = appKey ? await findConnectedAppByKey(appKey) : null;
    if (!connectedApp && !options?.allowUnmatchedAppWithCallerToken) {
      res.status(404).json({
        error: {
          message: `Connected app "${appKey}" not found or inactive in VoxCloud Webhook Hub.`,
        },
      });
      return;
    }

    const authHeader = String(req.headers.authorization || '').trim();
    const callerBearer = authHeader.toLowerCase().startsWith('bearer ')
      ? authHeader.slice(7).trim()
      : '';
    const queryAccessToken =
      typeof req.query.access_token === 'string' ? req.query.access_token.trim() : '';
    const hubSecretHeader = String(req.headers['x-hub-secret'] || '').trim();

    let upstreamToken = callerBearer || queryAccessToken;
    if (!upstreamToken && hubSecretHeader) {
      const secretApp = await findConnectedAppBySecret(hubSecretHeader);
      if (secretApp && (!connectedApp || secretApp.id === connectedApp.id)) {
        const matchedAccount = findWhatsAppAccountByPhoneNumberId(phoneNumberId);
        const cfg = getMetaConfig();
        upstreamToken =
          (matchedAccount ? getRevealableAccountCredentials(matchedAccount.id)?.accessToken : '') ||
          cfg.accessToken ||
          '';
      }
    }

    if (!upstreamToken) {
      res.status(401).json({
        error: {
          message:
            'Missing Authorization: Bearer <Meta Access Token> header (or matching X-Hub-Secret).',
        },
      });
      return;
    }

    const outboundPayload = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<
      string,
      unknown
    >;

    const targetUrl = `https://graph.facebook.com/${version}/${phoneNumberId}/messages`;
    const metaResp = await fetch(targetUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${upstreamToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(outboundPayload),
    });

    const rawText = await metaResp.text();
    let parsedResp: Record<string, unknown> | null = null;
    try {
      parsedResp = JSON.parse(rawText) as Record<string, unknown>;
    } catch {
      parsedResp = null;
    }

    if (metaResp.ok) {
      const waMessages = Array.isArray(parsedResp?.messages)
        ? (parsedResp!.messages as Array<{ id?: string }>)
        : [];
      const waMessageId = String(waMessages[0]?.id || '').trim() || undefined;
      const toPhone = String(outboundPayload.to || '').trim();
      const rawType = String(
        outboundPayload.type ||
          (outboundPayload.template
            ? 'template'
            : outboundPayload.interactive
            ? 'interactive'
            : outboundPayload.image
            ? 'image'
            : outboundPayload.video
            ? 'video'
            : outboundPayload.document
            ? 'document'
            : outboundPayload.audio
            ? 'audio'
            : outboundPayload.text
            ? 'text'
            : '')
      ).toLowerCase();

      if (toPhone) {
        let msgType: Message['type'] = 'text';
        let bodyText = '';
        let mediaUrl: string | undefined;
        let mediaName: string | undefined;
        let interactiveData: Message['interactiveData'] | undefined;
        let templateNameForEvent: string | undefined;

        if (rawType === 'template' && outboundPayload.template && typeof outboundPayload.template === 'object') {
          msgType = 'template';
          const tplObj = outboundPayload.template as {
            name?: string;
            language?: { code?: string };
            components?: MetaTemplateComponentInput[];
          };
          const tplName = String(tplObj.name || '').trim();
          templateNameForEvent = tplName || undefined;
          const rendered = await renderWabaTemplateFromPayload({
            templateName: tplName,
            languageCode: tplObj.language?.code,
            components: tplObj.components,
            fallbackTemplates: listWorkspaceTemplates(),
          });
          bodyText = `[Template: ${rendered.templateName}]\n${rendered.renderedBody}`;
          if (rendered.headerMediaUrl) mediaUrl = rendered.headerMediaUrl;
          if (rendered.headerMediaName) mediaName = rendered.headerMediaName;
          if (rendered.buttons && rendered.buttons.length > 0) {
            interactiveData = { kind: 'button', buttons: rendered.buttons };
          }
        } else if (rawType === 'text' && outboundPayload.text && typeof outboundPayload.text === 'object') {
          msgType = 'text';
          bodyText = String((outboundPayload.text as { body?: string }).body || '').trim();
        } else if (
          (rawType === 'image' || rawType === 'video' || rawType === 'document' || rawType === 'audio') &&
          outboundPayload[rawType] &&
          typeof outboundPayload[rawType] === 'object'
        ) {
          msgType = rawType as Message['type'];
          const mediaObj = outboundPayload[rawType] as {
            link?: string;
            caption?: string;
            filename?: string;
          };
          mediaUrl = mediaObj.link;
          mediaName = mediaObj.filename;
          bodyText = String(mediaObj.caption || mediaObj.filename || `[${rawType}]`).trim();
        } else if (rawType === 'interactive' && outboundPayload.interactive && typeof outboundPayload.interactive === 'object') {
          msgType = 'interactive';
          const inter = outboundPayload.interactive as {
            body?: { text?: string };
            header?: { text?: string };
            action?: {
              buttons?: Array<{ reply?: { id?: string; title?: string } }>;
            };
          };
          bodyText = [inter.header?.text, inter.body?.text].filter(Boolean).join('\n\n') || 'Interactive message';
          const btns = (inter.action?.buttons || [])
            .map((b, idx) => ({
              id: b.reply?.id || `btn_${idx}`,
              title: b.reply?.title || 'Option',
            }))
            .filter((b) => b.title);
          if (btns.length > 0) interactiveData = { kind: 'button', buttons: btns };
        } else {
          bodyText = String(outboundPayload.body || rawType || 'WhatsApp message').trim();
        }

        const matchedAccount = findWhatsAppAccountByPhoneNumberId(phoneNumberId);
        const appDisplayName = connectedApp?.name || String(req.headers['x-app-name'] || req.query.app || 'External App').trim().slice(0, 80) || 'External App';
        const senderId = connectedApp ? `app_${connectedApp.id}` : 'external_app';
        const senderName = `${appDisplayName} (App)`;

        const saved = await recordOutboundMessageInWorkspace({
          toPhone,
          type: msgType,
          body: bodyText || 'WhatsApp message',
          mediaUrl,
          mediaName,
          interactiveData,
          waMessageId,
          status: 'sent',
          senderId,
          senderName,
          whatsappAccountId: matchedAccount?.id,
          phoneNumberId,
        });

        recordWebhookLiveEvent({
          kind: 'outbound_message',
          direction: 'outbound',
          contactPhone: saved.conversation.contactPhone,
          contactName: saved.conversation.contactName,
          messageType: msgType,
          body: bodyText || 'WhatsApp message',
          source: senderName,
          waMessageId,
          status: 'sent',
          ...(templateNameForEvent ? { templateName: templateNameForEvent } : {}),
          timestamp: saved.message.timestamp,
        });

        broadcastToAgents(
          'webhook:bot_reply',
          {
            conversationId: saved.conversation.id,
            contactId: saved.conversation.contactId,
            assignedAgentId: saved.conversation.assignedAgentId,
            assignedAgentName: saved.conversation.assignedAgentName,
            assignedTeam: saved.conversation.assignedTeam,
            toPhone: saved.conversation.contactPhone,
            contactName: saved.conversation.contactName,
            waMessageId,
            type: msgType,
            body: bodyText || 'WhatsApp message',
            mediaUrl,
            mediaName,
            senderName,
            timestamp: saved.message.timestamp,
          },
          { targetAgentUid: saved.conversation.assignedAgentId || null }
        );
        broadcastToAgents(
          'workspace:refresh',
          { reason: 'hub_proxy_outbound', conversationId: saved.conversation.id },
          { notifyAllRefresh: true }
        );
      }
    }

    res.status(metaResp.status);
    if (parsedResp) {
      res.json(parsedResp);
    } else {
      res.type(metaResp.headers.get('content-type') || 'text/plain').send(rawText);
    }
  } catch (err) {
    res.status(502).json({
      error: {
        message: err instanceof Error ? err.message : 'Meta Graph API proxy request failed',
      },
    });
  }
};

app.post('/api/hub/proxy/:appKey/:version/:phoneNumberId/messages', (req, res) => {
  void handleMetaOutboundProxy(req, res);
});
app.post('/api/hub/proxy/:appKey/:phoneNumberId/messages', (req, res) => {
  void handleMetaOutboundProxy(req, res);
});

// Universal Meta Graph API Proxy (supports /api/meta-proxy/... AND direct drop-in /:version/:phoneNumberId/messages)
const handleUniversalMetaProxy = async (req: Request, res: Response): Promise<void> => {
  const hint = String(req.query.app || req.headers['x-app-name'] || '').trim();
  if (hint) {
    req.params.appKey = hint;
  } else {
    const apps = (await listConnectedApps()).filter((a) => a.active !== false);
    if (apps[0]) {
      req.params.appKey = apps[0].id;
    }
  }
  await handleMetaOutboundProxy(req, res, { allowUnmatchedAppWithCallerToken: true });
};
app.post('/api/meta-proxy/:version/:phoneNumberId/messages', (req, res) => {
  void handleUniversalMetaProxy(req, res);
});
app.post('/api/meta-proxy/:phoneNumberId/messages', (req, res) => {
  void handleUniversalMetaProxy(req, res);
});
app.post('/:version/:phoneNumberId/messages', (req, res, next) => {
  const ver = String(req.params.version || '');
  const pn = String(req.params.phoneNumberId || '');
  if (!/^v\d{1,2}\.\d{1,2}$/.test(ver) || !/^\d{5,30}$/.test(pn)) {
    next();
    return;
  }
  void handleUniversalMetaProxy(req, res);
});

// Allow authenticated admins to attach/upgrade a full approved template body on an existing external status-only bubble
app.patch('/api/workspace/messages/:messageId/template', requireFirebaseAuth, async (req: Request, res: Response) => {
  try {
    if (!req.user?.isAdmin) {
      res.status(403).json({ ok: false, error: 'Only workspace admins can attach template text.' });
      return;
    }
    const messageId = String(req.params.messageId || '').trim();
    const { templateName, languageCode, templateVariables } = (req.body || {}) as {
      templateName?: string;
      languageCode?: string;
      templateVariables?: string[];
    };
    if (!messageId || !templateName) {
      res.status(400).json({ ok: false, error: 'Missing messageId or templateName' });
      return;
    }
    const rendered = await renderWabaTemplateFromPayload({
      templateName: String(templateName).trim(),
      languageCode,
      templateVariables: Array.isArray(templateVariables) ? templateVariables : undefined,
      fallbackTemplates: listWorkspaceTemplates(),
    });
    const fullBody = `[Template: ${rendered.templateName}]\n${rendered.renderedBody}`;
    const updated = await updateMessageTemplateTextInWorkspace({
      messageId,
      body: fullBody,
      type: 'template',
      mediaUrl: rendered.headerMediaUrl,
      mediaName: rendered.headerMediaName,
      interactiveData:
        rendered.buttons && rendered.buttons.length > 0
          ? { kind: 'button', buttons: rendered.buttons }
          : undefined,
    });
    if (!updated) {
      res.status(404).json({ ok: false, error: 'Message not found' });
      return;
    }
    broadcastToAgents(
      'workspace:refresh',
      { reason: 'template_attached', conversationId: updated.conversation?.id },
      { notifyAllRefresh: true }
    );
    res.json({ ok: true, message: updated.message });
  } catch (err) {
    res.status(400).json({
      ok: false,
      error: err instanceof Error ? err.message : 'Unable to attach template text',
    });
  }
});

async function probePublicWebhookReachability(baseUrl: string): Promise<{
  reachable: boolean;
  blockedByAuthProxy: boolean;
  httpStatus: number;
  detail: string;
  fix?: string;
}> {
  const cfg = getMetaConfig();
  const cleanBase = baseUrl.replace(/\/$/, '');
  const probeUrl = `${cleanBase}/webhook?hub.mode=subscribe&hub.verify_token=${encodeURIComponent(
    cfg.webhookVerifyToken
  )}&hub.challenge=voxcloud_self_probe`;

  const isAiStudioDevHost = /^https?:\/\/ais-dev-/i.test(cleanBase);

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4500);
    const resp = await fetch(probeUrl, {
      method: 'GET',
      redirect: 'manual',
      signal: controller.signal,
    });
    clearTimeout(timer);
    const location = resp.headers.get('location') || '';
    const text = await resp.text().catch(() => '');

    if (resp.status === 200 && text.trim() === 'voxcloud_self_probe') {
      return {
        reachable: true,
        blockedByAuthProxy: false,
        httpStatus: 200,
        detail: `Public webhook ${cleanBase}/webhook responded HTTP 200 to unauthenticated verification probe — Meta CAN reach this server!`,
      };
    }

    if (
      resp.status === 302 ||
      resp.status === 301 ||
      resp.status === 401 ||
      resp.status === 403 ||
      location.includes('__cookie_check') ||
      location.includes('accounts.google.com') ||
      isAiStudioDevHost
    ) {
      return {
        reachable: false,
        blockedByAuthProxy: true,
        httpStatus: resp.status,
        detail: `Unauthenticated requests to ${cleanBase}/webhook are blocked by the hosting login wall (HTTP ${resp.status}${
          location ? ` → ${location.slice(0, 60)}` : ''
        }). Meta's webhook servers cannot log in with a Google cookie, so Meta CANNOT verify or deliver incoming messages/calls to this preview URL.`,
        fix: 'Click "Deploy to Cloud Run" (or host on Railway/Render) to get a public URL without a login wall, then paste <your-public-url>/webhook into Meta Developer Portal → WhatsApp → Configuration.',
      };
    }

    return {
      reachable: false,
      blockedByAuthProxy: false,
      httpStatus: resp.status,
      detail: `Public webhook probe returned HTTP ${resp.status}: ${text.slice(0, 120) || 'Unexpected response'}`,
      fix: 'Ensure your public server URL routes GET/POST /webhook directly to Express without authentication redirects.',
    };
  } catch (err) {
    return {
      reachable: false,
      blockedByAuthProxy: isAiStudioDevHost,
      httpStatus: 0,
      detail: `Unable to reach ${cleanBase}/webhook publicly (${
        err instanceof Error ? err.message : 'network error'
      }).`,
      fix: 'Deploy the app to a public HTTPS URL (Cloud Run / Railway / Render) and configure <public-url>/webhook in Meta Developer Portal.',
    };
  }
}

// ---------------------------------------------------------------------------
// 2. Meta Cloud API Configuration, Calling Settings & Diagnostics
// ---------------------------------------------------------------------------
app.get('/api/meta/config', requireFirebaseAuth, async (req: Request, res: Response) => {
  await ensureLiveMetaMetadata();
  const status = getPublicMetaStatus(resolveBaseUrl(req));
  void mirrorMetaConfigToRtdb(status);
  res.json(status);
});

app.get('/api/meta/webhooks/log', requireFirebaseAuth, async (req: Request, res: Response) => {
  if (!isWorkspaceAdmin(req)) {
    res.status(403).json({ error: 'Only workspace admins can view webhook diagnostics.' });
    return;
  }
  const reachability = await probePublicWebhookReachability(resolveBaseUrl(req));
  res.json({
    connectedAgentSockets: wss.clients.size,
    logs: webhookDiagnostics,
    reachability,
  });
});

app.get('/api/meta/calling/status', requireFirebaseAuth, async (_req: Request, res: Response) => {
  try {
    const result = await getWhatsAppCallingSettings();
    res.json(result);
  } catch (err) {
    res.status(400).json({
      ok: false,
      message: err instanceof Error ? err.message : 'Unable to check Meta Calling status',
    });
  }
});

app.post('/api/meta/calling/enable', requireFirebaseAuth, async (req: Request, res: Response) => {
  if (!isWorkspaceAdmin(req)) {
    res.status(403).json({ ok: false, error: 'Only workspace admins can manage Meta Calling settings.' });
    return;
  }
  try {
    const body = (req.body || {}) as { enabled?: boolean };
    const enabled = body.enabled !== false;
    const result = await enableWhatsAppCallingSettings(enabled);
    res.json(result);
  } catch (err) {
    res.status(400).json({
      ok: false,
      message: err instanceof Error ? err.message : 'Unable to update Meta Calling status',
    });
  }
});

function broadcastMetaAccountsUpdate(baseUrl: string): void {
  const status = getPublicMetaStatus(baseUrl);
  const accounts = listWhatsAppAccounts();
  const activeAccountId = getActiveWhatsAppAccountId();
  void mirrorMetaConfigToRtdb(status);
  broadcastToAgents(
    'meta:accounts_updated',
    { accounts, activeAccountId, status },
    { notifyAllRefresh: true }
  );
}

app.get('/api/meta/accounts', requireFirebaseAuth, async (req: Request, res: Response) => {
  await ensureLiveMetaMetadata();
  const baseUrl = resolveBaseUrl(req);
  const status = getPublicMetaStatus(baseUrl);
  const accounts = listWhatsAppAccounts();
  const activeAccountId = getActiveWhatsAppAccountId();
  res.json({ ok: true, accounts, activeAccountId, status });
});

app.post('/api/meta/accounts', requireFirebaseAuth, async (req: Request, res: Response) => {
  if (!isWorkspaceAdmin(req)) {
    res.status(403).json({ error: 'Only workspace admins can add WhatsApp accounts.' });
    return;
  }
  try {
    const body = (req.body || {}) as {
      label?: string;
      phoneNumberId?: string;
      wabaId?: string;
      accessToken?: string;
      webhookVerifyToken?: string;
      appSecret?: string;
      graphApiVersion?: string;
      setActive?: boolean;
    };
    const created = addWhatsAppAccount({
      label: String(body.label || '').trim(),
      phoneNumberId: String(body.phoneNumberId || '').trim(),
      wabaId: typeof body.wabaId === 'string' ? body.wabaId.trim() : '',
      accessToken: String(body.accessToken || '').trim(),
      webhookVerifyToken: typeof body.webhookVerifyToken === 'string' ? body.webhookVerifyToken.trim() : '',
      appSecret: typeof body.appSecret === 'string' ? body.appSecret.trim() : '',
      graphApiVersion: typeof body.graphApiVersion === 'string' ? body.graphApiVersion.trim() : 'v21.0',
      setActive: body.setActive !== false,
    });

    // Immediately verify & pull verified_name / display_phone_number / quality_rating from Meta
    let testResult: Awaited<ReturnType<typeof testWhatsAppAccountConnection>> | null = null;
    try {
      testResult = await testWhatsAppAccountConnection(created.id);
    } catch {
      // Non-fatal if Meta is temporarily unreachable; account is still saved
    }

    const baseUrl = resolveBaseUrl(req);
    const status = getPublicMetaStatus(baseUrl);
    const accounts = listWhatsAppAccounts();
    const activeAccountId = getActiveWhatsAppAccountId();
    broadcastMetaAccountsUpdate(baseUrl);

    res.json({
      ok: true,
      account: testResult?.account || created,
      testResult,
      accounts,
      activeAccountId,
      status,
    });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Failed to add WhatsApp account',
    });
  }
});

app.patch('/api/meta/accounts/:id', requireFirebaseAuth, async (req: Request, res: Response) => {
  if (!isWorkspaceAdmin(req)) {
    res.status(403).json({ error: 'Only workspace admins can edit WhatsApp accounts.' });
    return;
  }
  try {
    const id = String(req.params.id || '').trim();
    const body = (req.body || {}) as {
      label?: string;
      phoneNumberId?: string;
      wabaId?: string;
      accessToken?: string;
      webhookVerifyToken?: string;
      appSecret?: string;
      graphApiVersion?: string;
    };
    const updated = updateWhatsAppAccount(id, body);
    let testResult: Awaited<ReturnType<typeof testWhatsAppAccountConnection>> | null = null;
    try {
      testResult = await testWhatsAppAccountConnection(updated.id);
    } catch {
      // Non-fatal
    }
    const baseUrl = resolveBaseUrl(req);
    const status = getPublicMetaStatus(baseUrl);
    const accounts = listWhatsAppAccounts();
    const activeAccountId = getActiveWhatsAppAccountId();
    broadcastMetaAccountsUpdate(baseUrl);

    res.json({
      ok: true,
      account: testResult?.account || updated,
      testResult,
      accounts,
      activeAccountId,
      status,
    });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Failed to update WhatsApp account',
    });
  }
});

app.post('/api/meta/accounts/:id/switch', requireFirebaseAuth, async (req: Request, res: Response) => {
  if (!isWorkspaceAdmin(req)) {
    res.status(403).json({ error: 'Only workspace admins can switch the active WhatsApp account.' });
    return;
  }
  try {
    const id = String(req.params.id || '').trim();
    const switched = switchActiveWhatsAppAccount(id);
    await ensureLiveMetaMetadata(true);
    const baseUrl = resolveBaseUrl(req);
    const status = getPublicMetaStatus(baseUrl);
    const accounts = listWhatsAppAccounts();
    const activeAccountId = getActiveWhatsAppAccountId();
    broadcastMetaAccountsUpdate(baseUrl);

    res.json({
      ok: true,
      account: accounts.find((a: WhatsAppAccountSummary) => a.id === switched.id) || switched,
      accounts,
      activeAccountId,
      status,
    });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Failed to switch WhatsApp account',
    });
  }
});

app.post('/api/meta/accounts/:id/test', requireFirebaseAuth, async (req: Request, res: Response) => {
  if (!isWorkspaceAdmin(req)) {
    res.status(403).json({ ok: false, error: 'Only workspace admins can test WhatsApp accounts.' });
    return;
  }
  try {
    const id = String(req.params.id || '').trim();
    const result = await testWhatsAppAccountConnection(id);
    const baseUrl = resolveBaseUrl(req);
    const status = getPublicMetaStatus(baseUrl);
    const accounts = listWhatsAppAccounts();
    const activeAccountId = getActiveWhatsAppAccountId();
    broadcastMetaAccountsUpdate(baseUrl);

    res.json({
      ok: result.ok,
      result,
      accounts,
      activeAccountId,
      status,
    });
  } catch (err) {
    res.status(400).json({
      ok: false,
      error: err instanceof Error ? err.message : 'Connection test failed',
    });
  }
});

app.post('/api/meta/accounts/:id/reveal', requireFirebaseAuth, (req: Request, res: Response) => {
  if (!isWorkspaceAdmin(req)) {
    res.status(403).json({ error: 'Only workspace admins can view saved credentials.' });
    return;
  }
  try {
    const id = String(req.params.id || '').trim();
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      credentials: getRevealableAccountCredentials(id),
    });
  } catch (err) {
    res.status(404).json({
      error: err instanceof Error ? err.message : 'Account not found',
    });
  }
});

app.delete('/api/meta/accounts/:id', requireFirebaseAuth, async (req: Request, res: Response) => {
  if (!isWorkspaceAdmin(req)) {
    res.status(403).json({ error: 'Only workspace admins can delete WhatsApp accounts.' });
    return;
  }
  try {
    const id = String(req.params.id || '').trim();
    deleteWhatsAppAccount(id);
    await ensureLiveMetaMetadata(false);
    const baseUrl = resolveBaseUrl(req);
    const status = getPublicMetaStatus(baseUrl);
    const accounts = listWhatsAppAccounts();
    const activeAccountId = getActiveWhatsAppAccountId();
    broadcastMetaAccountsUpdate(baseUrl);

    res.json({
      ok: true,
      accounts,
      activeAccountId,
      status,
    });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Failed to delete WhatsApp account',
    });
  }
});

app.post('/api/meta/config', requireFirebaseAuth, async (req: Request, res: Response) => {
  if (!isWorkspaceAdmin(req)) {
    res.status(403).json({ error: 'Only workspace admins can update Meta API credentials.' });
    return;
  }
  const body = req.body as {
    phoneNumberId?: string;
    wabaId?: string;
    accessToken?: string;
    webhookVerifyToken?: string;
    appSecret?: string;
  };
  updateMetaConfig(body);
  await ensureLiveMetaMetadata(true);
  const baseUrl = resolveBaseUrl(req);
  const status = getPublicMetaStatus(baseUrl);
  broadcastMetaAccountsUpdate(baseUrl);
  res.json({
    ok: true,
    status,
    accounts: listWhatsAppAccounts(),
    activeAccountId: getActiveWhatsAppAccountId(),
  });
});

app.post('/api/meta/config/reveal', requireFirebaseAuth, (req: Request, res: Response) => {
  if (!isWorkspaceAdmin(req)) {
    res.status(403).json({ error: 'Only workspace admins can view saved Meta API credentials.' });
    return;
  }
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    ok: true,
    credentials: getRevealableMetaCredentials(),
  });
});

app.post('/api/meta/test', requireFirebaseAuth, async (req: Request, res: Response) => {
  if (!isWorkspaceAdmin(req)) {
    res.status(403).json({ ok: false, error: 'Only workspace admins can test Meta API connection.' });
    return;
  }
  try {
    const result = await testMetaConnection();
    broadcastMetaAccountsUpdate(resolveBaseUrl(req));
    res.json(result);
  } catch (err) {
    res.status(500).json({
      ok: false,
      message: err instanceof Error ? err.message : 'Connection test failed',
    });
  }
});

function explainMetaErrorHint(rawMsg: string): string {
  const m = rawMsg.toLowerCase();
  if (m.includes('display name approval') || m.includes('display name')) {
    return 'Fix: Meta has not approved the Display Name for this WhatsApp-provided +1 555 number yet (status: PENDING_REVIEW). Open Meta Business Manager → WhatsApp Manager → Phone Numbers to check/complete Display Name approval, OR temporarily switch to your Meta Test Number in Meta API Settings.';
  }
  if (m.includes('131030') || m.includes('not in allowed list')) {
    return 'Fix: In Meta Developer Portal → WhatsApp → API Setup → "To" Phone Number list, add this number with +91 and complete OTP verification.';
  }
  if (m.includes('131047') || m.includes('re-engagement') || m.includes('24-hour')) {
    return 'Fix: 24-hour window is closed. Send an approved template (like hello_world) first; free-form text works once the user replies.';
  }
  if (m.includes('132001') || m.includes('does not exist')) {
    return 'Fix: Template name or language code does not exist on your currently connected WABA account. Click "Sync Meta Templates" in Templates Studio to load only templates belonging to this WABA.';
  }
  if (m.includes('132000') || m.includes('132012') || m.includes('parameter format')) {
    return 'Fix: Template variable count or media header format did not match Meta schema. Click "Sync Meta Templates" and fill all required variables.';
  }
  if (m.includes('190') || m.includes('expired') || m.includes('access token')) {
    return 'Fix: Your Meta Access Token is expired or invalid. Generate a fresh System User Permanent Token (with whatsapp_business_messaging & whatsapp_business_management) and save it in Secrets / Meta API Settings.';
  }
  if (m.includes('131026') || m.includes('undeliverable')) {
    return 'Fix: Recipient either does not have WhatsApp, has not accepted latest WhatsApp terms, or is the same number as your Business Number.';
  }
  if (m.includes('131042') || m.includes('payment')) {
    return 'Fix: Add a valid payment method in Meta Business Manager → WhatsApp Manager → Billing / Payment settings.';
  }
  if (m.includes('141000') || m.includes('not a valid cloud api number')) {
    return 'Fix: Meta error #141000 means the Phone Number ID you entered does not match your Access Token or App, OR the phone number is not registered/active on Meta Cloud API. Go to Meta Developer Portal → WhatsApp → API Setup, copy the exact Phone Number ID and System User Permanent Token from the same Meta App, and check that your phone number is fully verified in Meta WhatsApp Manager.';
  }
  if (m.includes('133010') || m.includes('not registered')) {
    return 'Fix: This WhatsApp Business Phone Number is not yet registered on Cloud API. Complete registration in Meta WhatsApp Manager.';
  }
  if (m.includes('authorization error') || m.includes('#100')) {
    return 'Fix: Meta returned #100 Authorization Error — your Access Token does not have permission for this Phone Number ID / WABA ID. Make sure the Phone Number ID, WABA ID, and System User Permanent Token (with whatsapp_business_messaging + whatsapp_business_management) all belong to the SAME Meta App & Business Portfolio.';
  }
  if (m.includes('100') || m.includes('invalid parameter')) {
    return 'Fix: Check Phone Number ID, recipient format (+91XXXXXXXXXX), and template variables.';
  }
  return 'Check Meta Developer Portal → WhatsApp → API Setup & Configuration for this phone number.';
}

app.post('/api/meta/diagnose', requireFirebaseAuth, async (req: Request, res: Response) => {
  if (!isWorkspaceAdmin(req)) {
    res.status(403).json({ ok: false, error: 'Only workspace admins can run Meta API diagnostics.' });
    return;
  }
  try {
    const body = (req.body || {}) as { testPhone?: string; sendTestTemplate?: boolean };
    const normalizedTarget = body.testPhone
      ? body.testPhone.replace(/[^\d]/g, '').replace(/^0(\d{10})$/, '$1').replace(/^([6-9]\d{9})$/, '91$1')
      : '';

    const checks: Array<{
      id: string;
      title: string;
      status: 'pass' | 'warn' | 'fail';
      detail: string;
      fix?: string;
    }> = [];

    const live = isLiveMetaConfigured();
    const metaStatus = getPublicMetaStatus(resolveBaseUrl(req));

    if (!live) {
      checks.push({
        id: 'credentials',
        title: 'Meta Live Credentials',
        status: 'fail',
        detail: 'Running in SIMULATOR mode — META_PHONE_NUMBER_ID or META_ACCESS_TOKEN is missing on the server.',
        fix: 'Save Phone Number ID, WABA ID, and Access Token in Meta API Settings (or AI Studio Secrets) so real WhatsApp messages & calls go to Meta.',
      });
      res.json({ ok: true, mode: 'simulator', normalizedTarget, checks });
      return;
    }

    // 1. Test Phone Number ID + Token
    const conn = await testMetaConnection();
    const businessDigits = (conn.displayPhoneNumber || '').replace(/[^\d]/g, '');
    if (conn.ok) {
      checks.push({
        id: 'credentials',
        title: 'Meta Phone Number & Access Token',
        status: 'pass',
        detail: `Connected to ${conn.displayPhoneNumber || metaStatus.phoneNumberId} (${conn.verifiedName}) · Status: ${conn.status} · Quality: ${conn.qualityRating}`,
      });
      if (conn.nameStatus && conn.nameStatus !== 'APPROVED' && conn.nameStatus !== 'AVAILABLE_WITHOUT_REVIEW') {
        checks.push({
          id: 'display_name',
          title: 'WhatsApp Display Name Approval',
          status: 'fail',
          detail: `Meta Display Name status for ${conn.displayPhoneNumber || metaStatus.phoneNumberId} is "${conn.nameStatus}". Meta blocks outbound messages on WhatsApp-provided +1 555 numbers until the Display Name is APPROVED.`,
          fix: 'Open Meta WhatsApp Manager → Phone Numbers to approve your Display Name, OR temporarily update Phone Number ID & WABA ID to your Meta Test Number in Meta API Settings.',
        });
      }
    } else {
      checks.push({
        id: 'credentials',
        title: 'Meta Phone Number & Access Token',
        status: 'fail',
        detail: conn.message,
        fix: explainMetaErrorHint(conn.message),
      });
    }

    // 2. Self-number check
    if (normalizedTarget) {
      if (businessDigits && businessDigits === normalizedTarget) {
        checks.push({
          id: 'target_number',
          title: 'Recipient Phone Check',
          status: 'fail',
          detail: `Target +${normalizedTarget} is the SAME number as your WhatsApp Business number (${conn.displayPhoneNumber}). WhatsApp does not allow messaging or calling yourself.`,
          fix: 'Test messaging & calling using a DIFFERENT personal WhatsApp number.',
        });
      } else {
        checks.push({
          id: 'target_number',
          title: 'Recipient Phone Check',
          status: 'pass',
          detail: `Target formatted cleanly as +${normalizedTarget} (different from business number ${conn.displayPhoneNumber || metaStatus.phoneNumberId}).`,
        });
      }
    }

    // 3. Templates check
    let helloTemplateLang = 'en_US';
    let firstApprovedName = 'hello_world';
    try {
      const tplRes = await fetchWabaTemplates();
      const approved = tplRes.templates.filter((t) => t.status === 'APPROVED');
      const hello = approved.find((t) => t.name === 'hello_world');
      if (hello) {
        helloTemplateLang = hello.language || 'en_US';
        firstApprovedName = hello.name;
      } else if (approved[0]) {
        firstApprovedName = approved[0].name;
        helloTemplateLang = approved[0].language || 'en_US';
      }
      checks.push({
        id: 'templates',
        title: 'Meta WABA Approved Templates',
        status: approved.length > 0 ? 'pass' : 'warn',
        detail:
          approved.length > 0
            ? `${approved.length} approved template(s) found: ${approved.slice(0, 5).map((t) => `${t.name} (${t.language})`).join(', ')}`
            : 'No APPROVED templates found on this WABA ID. Check META_WABA_ID or approve a template in WhatsApp Manager.',
        fix:
          approved.length === 0
            ? 'Verify WABA ID in Meta API Settings matches your WhatsApp Business Account ID.'
            : undefined,
      });
    } catch (tplErr) {
      const msg = tplErr instanceof Error ? tplErr.message : 'Template check failed';
      checks.push({
        id: 'templates',
        title: 'Meta WABA Approved Templates',
        status: 'fail',
        detail: msg,
        fix: explainMetaErrorHint(msg),
      });
    }

    // 4. Public Webhook Reachability & Delivery Check
    const reachability = await probePublicWebhookReachability(resolveBaseUrl(req));
    if (!reachability.reachable) {
      checks.push({
        id: 'webhook',
        title: 'Incoming Messages & Calls Webhook Reachability (BLOCKED)',
        status: 'fail',
        detail: reachability.detail,
        fix: reachability.fix,
      });
    } else {
      checks.push({
        id: 'webhook',
        title: 'Incoming Messages & Calls Webhook Delivery',
        status: webhookDiagnostics.length > 0 ? 'pass' : 'warn',
        detail:
          webhookDiagnostics.length > 0
            ? `${reachability.detail} · ${webhookDiagnostics.length} live Meta webhook hit(s) received.`
            : `${reachability.detail} · Zero Meta webhook hits received yet — verify Callback URL & subscribe to "messages" AND "calls" in Meta Portal.`,
        fix:
          webhookDiagnostics.length === 0
            ? 'In Meta Developer Portal → WhatsApp → Configuration, set Callback URL to your public /webhook URL, Verify Token, and subscribe to BOTH "messages" and "calls".'
            : undefined,
      });
    }

    // 5. WhatsApp Business Calling Settings Check
    try {
      const callSettings = await getWhatsAppCallingSettings();
      const hasCallsHit = webhookDiagnostics.some((d) => d.field === 'calls');
      if (callSettings.ok && callSettings.callingStatus === 'ENABLED') {
        checks.push({
          id: 'calling',
          title: 'WhatsApp Business Calling API Status',
          status: hasCallsHit ? 'pass' : 'warn',
          detail: `Meta Calling is ENABLED (Icon: ${callSettings.callIconVisibility}, Callback Permission: ${callSettings.callbackPermissionStatus}). ${
            hasCallsHit
              ? 'Live "calls" webhook events received.'
              : 'Make sure the "calls" field is subscribed under Meta Developer Portal → WhatsApp → Configuration → Webhook fields.'
          }`,
          fix: hasCallsHit
            ? undefined
            : 'In Meta Developer Portal → WhatsApp → Configuration → Webhooks → Manage, toggle ON the "calls" field so incoming calls & outbound SDP answers reach VoxCloud.',
        });
      } else {
        checks.push({
          id: 'calling',
          title: 'WhatsApp Business Calling API Status',
          status: 'fail',
          detail: callSettings.message || `Meta Calling status is ${callSettings.callingStatus}.`,
          fix: 'Click "Enable Meta Calling" below in Meta API Settings. Note: Meta requires a daily messaging tier of at least 2,000/day (Business Verification) to activate Calling API on a Cloud API number.',
        });
      }
    } catch (callErr) {
      checks.push({
        id: 'calling',
        title: 'WhatsApp Business Calling API Status',
        status: 'fail',
        detail: callErr instanceof Error ? callErr.message : 'Unable to query Meta Calling settings.',
        fix: 'Ensure your System User token has whatsapp_business_management & whatsapp_business_messaging permissions and your number is eligible for WhatsApp Calling API.',
      });
    }

    // 6. Optional Live Test Template Send
    if (body.sendTestTemplate && normalizedTarget) {
      try {
        const sendRes = await sendWhatsAppGraphMessage({
          to: normalizedTarget,
          type: 'template',
          templateName: firstApprovedName,
          templateLanguage: helloTemplateLang,
        });
        checks.push({
          id: 'live_send',
          title: `Live Test Send (${firstApprovedName} → +${normalizedTarget})`,
          status: 'pass',
          detail: `Meta ACCEPTED the message! waMessageId: ${sendRes.waMessageId}. Check WhatsApp on +${normalizedTarget} now (if it does not arrive on a test number, verify +${normalizedTarget} is OTP-verified in Meta API Setup "To" list).`,
        });
      } catch (sendErr) {
        const msg = sendErr instanceof Error ? sendErr.message : 'Test send failed';
        checks.push({
          id: 'live_send',
          title: `Live Test Send (${firstApprovedName} → +${normalizedTarget})`,
          status: 'fail',
          detail: msg,
          fix: explainMetaErrorHint(msg),
        });
      }
    }

    res.json({ ok: true, mode: 'live', normalizedTarget, checks });
  } catch (err) {
    res.status(500).json({
      ok: false,
      error: err instanceof Error ? err.message : 'Diagnostic check failed',
    });
  }
});

// ---------------------------------------------------------------------------
// 3. WhatsApp Cloud API Messaging, Templates & Broadcast Queue
// ---------------------------------------------------------------------------
app.post('/api/whatsapp/send', requireFirebaseAuth, async (req: Request, res: Response) => {
  try {
    const payload = (req.body || {}) as Parameters<typeof sendWhatsAppGraphMessage>[0] & {
      lastInboundAt?: number;
      conversationId?: string;
      contactName?: string;
    };
    if (!payload.to || !payload.type) {
      res.status(400).json({ ok: false, error: 'Missing required fields: to and type' });
      return;
    }

    const rawBodyCheck = typeof payload.body === 'string' ? payload.body : '';
    if (
      rawBodyCheck.includes('Meta status webhook does not include message text') ||
      rawBodyCheck.startsWith('External API Template (') ||
      rawBodyCheck.startsWith('External API Message —') ||
      rawBodyCheck.startsWith('Message sent from connected app')
    ) {
      res.status(400).json({
        ok: false,
        error:
          'Blocked internal status placeholder from being sent to customer. Please resend from the original connected app or compose a real message.',
      });
      return;
    }

    // Strict RBAC: Employees can only message customers whose conversation is assigned to them
    if (req.user && !req.user.isAdmin) {
      const allowed = await canUserAccessPhone({
        uid: req.user.uid,
        isAdmin: false,
        phone: payload.to,
      });
      if (!allowed) {
        res.status(401).json({
          ok: false,
          error: 'Access denied: you can only message chats assigned to you.',
        });
        return;
      }
    }

    // Let Meta Graph API enforce the real 24-hour Customer Service Window directly so
    // messages are never falsely blocked locally if inbound webhooks were delayed or
    // blocked by a preview proxy while the customer already messaged on WhatsApp.
    const result = await sendWhatsAppGraphMessage(payload);

    // Record outbound message in shared workspace + activity tracker
    const durableMediaUrl =
      payload.mediaId && isValidWhatsAppMediaId(payload.mediaId) && (!payload.mediaUrl || payload.mediaUrl.startsWith('blob:'))
        ? `/api/whatsapp/media/${encodeURIComponent(payload.mediaId)}`
        : payload.mediaUrl;

    if (req.user) {
      let sentBody = (payload.body && String(payload.body).trim()) || '';
      let resolvedMediaUrl = durableMediaUrl;
      let resolvedMediaName = payload.mediaName;
      let resolvedInteractive = payload.interactive as Message['interactiveData'];

      if (payload.type === 'template' && payload.templateName) {
        if (!sentBody) {
          const rendered = await renderWabaTemplateFromPayload({
            templateName: payload.templateName,
            languageCode: payload.templateLanguage,
            templateVariables: payload.templateVariables,
            fallbackTemplates: listWorkspaceTemplates(),
          });
          sentBody = `[Template: ${rendered.templateName}]\n${rendered.renderedBody}`;
          if (!resolvedMediaUrl && rendered.headerMediaUrl) resolvedMediaUrl = rendered.headerMediaUrl;
          if (!resolvedMediaName && rendered.headerMediaName) resolvedMediaName = rendered.headerMediaName;
          if (!resolvedInteractive && rendered.buttons && rendered.buttons.length > 0) {
            resolvedInteractive = { kind: 'button', buttons: rendered.buttons };
          }
        } else if (!sentBody.startsWith('[Template:')) {
          sentBody = `[Template: ${payload.templateName}]\n${sentBody}`;
        }
      }
      if (!sentBody) {
        sentBody = payload.type;
      }

      const senderLabel = req.user.name || req.user.email || 'Agent';
      const saved = await recordOutboundMessageInWorkspace({
        toPhone: payload.to,
        contactName: payload.contactName,
        conversationId: payload.conversationId,
        type: payload.type as Message['type'],
        body: sentBody,
        mediaUrl: resolvedMediaUrl,
        mediaName: resolvedMediaName,
        interactiveData: resolvedInteractive,
        waMessageId: result.waMessageId,
        status: 'sent',
        senderId: req.user.uid,
        senderName: senderLabel,
      });
      recordWebhookLiveEvent({
        kind: 'outbound_message',
        direction: 'outbound',
        contactPhone: saved.conversation.contactPhone,
        contactName: saved.conversation.contactName,
        messageType: payload.type,
        body: sentBody,
        source: senderLabel,
        waMessageId: result.waMessageId,
        status: 'sent',
        ...(payload.templateName ? { templateName: payload.templateName } : {}),
        timestamp: saved.message.timestamp,
      });
      await logActivity({
        type: 'message_sent',
        actorId: req.user.uid,
        actorName: senderLabel,
        actorRole: req.user.role,
        conversationId: saved.conversation.id,
        contactName: saved.conversation.contactName,
        contactPhone: saved.conversation.contactPhone,
        details: `${req.user.name || 'Agent'} sent WhatsApp ${payload.type} to ${saved.conversation.contactName} (${saved.conversation.contactPhone}).`,
      });
      broadcastToAgents(
        'webhook:bot_reply',
        {
          conversationId: saved.conversation.id,
          contactId: saved.conversation.contactId,
          assignedAgentId: saved.conversation.assignedAgentId,
          assignedAgentName: saved.conversation.assignedAgentName,
          assignedTeam: saved.conversation.assignedTeam,
          toPhone: saved.conversation.contactPhone,
          contactName: saved.conversation.contactName,
          waMessageId: result.waMessageId,
          type: payload.type,
          body: sentBody,
          mediaUrl: durableMediaUrl,
          mediaName: payload.mediaName,
          senderName: senderLabel,
          timestamp: saved.message.timestamp,
        },
        { targetAgentUid: saved.conversation.assignedAgentId || null }
      );
      broadcastToAgents(
        'workspace:refresh',
        { reason: 'message_sent', conversationId: saved.conversation.id },
        { notifyAllRefresh: true }
      );
    }

    // In simulator mode, emit realistic delivered -> read status updates over WebSocket
    if (result.mode === 'simulator') {
      const assignedUid = await getAssignedAgentForPhone(payload.to);
      setTimeout(() => {
        void updateMessageStatusInWorkspace(result.waMessageId, 'delivered');
        broadcastToAgents(
          'webhook:status',
          {
            waMessageId: result.waMessageId,
            status: 'delivered',
            timestamp: Date.now(),
          },
          { targetAgentUid: assignedUid }
        );
      }, 900);
      setTimeout(() => {
        void updateMessageStatusInWorkspace(result.waMessageId, 'read');
        broadcastToAgents(
          'webhook:status',
          {
            waMessageId: result.waMessageId,
            status: 'read',
            timestamp: Date.now(),
          },
          { targetAgentUid: assignedUid }
        );
      }, 2400);
    }

    res.json({ ok: true, ...result });
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : 'WhatsApp message send failed';
    const reqType = (req.body as { type?: string } | undefined)?.type;
    if (reqType === 'call_permission' || isLiveMetaConfigured()) {
      res.status(400).json({
        ok: false,
        error: rawMsg,
        hint: explainMetaErrorHint(rawMsg),
      });
      return;
    }
    const simId = `wamid.SIM_${Date.now()}`;
    res.json({ ok: true, waMessageId: simId, mode: 'simulator' });
  }
});

app.post('/api/whatsapp/media/upload', requireFirebaseAuth, async (req: Request, res: Response) => {
  try {
    const { fileName, mimeType, base64Data } = req.body as {
      fileName?: string;
      mimeType?: string;
      base64Data?: string;
    };
    if (!fileName || !mimeType || !base64Data) {
      res.status(400).json({ error: 'Missing fileName, mimeType, or base64Data' });
      return;
    }
    const uploaded = await uploadWhatsAppMedia({ fileName, mimeType, base64Data });
    res.json({ ok: true, ...uploaded });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Media upload failed',
    });
  }
});

const UNSAFE_INLINE_MIMES = new Set([
  'text/html',
  'application/xhtml+xml',
  'image/svg+xml',
  'text/javascript',
  'application/javascript',
  'application/x-javascript',
]);

app.get('/api/whatsapp/media/:mediaId', requireFirebaseAuth, async (req: Request, res: Response) => {
  try {
    const mediaId = String(req.params.mediaId || '').trim();
    if (!isValidWhatsAppMediaId(mediaId)) {
      res.status(400).json({ error: 'Invalid media ID' });
      return;
    }

    const media = await downloadWhatsAppMedia(mediaId);
    const totalLength = media.buffer.length;
    const requestedName =
      typeof req.query.name === 'string' && req.query.name.trim()
        ? req.query.name.trim()
        : media.fileName;
    const safeFileName = (requestedName || 'attachment')
      .replace(/[\r\n\0"\\/;]+/g, '_')
      .slice(0, 180);

    const forceDownload = req.query.download === '1' || req.query.download === 'true';
    const cleanMime = (media.mimeType || 'application/octet-stream').split(';')[0].trim().toLowerCase();
    const dispositionType =
      forceDownload || UNSAFE_INLINE_MIMES.has(cleanMime) ? 'attachment' : 'inline';

    res.setHeader('Content-Type', cleanMime);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader(
      'Content-Disposition',
      `${dispositionType}; filename="${safeFileName}"`
    );

    const rangeHeader = req.headers.range;
    if (typeof rangeHeader === 'string' && rangeHeader.startsWith('bytes=')) {
      const [startStr, endStr] = rangeHeader.replace(/^bytes=/, '').split('-');
      const start = startStr ? Number.parseInt(startStr, 10) : 0;
      const end = endStr ? Number.parseInt(endStr, 10) : totalLength - 1;
      if (
        !Number.isFinite(start) ||
        !Number.isFinite(end) ||
        start < 0 ||
        end >= totalLength ||
        start > end
      ) {
        res.status(416).setHeader('Content-Range', `bytes */${totalLength}`).end();
        return;
      }
      const chunk = media.buffer.subarray(start, end + 1);
      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${totalLength}`);
      res.setHeader('Content-Length', String(chunk.length));
      res.send(chunk);
      return;
    }

    res.setHeader('Content-Length', String(totalLength));
    res.status(200).send(media.buffer);
  } catch (err) {
    res.status(404).json({
      error: err instanceof Error ? err.message : 'Unable to fetch WhatsApp media',
    });
  }
});

const handleTemplatesSync = async (_req: Request, res: Response): Promise<void> => {
  try {
    const result = await fetchWabaTemplates();
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Failed to sync WABA templates',
    });
  }
};

app.get('/api/whatsapp/templates', requireFirebaseAuth, handleTemplatesSync);
app.get('/api/whatsapp/templates/sync', requireFirebaseAuth, handleTemplatesSync);

app.post('/api/whatsapp/templates', requireFirebaseAuth, async (req: Request, res: Response) => {
  if (!isWorkspaceAdmin(req)) {
    res.status(403).json({ ok: false, error: 'Only workspace admins can create Meta templates.' });
    return;
  }
  try {
    const body = (req.body || {}) as Parameters<typeof createWabaTemplate>[0];
    if (!body.name || !body.bodyText) {
      res.status(400).json({ ok: false, error: 'Template name and body text are required.' });
      return;
    }
    const created = await createWabaTemplate(body);
    res.json({ ok: true, ...created });
  } catch (err) {
    res.status(400).json({
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to create Meta template',
    });
  }
});

app.delete(
  '/api/whatsapp/templates/:name',
  requireFirebaseAuth,
  async (req: Request, res: Response) => {
    if (!isWorkspaceAdmin(req)) {
      res.status(403).json({ ok: false, error: 'Only workspace admins can delete Meta templates.' });
      return;
    }
    try {
      const name = String(req.params.name || '').trim();
      const hsmId = typeof req.query.hsmId === 'string' ? req.query.hsmId : undefined;
      if (!name) {
        res.status(400).json({ ok: false, error: 'Template name is required.' });
        return;
      }
      const deleted = await deleteWabaTemplate({ name, hsmId });
      res.json(deleted);
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to delete Meta template',
      });
    }
  }
);

app.get('/api/meta/profile', requireFirebaseAuth, async (_req: Request, res: Response) => {
  try {
    const result = await getWhatsAppBusinessProfile();
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(400).json({
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to load WhatsApp Business profile',
    });
  }
});

app.post('/api/meta/profile', requireFirebaseAuth, async (req: Request, res: Response) => {
  if (!isWorkspaceAdmin(req)) {
    res
      .status(401)
      .json({ ok: false, error: 'Only workspace admins can update WhatsApp Business profile.' });
    return;
  }
  try {
    const result = await updateWhatsAppBusinessProfile(req.body || {});
    res.json(result);
  } catch (err) {
    res.status(400).json({
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to update WhatsApp Business profile',
    });
  }
});

app.post('/api/campaigns/dispatch', requireFirebaseAuth, async (req: Request, res: Response) => {
  if (!isWorkspaceAdmin(req)) {
    res.status(403).json({ ok: false, error: 'Only workspace admins can launch broadcast campaigns.' });
    return;
  }
  const { campaignId, templateName, language, recipients } = req.body as {
    campaignId: string;
    templateName: string;
    language?: string;
    recipients: Array<{ phone: string; name: string; variables: string[] }>;
  };

  if (!campaignId || !templateName || !Array.isArray(recipients) || recipients.length === 0) {
    res.status(400).json({ error: 'Invalid campaign dispatch payload' });
    return;
  }

  res.json({ ok: true, queued: recipients.length, campaignId });

  // Rate-limited asynchronous dispatch loop (safe ~5 msgs/sec pacing)
  let sentCount = 0;
  let deliveredCount = 0;
  let readCount = 0;
  let failedCount = 0;

  for (let i = 0; i < recipients.length; i += 1) {
    const recipient = recipients[i];
    try {
      const vars = recipient.variables || [recipient.name];
      const sendRes = await sendWhatsAppGraphMessage({
        to: recipient.phone,
        type: 'template',
        templateName,
        templateLanguage: language || 'en_US',
        templateVariables: vars,
      });
      sentCount += 1;

      const templateSummary = `Template: ${templateName}${
        vars.filter(Boolean).length > 0 ? ` (${vars.filter(Boolean).join(', ')})` : ''
      }`;
      const savedTpl = await recordOutboundMessageInWorkspace({
        toPhone: recipient.phone,
        contactName: recipient.name,
        type: 'template',
        body: templateSummary,
        waMessageId: sendRes.waMessageId,
        status: 'sent',
        senderId: req.user?.uid || 'campaign_bot',
        senderName: 'Campaign Template',
      });
      recordWebhookLiveEvent({
        kind: 'outbound_message',
        direction: 'outbound',
        contactPhone: savedTpl.conversation.contactPhone,
        contactName: savedTpl.conversation.contactName,
        messageType: 'template',
        body: templateSummary,
        source: 'Campaign Template',
        waMessageId: sendRes.waMessageId,
        status: 'sent',
        templateName,
        timestamp: savedTpl.message.timestamp,
      });
      broadcastToAgents(
        'webhook:bot_reply',
        {
          conversationId: savedTpl.conversation.id,
          contactId: savedTpl.conversation.contactId,
          assignedAgentId: savedTpl.conversation.assignedAgentId,
          assignedAgentName: savedTpl.conversation.assignedAgentName,
          assignedTeam: savedTpl.conversation.assignedTeam,
          toPhone: savedTpl.conversation.contactPhone,
          contactName: savedTpl.conversation.contactName,
          waMessageId: sendRes.waMessageId,
          type: 'template',
          body: templateSummary,
          senderName: 'Campaign Template',
          timestamp: savedTpl.message.timestamp,
        },
        { targetAgentUid: savedTpl.conversation.assignedAgentId || null }
      );
      broadcastToAgents(
        'workspace:refresh',
        { reason: 'campaign_template_sent', conversationId: savedTpl.conversation.id },
        { notifyAllRefresh: true }
      );

      if (sendRes.mode === 'simulator') {
        deliveredCount += 1;
        if (i % 4 !== 3) {
          readCount += 1;
        }
      }
    } catch {
      failedCount += 1;
    }

    broadcastToAgents('campaign:progress', {
      campaignId,
      sentCount,
      deliveredCount,
      readCount,
      failedCount,
      status: i === recipients.length - 1 ? 'completed' : 'running',
    });

    await new Promise((r) => setTimeout(r, 220));
  }
});

// ---------------------------------------------------------------------------
// 4. WhatsApp Business Calling API (WebRTC Signaling Proxy)
// ---------------------------------------------------------------------------
app.post('/api/calls/signal', requireFirebaseAuth, async (req: Request, res: Response) => {
  try {
    const { action, callId, to, sdp, sdpType } = req.body as {
      action: 'pre_accept' | 'accept' | 'reject' | 'terminate' | 'connect';
      callId?: string;
      to?: string;
      sdp?: string;
      sdpType?: 'offer' | 'answer';
    };

    if (!action) {
      res.status(400).json({ error: 'Missing signaling action' });
      return;
    }

    // Employees may only initiate outbound calls to customers assigned to them
    if (action === 'connect' && to && req.user && !req.user.isAdmin) {
      const allowed = await canUserAccessPhone({
        uid: req.user.uid,
        isAdmin: false,
        phone: to,
      });
      if (!allowed) {
        res.status(401).json({
          error: 'Access denied: you can only call customers assigned to your inbox.',
        });
        return;
      }
    }

    const result = await sendWhatsAppCallSignal({ action, callId, to, sdp, sdpType });

    if (req.user && result.callId) {
      if (action === 'connect' || action === 'pre_accept' || action === 'accept') {
        activeCallAgentMap.set(result.callId, req.user.uid);
        // Prevent unbounded map growth
        if (activeCallAgentMap.size > 500) {
          const oldestKey = activeCallAgentMap.keys().next().value;
          if (oldestKey) activeCallAgentMap.delete(oldestKey);
        }
      } else if (action === 'terminate' || action === 'reject') {
        activeCallAgentMap.delete(result.callId);
      }
    }

    if (action === 'terminate' || action === 'reject') {
      broadcastToAgents(
        'webhook:call_terminate',
        {
          callId: result.callId,
          terminatedAt: Date.now(),
        },
        { notifyAllRefresh: true }
      );
    }

    res.json(result);
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Call signaling request failed',
    });
  }
});

// ---------------------------------------------------------------------------
// 5. Active IVR Flow Sync & Built-In Webhook / Call Simulator
// ---------------------------------------------------------------------------
app.post('/api/flows/sync', requireFirebaseAuth, (req: Request, res: Response) => {
  if (!isWorkspaceAdmin(req)) {
    res.status(401).json({ error: 'Only workspace admins can update IVR & Greeting automation.' });
    return;
  }
  const { flow } = req.body as { flow: IvrFlow | null };
  setActiveIvrFlow(flow || null);
  void saveActiveFlowToRtdb(flow || null);
  if (flow) {
    void saveFlowInWorkspace(flow);
  }
  res.json({
    ok: true,
    enabled: Boolean(flow?.enabled),
    keywordRulesCount: Array.isArray(flow?.keywordRules) ? flow.keywordRules.length : 0,
    greetingEnabled: Boolean(flow?.greetingMessage?.enabled),
  });
});

app.post('/api/automation/test', requireFirebaseAuth, async (req: Request, res: Response) => {
  if (!isWorkspaceAdmin(req)) {
    res.status(403).json({ error: 'Only workspace admins can test automation rules.' });
    return;
  }
  try {
    const { messageText, contactName, flow, simulateOutsideHours } = req.body as {
      messageText?: string;
      contactName?: string;
      flow?: IvrFlow;
      simulateOutsideHours?: boolean;
    };

    const targetFlow = flow || (await ensureActiveFlowHydrated());
    if (!targetFlow) {
      res.status(400).json({ error: 'No active automation flow configured yet.' });
      return;
    }
    if (!messageText || !messageText.trim()) {
      res.status(400).json({ error: 'Enter a sample customer message to test.' });
      return;
    }

    const withinHours = simulateOutsideHours ? false : isWithinBusinessHours(targetFlow);
    const result = await evaluateKeywordAndAiBot({
      flow: targetFlow,
      messageText: messageText.trim(),
      contactName: contactName || 'Test Customer',
      withinBusinessHours: withinHours,
    });

    if (result.error) {
      res.status(400).json({ error: result.error, result });
      return;
    }

    res.json({ ok: true, withinBusinessHours: withinHours, result });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Automation test failed',
    });
  }
});

app.post('/api/simulator/trigger', requireFirebaseAuth, async (req: Request, res: Response) => {
  if (!isWorkspaceAdmin(req)) {
    res.status(403).json({ error: 'Only workspace admins can trigger webhook simulations.' });
    return;
  }
  const { kind, fromPhone, contactName, text, optionId, optionTitle, flow } = req.body as {
    kind: 'incoming_message' | 'interactive_click' | 'incoming_call' | 'grant_call_permission';
    fromPhone: string;
    contactName: string;
    text?: string;
    optionId?: string;
    optionTitle?: string;
    flow?: IvrFlow;
  };

  if (flow && flow.id) {
    setActiveIvrFlow(flow);
    void saveActiveFlowToRtdb(flow);
  }

  const digits = (fromPhone || '919820144210').replace(/[^\d]/g, '');
  const displayName = contactName || 'Ananya Deshmukh';

  let simulatedPayload: Record<string, unknown>;

  if (kind === 'incoming_call') {
    const callId = `wacid.SIM_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const sampleSdp = [
      'v=0',
      'o=- 4611731400430051336 2 IN IP4 127.0.0.1',
      's=-',
      't=0 0',
      'a=group:BUNDLE 0',
      'm=audio 9 UDP/TLS/RTP/SAVPF 111',
      'c=IN IP4 0.0.0.0',
      'a=rtpmap:111 opus/48000/2',
      'a=sendrecv',
    ].join('\r\n');

    const activeSimCfg = getMetaConfig();
    const simMeta = {
      phone_number_id: activeSimCfg.phoneNumberId || 'SIM_PHONE_ID',
      display_phone_number: activeSimCfg.displayPhoneNumber || '+91 98200 00100',
    };

    simulatedPayload = {
      object: 'whatsapp_business_account',
      entry: [
        {
          id: activeSimCfg.wabaId || 'SIM_WABA',
          changes: [
            {
              field: 'calls',
              value: {
                messaging_product: 'whatsapp',
                metadata: simMeta,
                calls: [
                  {
                    id: callId,
                    event: 'connect',
                    direction: 'USER_INITIATED',
                    from: digits,
                    caller_name: displayName,
                    session: { sdp_type: 'offer', sdp: sampleSdp },
                  },
                ],
              },
            },
          ],
        },
      ],
    };
  } else if (kind === 'grant_call_permission') {
    const activeSimCfg = getMetaConfig();
    const simMeta = {
      phone_number_id: activeSimCfg.phoneNumberId || 'SIM_PHONE_ID',
      display_phone_number: activeSimCfg.displayPhoneNumber || '+91 98200 00100',
    };
    simulatedPayload = {
      object: 'whatsapp_business_account',
      entry: [
        {
          id: activeSimCfg.wabaId || 'SIM_WABA',
          changes: [
            {
              field: 'messages',
              value: {
                messaging_product: 'whatsapp',
                metadata: simMeta,
                contacts: [{ wa_id: digits, profile: { name: displayName } }],
                messages: [
                  {
                    id: `wamid.PERM_${Date.now()}`,
                    from: digits,
                    type: 'interactive',
                    interactive: {
                      type: 'call_permission_reply',
                      call_permission_reply: { response: 'accept' },
                    },
                  },
                ],
              },
            },
          ],
        },
      ],
    };
  } else if (kind === 'interactive_click') {
    const activeSimCfg = getMetaConfig();
    const simMeta = {
      phone_number_id: activeSimCfg.phoneNumberId || 'SIM_PHONE_ID',
      display_phone_number: activeSimCfg.displayPhoneNumber || '+91 98200 00100',
    };
    simulatedPayload = {
      object: 'whatsapp_business_account',
      entry: [
        {
          id: activeSimCfg.wabaId || 'SIM_WABA',
          changes: [
            {
              field: 'messages',
              value: {
                messaging_product: 'whatsapp',
                metadata: simMeta,
                contacts: [{ wa_id: digits, profile: { name: displayName } }],
                messages: [
                  {
                    id: `wamid.BTN_${Date.now()}`,
                    from: digits,
                    type: 'interactive',
                    interactive: {
                      type: 'button_reply',
                      button_reply: {
                        id: optionId || 'opt_catalog',
                        title: optionTitle || '3. Catalog',
                      },
                    },
                  },
                ],
              },
            },
          ],
        },
      ],
    };
  } else {
    const activeSimCfg = getMetaConfig();
    const simMeta = {
      phone_number_id: activeSimCfg.phoneNumberId || 'SIM_PHONE_ID',
      display_phone_number: activeSimCfg.displayPhoneNumber || '+91 98200 00100',
    };
    simulatedPayload = {
      object: 'whatsapp_business_account',
      entry: [
        {
          id: activeSimCfg.wabaId || 'SIM_WABA',
          changes: [
            {
              field: 'messages',
              value: {
                messaging_product: 'whatsapp',
                metadata: simMeta,
                contacts: [{ wa_id: digits, profile: { name: displayName } }],
                messages: [
                  {
                    id: `wamid.IN_${Date.now()}`,
                    from: digits,
                    type: 'text',
                    text: { body: text || 'Hi, I want to see enterprise plans' },
                  },
                ],
              },
            },
          ],
        },
      ],
    };
  }

  await processMetaWebhookPayload(simulatedPayload, true);
  res.json({ ok: true, kind, triggeredAt: Date.now() });
});

// ---------------------------------------------------------------------------
// 5.5 Employee Phone+Password Auth, Team Management & Strict RBAC Workspace APIs
// ---------------------------------------------------------------------------
app.post('/api/auth/employee/check-phone', async (req: Request, res: Response) => {
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  if (!checkAuthRateLimit(`check:${ip}`, 20)) {
    res.status(429).json({ error: 'Too many verification attempts. Please wait a few minutes.' });
    return;
  }
  try {
    const { phone } = (req.body || {}) as { phone?: string };
    if (!phone || !phone.trim()) {
      res.status(400).json({ error: 'Enter your registered phone number.' });
      return;
    }
    const emp = await findEmployeeByPhone(phone);
    if (!emp || !emp.active) {
      res.json({
        ok: true,
        registered: false,
        hasPassword: false,
        message: 'This phone number is not assigned by your Admin yet. Contact your Admin to get access.',
      });
      return;
    }
    res.json({
      ok: true,
      registered: true,
      hasPassword: Boolean(emp.passwordHash && emp.passwordSalt),
      displayName: emp.displayName,
      team: emp.team,
      role: emp.role,
    });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Unable to verify phone number',
    });
  }
});

app.post('/api/auth/employee/setup-password', async (req: Request, res: Response) => {
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  if (!checkAuthRateLimit(`setup:${ip}`, 10)) {
    res.status(429).json({ error: 'Too many attempts. Please wait a few minutes.' });
    return;
  }
  try {
    const { phone, password } = (req.body || {}) as { phone?: string; password?: string };
    if (!phone || !password) {
      res.status(400).json({ error: 'Phone number and new password are required.' });
      return;
    }
    const result = await setupEmployeePassword({ phone, password });
    broadcastToAgents('workspace:refresh', { reason: 'employee_password_set' }, { adminOnly: true });
    res.json({
      ok: true,
      token: result.token,
      user: {
        uid: result.employee.uid,
        displayName: result.employee.displayName,
        email: `${result.employee.phone.replace(/[^\d]/g, '')}@employee.voxcloud.local`,
        phone: result.employee.phone,
        role: result.employee.role,
        team: result.employee.team,
        status: result.employee.status,
        authMethod: 'employee_password' as const,
        isAdmin: result.employee.role === 'super_admin',
      },
    });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Unable to create password',
    });
  }
});

app.post('/api/auth/employee/login', async (req: Request, res: Response) => {
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  if (!checkAuthRateLimit(`login:${ip}`, 12)) {
    res.status(429).json({ error: 'Too many login attempts. Please wait 5 minutes and try again.' });
    return;
  }
  try {
    const { phone, password } = (req.body || {}) as { phone?: string; password?: string };
    if (!phone || !password) {
      res.status(400).json({ error: 'Phone number and password are required.' });
      return;
    }
    const result = await loginEmployeeWithPassword({ phone, password });
    broadcastToAgents('workspace:refresh', { reason: 'employee_login' }, { adminOnly: true });
    res.json({
      ok: true,
      token: result.token,
      user: {
        uid: result.employee.uid,
        displayName: result.employee.displayName,
        email: `${result.employee.phone.replace(/[^\d]/g, '')}@employee.voxcloud.local`,
        phone: result.employee.phone,
        role: result.employee.role,
        team: result.employee.team,
        status: result.employee.status,
        authMethod: 'employee_password' as const,
        isAdmin: result.employee.role === 'super_admin',
      },
    });
  } catch (err) {
    res.status(401).json({
      error: err instanceof Error ? err.message : 'Invalid phone number or password',
    });
  }
});

app.get('/api/auth/session', requireFirebaseAuth, (req: Request, res: Response) => {
  const u = req.user!;
  res.json({
    ok: true,
    user: {
      uid: u.uid,
      displayName: u.name || u.email,
      email: u.email,
      phone: u.phone,
      role: u.role,
      team: u.team,
      status: 'online',
      authMethod: u.authMethod,
      isAdmin: u.isAdmin,
    },
  });
});

// Employee Directory (Admin gets full details + phone; Employees get sanitized transfer list)
app.get('/api/employees', requireFirebaseAuth, async (req: Request, res: Response) => {
  try {
    const isAdmin = isWorkspaceAdmin(req);
    const employees = await listEmployees(isAdmin);
    res.json({ ok: true, employees });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Failed to load employees',
    });
  }
});

app.post('/api/employees', requireFirebaseAuth, async (req: Request, res: Response) => {
  if (!isWorkspaceAdmin(req)) {
    res.status(401).json({ error: 'Only Admin can add new employees.' });
    return;
  }
  try {
    const { displayName, phone, role, team } = (req.body || {}) as {
      displayName?: string;
      phone?: string;
      role?: 'super_admin' | 'team_lead' | 'agent';
      team?: 'Sales' | 'Support' | 'General';
    };
    const employee = await createEmployee({
      displayName: displayName || '',
      phone: phone || '',
      role,
      team,
      actor: {
        uid: req.user!.uid,
        name: req.user!.name || req.user!.email,
        role: req.user!.role,
      },
    });
    broadcastToAgents('workspace:refresh', { reason: 'employee_created' }, { notifyAllRefresh: true });
    res.json({ ok: true, employee });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Failed to create employee',
    });
  }
});

app.patch('/api/employees/:uid', requireFirebaseAuth, async (req: Request, res: Response) => {
  const targetUid = String(req.params.uid || '').trim();
  const body = (req.body || {}) as {
    displayName?: string;
    phone?: string;
    role?: 'super_admin' | 'team_lead' | 'agent';
    team?: 'Sales' | 'Support' | 'General';
    status?: 'online' | 'busy' | 'offline';
    active?: boolean;
    resetPassword?: boolean;
  };

  // Allow employees to update only their own online/busy/offline status
  const isAdmin = isWorkspaceAdmin(req);
  if (!isAdmin) {
    if (req.user?.uid !== targetUid || !body.status) {
      res.status(401).json({ error: 'Only Admin can manage employee accounts.' });
      return;
    }
    try {
      const updated = await updateEmployee({
        uid: targetUid,
        status: body.status,
        actor: {
          uid: req.user.uid,
          name: req.user.name || 'Employee',
          role: req.user.role,
        },
      });
      broadcastToAgents('workspace:refresh', { reason: 'agent_status' }, { notifyAllRefresh: true });
      res.json({ ok: true, employee: updated });
      return;
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Status update failed' });
      return;
    }
  }

  try {
    const employee = await updateEmployee({
      uid: targetUid,
      displayName: body.displayName,
      phone: body.phone,
      role: body.role,
      team: body.team,
      status: body.status,
      active: body.active,
      resetPassword: body.resetPassword,
      actor: {
        uid: req.user!.uid,
        name: req.user!.name || req.user!.email,
        role: req.user!.role,
      },
    });
    broadcastToAgents('workspace:refresh', { reason: 'employee_updated' }, { notifyAllRefresh: true });
    res.json({ ok: true, employee });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Failed to update employee',
    });
  }
});

app.delete('/api/employees/:uid', requireFirebaseAuth, async (req: Request, res: Response) => {
  if (!isWorkspaceAdmin(req)) {
    res.status(401).json({ error: 'Only Admin can delete employees.' });
    return;
  }
  try {
    await deleteEmployee(String(req.params.uid || '').trim(), {
      uid: req.user!.uid,
      name: req.user!.name || req.user!.email,
      role: req.user!.role,
    });
    broadcastToAgents('workspace:refresh', { reason: 'employee_deleted' }, { notifyAllRefresh: true });
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Failed to delete employee',
    });
  }
});

app.delete('/api/contacts/:contactId', requireFirebaseAuth, async (req: Request, res: Response) => {
  if (!isWorkspaceAdmin(req)) {
    res.status(403).json({ error: 'Only workspace admins can delete contacts.' });
    return;
  }
  try {
    const contactId = String(req.params.contactId || '').trim();
    if (!contactId) {
      res.status(400).json({ error: 'Contact ID required' });
      return;
    }
    const phone = String(
      (req.query.phone as string | undefined) || (req.body as { phone?: string } | undefined)?.phone || ''
    ).trim();
    await deleteContactInWorkspace({ contactId, phone: phone || undefined });
    broadcastToAgents(
      'workspace:refresh',
      { reason: 'contact_deleted', contactId, phone: phone || undefined },
      { notifyAllRefresh: true }
    );
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to delete contact' });
  }
});

app.post('/api/workspace/tombstones/clear', requireFirebaseAuth, async (req: Request, res: Response) => {
  if (!isWorkspaceAdmin(req)) {
    res.status(403).json({ error: 'Only workspace admins can clear deletion tombstones.' });
    return;
  }
  try {
    const { phone, contactId, conversationId, clearContact, clearConversation } = (req.body || {}) as {
      phone?: string;
      contactId?: string;
      conversationId?: string;
      clearContact?: boolean;
      clearConversation?: boolean;
    };
    await clearTombstonesInWorkspace({
      phone,
      contactId,
      conversationId,
      clearContact,
      clearConversation,
    });
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to clear tombstone' });
  }
});

// Shared RBAC Workspace Pulse & State (Admin sees everything; Employee strictly sees ONLY assigned chats!)
app.get('/api/workspace/pulse', requireFirebaseAuth, async (_req: Request, res: Response) => {
  try {
    const updatedAt = await getWorkspacePulseTimestamp();
    res.json({ ok: true, updatedAt });
  } catch {
    res.json({ ok: true, updatedAt: 0 });
  }
});

app.get('/api/workspace/state', requireFirebaseAuth, async (req: Request, res: Response) => {
  try {
    const u = req.user!;
    if (u.isAdmin) {
      await registerAdminProfile({
        uid: u.uid,
        displayName: u.name || u.email.split('@')[0] || 'Admin',
        email: u.email,
        team: u.team,
        status: 'online',
      });
    }
    const state = await getFilteredWorkspaceForUser({
      uid: u.uid,
      isAdmin: u.isAdmin,
    });
    const connectedAppNames = (await listConnectedApps())
      .filter((a) => a.active !== false)
      .map((a) => a.name.trim())
      .filter(Boolean);
    res.json({ ok: true, isAdmin: u.isAdmin, connectedAppNames, ...state });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Failed to load workspace state',
    });
  }
});

app.post('/api/workspace/sync', requireFirebaseAuth, async (req: Request, res: Response) => {
  if (!isWorkspaceAdmin(req)) {
    res.status(401).json({ error: 'Only Admin can push workspace snapshot.' });
    return;
  }
  try {
    await mergeAdminWorkspaceSnapshot(req.body || {});
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Failed to sync workspace',
    });
  }
});

app.post(
  '/api/workspace/conversations/:id/transfer',
  requireFirebaseAuth,
  async (req: Request, res: Response) => {
    try {
      const conversationId = String(req.params.id || '').trim();
      const { targetAgentId, note } = (req.body || {}) as {
        targetAgentId?: string;
        note?: string;
      };
      const u = req.user!;
      const result = await transferConversationInWorkspace({
        conversationId,
        targetAgentId: String(targetAgentId || ''),
        note,
        actor: {
          uid: u.uid,
          name: u.name || u.email,
          role: u.role,
          isAdmin: u.isAdmin,
        },
      });
      broadcastToAgents(
        'workspace:refresh',
        {
          reason: 'chat_transferred',
          conversationId,
          previousAgentId: result.previousAgentId,
          newAgentId: result.newAgentId,
        },
        { notifyAllRefresh: true }
      );
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to transfer chat',
      });
    }
  }
);

app.post(
  '/api/workspace/conversations/:id/resolve',
  requireFirebaseAuth,
  async (req: Request, res: Response) => {
    try {
      const conversationId = String(req.params.id || '').trim();
      const u = req.user!;
      const conversation = await toggleResolveConversationInWorkspace({
        conversationId,
        actor: {
          uid: u.uid,
          name: u.name || u.email,
          role: u.role,
          isAdmin: u.isAdmin,
        },
      });
      broadcastToAgents(
        'workspace:refresh',
        { reason: 'chat_resolved', conversationId },
        { notifyAllRefresh: true }
      );
      res.json({ ok: true, conversation });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to update conversation status',
      });
    }
  }
);

app.post(
  '/api/workspace/conversations/:id/read',
  requireFirebaseAuth,
  async (req: Request, res: Response) => {
    try {
      await markConversationReadInWorkspace({
        conversationId: String(req.params.id || '').trim(),
        actor: { uid: req.user!.uid, isAdmin: req.user!.isAdmin },
      });
      res.json({ ok: true });
    } catch {
      res.json({ ok: true });
    }
  }
);

app.post(
  '/api/workspace/conversations/:id/note',
  requireFirebaseAuth,
  async (req: Request, res: Response) => {
    try {
      const conversationId = String(req.params.id || '').trim();
      const { body, contactPhone, contactName } = (req.body || {}) as {
        body?: string;
        contactPhone?: string;
        contactName?: string;
      };
      if (!body || !body.trim()) {
        res.status(400).json({ error: 'Note text is required.' });
        return;
      }
      if (!req.user!.isAdmin) {
        const allowed = await canUserAccessConversation({
          uid: req.user!.uid,
          isAdmin: false,
          conversationId,
          phone: contactPhone,
        });
        if (!allowed) {
          res.status(403).json({ error: 'Access denied for this chat.' });
          return;
        }
      }
      const saved = await recordOutboundMessageInWorkspace({
        toPhone: contactPhone || '',
        contactName,
        conversationId,
        direction: 'internal_note',
        type: 'text',
        body: body.trim(),
        status: 'note',
        senderId: req.user!.uid,
        senderName: req.user!.name || req.user!.email,
      });
      broadcastToAgents(
        'workspace:refresh',
        { reason: 'internal_note', conversationId },
        { notifyAllRefresh: true }
      );
      res.json({ ok: true, message: saved.message });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to save internal note',
      });
    }
  }
);

app.delete(
  '/api/workspace/conversations/:id',
  requireFirebaseAuth,
  async (req: Request, res: Response) => {
    if (!isWorkspaceAdmin(req)) {
      res.status(401).json({ error: 'Only Admin can delete conversations.' });
      return;
    }
    const conversationId = String(req.params.id || '').trim();
    const phone = String(
      (req.query.phone as string | undefined) || (req.body as { phone?: string } | undefined)?.phone || ''
    ).trim();
    const contactId = String(
      (req.query.contactId as string | undefined) ||
        (req.body as { contactId?: string } | undefined)?.contactId ||
        ''
    ).trim();
    await deleteConversationInWorkspace({
      conversationId,
      phone: phone || undefined,
      contactId: contactId || undefined,
      deleteOrphanContact: true,
    });
    broadcastToAgents(
      'workspace:refresh',
      { reason: 'chat_deleted', conversationId, phone: phone || undefined },
      { notifyAllRefresh: true }
    );
    res.json({ ok: true });
  }
);

app.patch(
  '/api/workspace/contacts/:id',
  requireFirebaseAuth,
  async (req: Request, res: Response) => {
    try {
      const contact = await updateContactInWorkspace({
        contactId: String(req.params.id || '').trim(),
        patch: req.body || {},
        actor: { uid: req.user!.uid, isAdmin: req.user!.isAdmin },
      });
      broadcastToAgents('workspace:refresh', { reason: 'contact_updated' }, { notifyAllRefresh: true });
      res.json({ ok: true, contact });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to update contact',
      });
    }
  }
);

app.post('/api/workspace/calls', requireFirebaseAuth, async (req: Request, res: Response) => {
  try {
    const body = (req.body || {}) as {
      callId: string;
      contactId?: string;
      contactPhone: string;
      contactName: string;
      direction: 'inbound' | 'outbound';
      status: 'ended' | 'missed' | 'rejected' | 'answered' | 'ringing';
      durationSec: number;
      startedAt: number;
      notes?: string;
      recordingUrl?: string;
    };
    const callLog = await recordCallLogInWorkspace({
      ...body,
      actor: {
        uid: req.user!.uid,
        name: req.user!.name || req.user!.email,
        role: req.user!.role,
      },
    });
    broadcastToAgents('workspace:refresh', { reason: 'call_logged' }, { notifyAllRefresh: true });
    res.json({ ok: true, callLog });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Failed to log call',
    });
  }
});

app.patch(
  '/api/workspace/calls/:id',
  requireFirebaseAuth,
  async (req: Request, res: Response) => {
    try {
      const callLog = await updateCallLogInWorkspace({
        callLogId: String(req.params.id || '').trim(),
        patch: req.body || {},
        actor: { uid: req.user!.uid, isAdmin: req.user!.isAdmin },
      });
      broadcastToAgents('workspace:refresh', { reason: 'call_updated' }, { notifyAllRefresh: true });
      res.json({ ok: true, callLog });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to update call log',
      });
    }
  }
);

app.get('/api/meetings', requireFirebaseAuth, async (_req: Request, res: Response) => {
  try {
    const meetings = await listPublicMeetings();
    res.json({ ok: true, meetings });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to load meetings',
    });
  }
});

app.post('/api/meetings', requireFirebaseAuth, async (req: Request, res: Response) => {
  try {
    const body = (req.body || {}) as {
      title?: string;
      durationMinutes?: number;
      scheduledAt?: number;
    };
    const meeting = await createMeetingRoom({
      title: String(body.title || '').trim(),
      durationMinutes: Number(body.durationMinutes || 30),
      scheduledAt: Number(body.scheduledAt || Date.now()),
      hostUid: req.user!.uid,
      hostName: req.user!.name || req.user!.email || 'Host',
    });
    await broadcastMeetingsRoomsUpdate();
    res.json({ ok: true, meeting });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Failed to create meeting room',
    });
  }
});

app.delete('/api/meetings/:id', requireFirebaseAuth, async (req: Request, res: Response) => {
  try {
    const roomId = String(req.params.id || '').trim();
    const { affectedSockets } = await deleteMeetingRoom({
      roomId,
      actorUid: req.user!.uid,
      isAdmin: Boolean(req.user!.isAdmin),
    });
    const endedBy = req.user!.name || req.user!.email || 'Host';
    for (const sock of affectedSockets) {
      sendWsPacket(sock, 'meeting:ended', { roomId, endedBy });
    }
    await broadcastMeetingsRoomsUpdate();
    res.json({ ok: true });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to delete meeting room';
    const status = message.includes('not found') ? 404 : message.includes('Only the meeting host') ? 403 : 400;
    res.status(status).json({ error: message });
  }
});

const buildHealthPayload = () => ({
  status: 'ok',
  service: 'voxcloud-whatsapp-crm',
  platform: process.env.SPACE_ID ? 'huggingface-space' : 'node',
  uptimeSec: Math.floor(process.uptime()),
  timestamp: Date.now(),
});

app.get('/api/health', (_req: Request, res: Response) => {
  res.json(buildHealthPayload());
});

app.get('/health', (_req: Request, res: Response) => {
  res.json(buildHealthPayload());
});

// Always return JSON for /api/* errors (including malformed JSON bodies or unmatched API routes)
app.use('/api', (_req: Request, res: Response) => {
  res.status(404).json({ ok: false, error: 'API endpoint not found' });
});

app.use((err: unknown, req: Request, res: Response, next: express.NextFunction) => {
  if (req.path.startsWith('/api/')) {
    const message = err instanceof Error ? err.message : 'Unexpected server error';
    if (!res.headersSent) {
      res.status(400).json({ ok: false, error: message });
    }
    return;
  }
  next(err);
});

// ---------------------------------------------------------------------------
// 6. Vite Dev Middleware / Production Static Serving
// ---------------------------------------------------------------------------
function startServer(): void {
  if (process.env.NODE_ENV !== 'production') {
    // Initialize Vite in the background so port 3000 starts serving /api/* & /webhook immediately
    // instead of returning proxy "Starting Server..." pages while Vite boots.
    let viteMiddleware: express.RequestHandler | null = null;
    const viteReadyPromise = import('vite')
      .then(({ createServer: createViteServer }) =>
        createViteServer({
          server: { middlewareMode: true },
          appType: 'spa',
        })
      )
      .then((vite) => {
        viteMiddleware = vite.middlewares as unknown as express.RequestHandler;
        return viteMiddleware;
      })
      .catch((err) => {
        console.error('Failed to initialize Vite dev middleware:', err);
        throw err;
      });

    app.use((req, res, next) => {
      if (viteMiddleware) {
        viteMiddleware(req, res, next);
        return;
      }
      void viteReadyPromise
        .then((mw) => mw(req, res, next))
        .catch((err) => next(err));
    });
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  let fallbackAttempted = false;
  server.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EADDRINUSE' && PORT !== 3000 && !process.env.SPACE_ID && !fallbackAttempted) {
      fallbackAttempted = true;
      console.warn(`Port ${PORT} is in use; falling back to port 3000.`);
      server.listen(3000, '0.0.0.0', () => {
        console.log('VoxCloud Express + WebSocket server running on fallback port 3000');
      });
      return;
    }
    console.error('VoxCloud server listen error:', err);
  });

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`VoxCloud Express + WebSocket server running on port ${PORT}`);
    void ensureActiveFlowHydrated();
    void ensureEmployeesHydrated();
    void ensureWorkspaceHydrated();
    void ensureWebhookHubHydrated();
  });

  const gracefulShutdown = (signal: string) => {
    console.log(`Received ${signal}; shutting down VoxCloud server cleanly...`);
    wss.clients.forEach((client) => {
      try {
        client.close(1001, 'Server restarting');
      } catch {
        // Ignore close errors
      }
    });
    server.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 5000).unref();
  };

  process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
  process.on('SIGINT', () => gracefulShutdown('SIGINT'));
}

startServer();
