export type UserRole = 'super_admin' | 'team_lead' | 'agent';
export type AgentTeam = 'Sales' | 'Support' | 'General';
export type AgentStatus = 'online' | 'busy' | 'offline';
export type LeadStage = 'New' | 'Qualified' | 'Proposal' | 'Won' | 'Lost';
export type CallPermissionStatus = 'none' | 'requested' | 'granted' | 'expired';
export type ConversationStatus = 'open' | 'resolved';
export type MessageDirection = 'inbound' | 'outbound' | 'internal_note' | 'call_event';
export type MessageType =
  | 'text'
  | 'image'
  | 'video'
  | 'document'
  | 'audio'
  | 'interactive'
  | 'template'
  | 'call_permission'
  | 'call_log';
export type MessageStatus = 'sent' | 'delivered' | 'read' | 'failed' | 'received' | 'note';
export type CallDirection = 'inbound' | 'outbound';
export type CallStatus = 'ringing' | 'answered' | 'missed' | 'rejected' | 'ended';
export type ActiveTab =
  | 'inbox'
  | 'meetings'
  | 'templates'
  | 'contacts'
  | 'calls'
  | 'flows'
  | 'campaigns'
  | 'team'
  | 'analytics'
  | 'hub'
  | 'settings';

export interface MeetingParticipant {
  peerId: string;
  uid: string;
  name: string;
  role?: UserRole;
  avatarUrl?: string;
  isAudioMuted: boolean;
  isVideoMuted: boolean;
  isScreenSharing: boolean;
  joinedAt?: number;
}

export interface MeetingChatMessage {
  id: string;
  senderPeerId: string;
  senderUid: string;
  senderName: string;
  text: string;
  time: number;
}

export interface MeetingRoom {
  id: string;
  code: string;
  title: string;
  scheduledAt: number;
  durationMinutes: number;
  hostName: string;
  hostUid: string;
  status: 'scheduled' | 'live' | 'ended';
  participantsCount: number;
  participants?: MeetingParticipant[];
}

export interface AgentProfile {
  uid: string;
  displayName: string;
  avatarUrl?: string;
  role: UserRole;
  team: AgentTeam;
  status: AgentStatus;
  activeChatCount: number;
  resolvedCount: number;
  callsHandled: number;
  avgFirstResponseSec?: number;
  memberIds: string[];
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface OrderRecord {
  id: string;
  title: string;
  amount: string;
  status: string;
  date: string;
}

export interface Contact {
  id: string;
  ownerId: string;
  memberIds: string[];
  phone: string;
  name: string;
  company?: string;
  avatarUrl?: string;
  tags: string[];
  leadStage: LeadStage;
  customFields?: Record<string, string>;
  orderHistory?: OrderRecord[];
  callPermissionStatus: CallPermissionStatus;
  callPermissionExpiresAt?: number;
  whatsappAccountId?: string;
  phoneNumberId?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface Conversation {
  id: string;
  ownerId: string;
  memberIds: string[];
  contactId: string;
  contactPhone: string;
  contactName: string;
  assignedAgentId?: string;
  assignedAgentName?: string;
  assignedTeam: AgentTeam;
  status: ConversationStatus;
  unreadCount: number;
  lastMessagePreview: string;
  lastMessageAt: number;
  lastInboundAt: number;
  firstResponseSec?: number;
  whatsappAccountId?: string;
  phoneNumberId?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface InteractivePayload {
  kind: 'button' | 'list' | 'call_permission';
  header?: string;
  footer?: string;
  buttons?: { id: string; title: string }[];
  listTitle?: string;
  rows?: { id: string; title: string; description?: string }[];
  selectedOptionId?: string;
  selectedOptionTitle?: string;
  replyToMessageId?: string;
  replyToBody?: string;
  replyToSender?: string;
}

export interface Message {
  id: string;
  ownerId: string;
  memberIds: string[];
  conversationId: string;
  direction: MessageDirection;
  type: MessageType;
  body: string;
  mediaUrl?: string;
  mediaId?: string;
  mediaName?: string;
  interactiveData?: InteractivePayload;
  waMessageId?: string;
  status: MessageStatus;
  errorMessage?: string;
  senderId: string;
  senderName: string;
  timestamp: number;
  whatsappAccountId?: string;
  phoneNumberId?: string;
  createdAt?: unknown;
}

export interface CallLog {
  id: string;
  ownerId: string;
  memberIds: string[];
  callId: string;
  contactId?: string;
  contactPhone: string;
  contactName: string;
  agentId?: string;
  agentName?: string;
  direction: CallDirection;
  status: CallStatus;
  durationSec: number;
  startedAt: number;
  endedAt?: number;
  recordingUrl?: string;
  notes?: string;
  whatsappAccountId?: string;
  phoneNumberId?: string;
  createdAt?: unknown;
}

export type TemplateStatus =
  | 'APPROVED'
  | 'PENDING'
  | 'REJECTED'
  | 'PAUSED'
  | 'DISABLED'
  | 'IN_APPEAL'
  | 'PENDING_DELETION'
  | 'FLAGGED';

export interface TemplateButton {
  type: 'QUICK_REPLY' | 'URL' | 'PHONE_NUMBER' | 'COPY_CODE';
  text: string;
  url?: string;
  phone_number?: string;
  example?: string;
}

export interface MessageTemplate {
  id: string;
  ownerId: string;
  memberIds: string[];
  metaTemplateId?: string;
  name: string;
  category: 'MARKETING' | 'UTILITY' | 'AUTHENTICATION';
  language: string;
  status: TemplateStatus;
  rejectedReason?: string;
  qualityScore?: 'GREEN' | 'YELLOW' | 'RED' | 'UNKNOWN';
  headerFormat?: 'NONE' | 'TEXT' | 'IMAGE' | 'VIDEO' | 'DOCUMENT' | 'LOCATION';
  bodyText: string;
  headerText?: string;
  footerText?: string;
  buttons?: TemplateButton[];
  sampleValues?: string[];
  variableCount: number;
  whatsappAccountId?: string;
  createdAt?: unknown;
}

export interface WhatsAppBusinessProfile {
  about: string;
  address: string;
  description: string;
  email: string;
  vertical: string;
  websites: string[];
  profilePictureUrl?: string;
}

export interface BroadcastCampaign {
  id: string;
  ownerId: string;
  memberIds: string[];
  name: string;
  templateName: string;
  targetSummary?: string;
  recipientCount: number;
  sentCount: number;
  deliveredCount: number;
  readCount: number;
  failedCount: number;
  status: 'scheduled' | 'running' | 'completed' | 'failed';
  scheduledAt?: number;
  whatsappAccountId?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export type FlowNodeKind =
  | 'trigger'
  | 'business_hours'
  | 'interactive_buttons'
  | 'interactive_list'
  | 'send_document'
  | 'route_team'
  | 'send_text';

export interface FlowNode {
  id: string;
  kind: FlowNodeKind;
  label: string;
  x: number;
  y: number;
  config: {
    keywords?: string[];
    bodyText?: string;
    buttons?: { id: string; title: string }[];
    listButtonText?: string;
    listRows?: { id: string; title: string; description?: string }[];
    documentUrl?: string;
    documentName?: string;
    targetTeam?: AgentTeam;
    startHour?: string;
    endHour?: string;
    timezone?: string;
    outOfOfficeText?: string;
  };
}

export interface FlowEdge {
  id: string;
  source: string;
  target: string;
  conditionLabel?: string;
  optionId?: string;
}

export type KeywordMatchType = 'exact' | 'contains' | 'regex';
export type AutoReplyMediaType = 'text' | 'image' | 'video' | 'document';

export interface KeywordAutoReplyRule {
  id: string;
  label: string;
  matchType: KeywordMatchType;
  pattern: string;
  replyText: string;
  mediaType?: AutoReplyMediaType;
  mediaUrl?: string;
  mediaId?: string;
  mediaName?: string;
  linkUrl?: string;
  linkTitle?: string;
  routeTeam?: AgentTeam | '';
  enabled: boolean;
  priority: number;
}

export interface AiAutoReplyConfig {
  enabled: boolean;
  businessContext: string;
  tone: 'professional' | 'friendly' | 'concise';
  activeHoursOnly: boolean;
  fallbackToHuman: boolean;
  fallbackMessage: string;
  escalateKeywords: string[];
}

export interface GreetingMessageConfig {
  enabled: boolean;
  message: string;
  mediaType?: AutoReplyMediaType;
  mediaUrl?: string;
  mediaId?: string;
  mediaName?: string;
  linkUrl?: string;
  linkTitle?: string;
  /** -1 = first time ever, 24 = once every 24h, 168 = once every 7 days, 0 = every new chat */
  cooldownHours: number;
  autoAssignRoundRobin?: boolean;
}

export interface IvrFlow {
  id: string;
  ownerId: string;
  memberIds: string[];
  name: string;
  enabled: boolean;
  triggerKeywords: string[];
  businessHours: {
    enabled: boolean;
    startHour: string;
    endHour: string;
    days: string[];
    timezone: string;
  };
  outOfOfficeMessage: string;
  nodes: FlowNode[];
  edges: FlowEdge[];
  keywordRules?: KeywordAutoReplyRule[];
  aiAutoReply?: AiAutoReplyConfig;
  greetingMessage?: GreetingMessageConfig;
  whatsappAccountId?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface EmployeeRecord {
  uid: string;
  displayName: string;
  phone: string;
  role: UserRole;
  team: AgentTeam;
  status: AgentStatus;
  active: boolean;
  hasPassword: boolean;
  lastLoginAt?: number;
  createdAt: number;
  updatedAt: number;
  activeChatCount?: number;
  resolvedCount?: number;
  callsHandled?: number;
  messagesSent?: number;
  transfersMade?: number;
}

export type ActivityLogType =
  | 'employee_created'
  | 'employee_updated'
  | 'employee_password_set'
  | 'employee_login'
  | 'chat_assigned'
  | 'chat_transferred'
  | 'chat_resolved'
  | 'chat_reopened'
  | 'message_sent'
  | 'call_logged'
  | 'greeting_sent';

export interface ActivityLog {
  id: string;
  type: ActivityLogType;
  actorId: string;
  actorName: string;
  actorRole: UserRole;
  targetId?: string;
  targetName?: string;
  conversationId?: string;
  contactName?: string;
  contactPhone?: string;
  details: string;
  timestamp: number;
}

export interface WorkspaceSessionUser {
  uid: string;
  displayName: string;
  email: string;
  phone?: string;
  role: UserRole;
  team: AgentTeam;
  status: AgentStatus;
  authMethod: 'google' | 'employee_password';
  isAdmin: boolean;
}

export interface WorkspaceSettings {
  id: string;
  ownerId: string;
  memberIds: string[];
  phoneNumberId?: string;
  wabaId?: string;
  displayPhoneNumber?: string;
  verifiedName?: string;
  qualityRating: 'GREEN' | 'YELLOW' | 'RED' | 'UNKNOWN';
  connectionStatus: 'connected' | 'simulator' | 'error';
  roundRobinEnabled: boolean;
  apiMessagesToday: number;
  whatsappAccountId?: string;
  updatedAt?: unknown;
}

export interface WhatsAppAccountSummary {
  id: string;
  label: string;
  phoneNumberId: string;
  wabaId?: string;
  displayPhoneNumber?: string;
  verifiedName?: string;
  qualityRating?: 'GREEN' | 'YELLOW' | 'RED' | 'UNKNOWN';
  isActive: boolean;
  hasAccessToken: boolean;
  graphApiVersion?: string;
}

export interface MetaServerStatus {
  mode: 'live' | 'simulator';
  phoneNumberId: string;
  wabaId: string;
  hasAccessToken: boolean;
  maskedAccessToken: string;
  hasAppSecret: boolean;
  maskedAppSecret?: string;
  hasVerifyToken: boolean;
  maskedVerifyToken?: string;
  webhookUrl: string;
  graphApiVersion: string;
  displayPhoneNumber?: string;
  verifiedName?: string;
  qualityRating?: string;
  nameStatus?: string;
  source: 'env' | 'runtime' | 'unconfigured';
  activeAccountId?: string;
  activeAccountLabel?: string;
}

export interface IncomingCallOffer {
  callId: string;
  fromPhone: string;
  fromName: string;
  sdpOffer: string;
  direction: CallDirection;
  isSimulated: boolean;
  receivedAt: number;
}
