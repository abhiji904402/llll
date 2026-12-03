import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import type { User } from 'firebase/auth';
import {
  BOOTSTRAPPED_ADMIN_EMAIL,
  db,
  handleFirestoreError,
  isFirestoreQuotaExceeded,
  OperationType,
} from './firebase';
import type { IvrFlow } from '../types';

export const AVATAR_PRIYA = '/src/assets/images/avatar_agent_priya_1795780258674.jpg';
export const AVATAR_ROHAN = '/src/assets/images/avatar_agent_rohan_1795780254217.jpg';
export const AVATAR_ANANYA = '/src/assets/images/avatar_customer_ananya_1795780255067.jpg';

const MOCK_PHONES = new Set(['919820144210', '919811772390', '14158904412']);
const MOCK_CONTACT_ID_RE = /^ct_(ananya|vikram|meera)_/;
const MOCK_CONV_ID_RE = /^conv_(ananya|vikram|meera)_/;
const MOCK_MSG_ID_RE = /^msg_[1-8]_/;
const MOCK_CALL_ID_RE = /^call_[1-3]_/;
const MOCK_CAMP_ID_RE = /^camp_q4_/;
const MOCK_AGENT_ID_RE = /^agent_(priya|rohan)_/;
const MOCK_TEMPLATE_ID_RE = /^tpl_(demo|catalog|ticket)_/;

function normalizeDigits(phone: unknown): string {
  return String(phone || '').replace(/[^\d]/g, '');
}

async function safeDelete(colName: string, docId: string): Promise<void> {
  try {
    await deleteDoc(doc(db, colName, docId));
  } catch {
    // Non-admin roles do not have delete permission per firestore.rules; skip safely.
  }
}

/**
 * Permanently removes any previously auto-seeded mock chats, contacts, messages,
 * call logs, campaigns, demo templates, and mock peer agents while leaving all
 * real user-created conversations and contacts untouched.
 */
async function purgeSeededMockData(uid: string): Promise<void> {
  const memberQuery = (colName: string) =>
    query(collection(db, colName), where('memberIds', 'array-contains', uid));

  const mockConvIds = new Set<string>();

  try {
    const convSnap = await getDocs(memberQuery('conversations'));
    for (const d of convSnap.docs) {
      const data = d.data() as { contactPhone?: string; contactId?: string };
      const digits = normalizeDigits(data.contactPhone);
      if (
        MOCK_CONV_ID_RE.test(d.id) ||
        MOCK_PHONES.has(digits) ||
        (data.contactId && MOCK_CONTACT_ID_RE.test(data.contactId))
      ) {
        mockConvIds.add(d.id);
      }
    }
  } catch {
    // Ignore if unavailable
  }

  // 1. Delete mock messages first
  try {
    const msgSnap = await getDocs(memberQuery('messages'));
    for (const d of msgSnap.docs) {
      const data = d.data() as { conversationId?: string; waMessageId?: string };
      if (
        MOCK_MSG_ID_RE.test(d.id) ||
        (data.conversationId && mockConvIds.has(data.conversationId)) ||
        (typeof data.waMessageId === 'string' && data.waMessageId.startsWith('wamid.SEED_'))
      ) {
        await safeDelete('messages', d.id);
      }
    }
  } catch {
    // Ignore
  }

  // 2. Delete mock conversations
  for (const convId of mockConvIds) {
    await safeDelete('conversations', convId);
  }

  // 3. Delete mock contacts
  try {
    const contactSnap = await getDocs(memberQuery('contacts'));
    for (const d of contactSnap.docs) {
      const data = d.data() as { phone?: string };
      if (MOCK_CONTACT_ID_RE.test(d.id) || MOCK_PHONES.has(normalizeDigits(data.phone))) {
        await safeDelete('contacts', d.id);
      }
    }
  } catch {
    // Ignore
  }

  // 4. Delete mock call logs
  try {
    const callSnap = await getDocs(memberQuery('call_logs'));
    for (const d of callSnap.docs) {
      const data = d.data() as { callId?: string; contactPhone?: string };
      if (
        MOCK_CALL_ID_RE.test(d.id) ||
        (typeof data.callId === 'string' && data.callId.startsWith('wacid.SEED_')) ||
        MOCK_PHONES.has(normalizeDigits(data.contactPhone))
      ) {
        await safeDelete('call_logs', d.id);
      }
    }
  } catch {
    // Ignore
  }

  // 5. Delete mock campaigns
  try {
    const campSnap = await getDocs(memberQuery('campaigns'));
    for (const d of campSnap.docs) {
      if (MOCK_CAMP_ID_RE.test(d.id)) {
        await safeDelete('campaigns', d.id);
      }
    }
  } catch {
    // Ignore
  }

  // 6. Delete mock non-Meta demo templates (preserve hello_world & real synced Meta templates)
  try {
    const tplSnap = await getDocs(memberQuery('templates'));
    for (const d of tplSnap.docs) {
      if (MOCK_TEMPLATE_ID_RE.test(d.id)) {
        await safeDelete('templates', d.id);
      }
    }
  } catch {
    // Ignore
  }

  // 7. Delete mock peer agent profiles (Priya Menon, Rohan Kulkarni)
  try {
    const userSnap = await getDocs(memberQuery('users'));
    for (const d of userSnap.docs) {
      if (d.id !== uid && MOCK_AGENT_ID_RE.test(d.id)) {
        await safeDelete('users', d.id);
      }
    }
  } catch {
    // Ignore
  }
}

export function buildDefaultIvrFlow(ownerId: string, memberIds: string[]): Omit<IvrFlow, 'createdAt' | 'updatedAt'> {
  return {
    id: `flow_welcome_${ownerId.slice(0, 8)}`,
    ownerId,
    memberIds,
    name: 'Primary WhatsApp Reception IVR',
    enabled: true,
    triggerKeywords: ['hi', 'hello', 'menu', 'start', 'help'],
    businessHours: {
      enabled: true,
      startHour: '00:00',
      endHour: '23:59',
      days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
      timezone: 'Asia/Kolkata',
    },
    outOfOfficeMessage:
      'Thank you for messaging VoxCloud. Our agents are currently offline (Mon–Sat, 09:00–19:00 IST). We have logged your inquiry and will reply first thing in the morning.',
    greetingMessage: {
      enabled: true,
      message:
        'Namaste {name}! Welcome to our WhatsApp Business Desk. Thank you for reaching out — please tell us how we can help you today and our team will respond right away.',
      cooldownHours: 24,
      autoAssignRoundRobin: true,
    },
    nodes: [
      {
        id: 'node_trigger',
        kind: 'trigger',
        label: 'Inbound Keyword Trigger',
        x: 40,
        y: 160,
        config: {
          keywords: ['hi', 'hello', 'menu', 'start'],
        },
      },
      {
        id: 'node_hours',
        kind: 'business_hours',
        label: 'Business Hours Gate',
        x: 310,
        y: 160,
        config: {
          startHour: '09:00',
          endHour: '19:00',
          timezone: 'Asia/Kolkata',
          outOfOfficeText:
            'Thanks for reaching out! Our desk is currently closed. We will reply at 9:00 AM.',
        },
      },
      {
        id: 'node_menu',
        kind: 'interactive_buttons',
        label: 'Welcome Reply Buttons',
        x: 590,
        y: 150,
        config: {
          bodyText:
            'Welcome to VoxCloud Enterprise Desk! Choose a department below and we will connect you right away.',
          buttons: [
            { id: 'opt_sales', title: '1. Sales' },
            { id: 'opt_support', title: '2. Support' },
            { id: 'opt_catalog', title: '3. Catalog' },
          ],
        },
      },
      {
        id: 'node_sales',
        kind: 'route_team',
        label: 'Route to Sales Team',
        x: 910,
        y: 35,
        config: {
          targetTeam: 'Sales',
          bodyText:
            'Routing you to an available Sales Advisor via Round-Robin. Expect a reply in under 2 minutes.',
        },
      },
      {
        id: 'node_support',
        kind: 'route_team',
        label: 'Route to Support Team',
        x: 910,
        y: 175,
        config: {
          targetTeam: 'Support',
          bodyText:
            'Your request has been prioritized in our Technical Support queue. An engineer is joining shortly.',
        },
      },
      {
        id: 'node_catalog',
        kind: 'send_document',
        label: 'Auto-Send PDF Catalog',
        x: 910,
        y: 315,
        config: {
          documentName: 'VoxCloud_Enterprise_Catalog_2026.pdf',
          documentUrl:
            'https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf',
          bodyText:
            'Here is our 2026 Enterprise Product & Pricing Catalog PDF. Reply anytime to book a call.',
        },
      },
    ],
    edges: [
      { id: 'e1', source: 'node_trigger', target: 'node_hours', conditionLabel: 'Match' },
      { id: 'e2', source: 'node_hours', target: 'node_menu', conditionLabel: 'Open' },
      {
        id: 'e3',
        source: 'node_menu',
        target: 'node_sales',
        conditionLabel: '1. Sales',
        optionId: 'opt_sales',
      },
      {
        id: 'e4',
        source: 'node_menu',
        target: 'node_support',
        conditionLabel: '2. Support',
        optionId: 'opt_support',
      },
      {
        id: 'e5',
        source: 'node_menu',
        target: 'node_catalog',
        conditionLabel: '3. Catalog',
        optionId: 'opt_catalog',
      },
    ],
  };
}

export async function ensureWorkspaceBootstrapped(user: User): Promise<void> {
  if (isFirestoreQuotaExceeded()) return;

  const uid = user.uid;
  const bootstrapDoneKey = `voxcloud_ws_bootstrapped_v2_${uid}`;
  try {
    if (typeof window !== 'undefined' && window.localStorage.getItem(bootstrapDoneKey) === '1') {
      // Workspace was already bootstrapped on this device; skip redundant collection scans to preserve Firestore quota.
      return;
    }
  } catch {
    // Ignore storage access restrictions inside sandboxed iframes
  }

  const isBootstrappedAdmin =
    Boolean(user.emailVerified) && user.email === BOOTSTRAPPED_ADMIN_EMAIL;
  const memberIds = [uid];
  const displayName = user.displayName || user.email?.split('@')[0] || 'Workspace Agent';
  const avatarUrl = user.photoURL || AVATAR_ROHAN;
  const shortId = uid.slice(0, 8);

  // 1. Ensure current user profile & isolated private email record exist
  const userRef = doc(db, 'users', uid);
  try {
    const snap = await getDoc(userRef);
    if (!snap.exists()) {
      await setDoc(userRef, {
        uid,
        displayName: displayName.slice(0, 100),
        avatarUrl,
        role: isBootstrappedAdmin ? 'super_admin' : 'agent',
        team: 'Sales',
        status: 'online',
        activeChatCount: 0,
        resolvedCount: 0,
        callsHandled: 0,
        avgFirstResponseSec: 0,
        memberIds,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await setDoc(
        doc(db, 'users', uid, 'private', 'info'),
        {
          uid,
          email: user.email || 'agent@voxcloud.local',
          updatedAt: serverTimestamp(),
        },
        { merge: false }
      );
    } else {
      const existing = snap.data() as {
        activeChatCount?: number;
        resolvedCount?: number;
        callsHandled?: number;
        avgFirstResponseSec?: number;
      };
      if (
        existing.activeChatCount === 2 &&
        existing.resolvedCount === 14 &&
        existing.callsHandled === 9 &&
        existing.avgFirstResponseSec === 42
      ) {
        await updateDoc(userRef, {
          activeChatCount: 0,
          resolvedCount: 0,
          callsHandled: 0,
          updatedAt: serverTimestamp(),
        }).catch(() => undefined);
      }
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `users/${uid}`);
    if (isFirestoreQuotaExceeded()) return;
  }

  // 2. One-time purge of legacy seeded mock data
  const purgeKey = `voxcloud_mock_purged_v1_${uid}`;
  let alreadyPurged = false;
  try {
    alreadyPurged = typeof window !== 'undefined' && window.localStorage.getItem(purgeKey) === '1';
  } catch {
    alreadyPurged = false;
  }
  if (!alreadyPurged && !isFirestoreQuotaExceeded()) {
    await purgeSeededMockData(uid);
    try {
      if (typeof window !== 'undefined') window.localStorage.setItem(purgeKey, '1');
    } catch {
      // Ignore storage error
    }
  }

  if (isFirestoreQuotaExceeded()) return;

  // 3. Ensure Meta's built-in hello_world template exists if user has no templates yet
  try {
    const tplSnap = await getDocs(
      query(collection(db, 'templates'), where('memberIds', 'array-contains', uid))
    );
    if (tplSnap.empty) {
      const helloId = `tpl_hello_world_${shortId}`;
      await setDoc(doc(db, 'templates', helloId), {
        id: helloId,
        ownerId: uid,
        memberIds,
        name: 'hello_world',
        category: 'UTILITY',
        language: 'en_US',
        status: 'APPROVED',
        headerText: 'Hello World',
        bodyText:
          'Welcome and congratulations!! This message demonstrates your ability to send a WhatsApp message notification from the Cloud API, hosted by Meta.',
        footerText: 'WhatsApp Business Platform sample message',
        variableCount: 0,
        createdAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'templates');
    if (isFirestoreQuotaExceeded()) return;
  }

  // 4. Ensure a default Visual IVR Flow exists if user has none yet
  try {
    const flowSnap = await getDocs(
      query(collection(db, 'flows'), where('memberIds', 'array-contains', uid))
    );
    if (flowSnap.empty) {
      const defaultFlow = buildDefaultIvrFlow(uid, memberIds);
      await setDoc(doc(db, 'flows', defaultFlow.id), {
        ...defaultFlow,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'flows');
    if (isFirestoreQuotaExceeded()) return;
  }

  // 5. Ensure Non-Secret Workspace Settings exist if user has none yet
  try {
    const settingsSnap = await getDocs(
      query(collection(db, 'settings'), where('memberIds', 'array-contains', uid))
    );
    if (settingsSnap.empty) {
      const settingsId = `ws_${shortId}`;
      await setDoc(doc(db, 'settings', settingsId), {
        id: settingsId,
        ownerId: uid,
        memberIds,
        phoneNumberId: '',
        wabaId: '',
        displayPhoneNumber: '',
        verifiedName: 'VoxCloud Desk',
        qualityRating: 'UNKNOWN',
        connectionStatus: 'simulator',
        roundRobinEnabled: true,
        apiMessagesToday: 0,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'settings');
    if (isFirestoreQuotaExceeded()) return;
  }

  try {
    if (typeof window !== 'undefined' && !isFirestoreQuotaExceeded()) {
      window.localStorage.setItem(bootstrapDoneKey, '1');
    }
  } catch {
    // Ignore storage error
  }
}
