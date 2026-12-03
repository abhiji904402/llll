import { GoogleGenAI, Type } from '@google/genai';
import type {
  AgentTeam,
  AiAutoReplyConfig,
  IvrFlow,
  KeywordAutoReplyRule,
} from '../src/types.ts';

export interface AutomationMatchResult {
  matched: boolean;
  source: 'keyword_rule' | 'gemini_ai' | 'human_fallback' | 'out_of_office' | 'no_match';
  replyText: string;
  mediaType?: 'text' | 'image' | 'video' | 'document';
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
}

let cachedAiClient: GoogleGenAI | null = null;
let cachedApiKey = '';

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY || '';
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error(
      'GEMINI_API_KEY is not configured on the server. Add your Gemini API key in Settings > Secrets.'
    );
  }
  if (!cachedAiClient || cachedApiKey !== apiKey) {
    cachedApiKey = apiKey;
    cachedAiClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return cachedAiClient;
}

export function isSafeRegexPattern(pattern: string): boolean {
  if (!pattern || pattern.length > 200) return false;
  // Block common catastrophic backtracking patterns (nested quantifiers)
  if (/(\+|\*|\{\d+,\d*\})\s*\)\s*(\+|\*|\?|\{)/.test(pattern)) {
    return false;
  }
  try {
    new RegExp(pattern, 'i');
    return true;
  } catch {
    return false;
  }
}

export function testKeywordRule(rule: KeywordAutoReplyRule, messageText: string): boolean {
  if (!rule.enabled) return false;
  const hasReplyContent = Boolean(
    (rule.replyText && rule.replyText.trim()) ||
      (rule.mediaUrl && rule.mediaUrl.trim()) ||
      (rule.mediaId && rule.mediaId.trim()) ||
      (rule.linkUrl && rule.linkUrl.trim())
  );
  if (!hasReplyContent) return false;
  const text = messageText.trim();
  if (!text) return false;
  const lower = text.toLowerCase();
  const normalizedExact = lower.replace(/^[.,!?;:'"()[\]\s]+|[.,!?;:'"()[\]\s]+$/g, '');
  const rawPattern = (rule.pattern || '').trim();
  if (!rawPattern) return false;

  if (rule.matchType === 'exact') {
    const terms = rawPattern
      .split(/[,;\n]+/)
      .map((t) => t.trim().toLowerCase())
      .filter(Boolean);
    return terms.some((term) => lower === term || normalizedExact === term);
  }

  if (rule.matchType === 'contains') {
    const terms = rawPattern
      .split(/[,;\n]+/)
      .map((t) => t.trim().toLowerCase())
      .filter(Boolean);
    return terms.some((term) => lower.includes(term));
  }

  if (rule.matchType === 'regex') {
    if (!isSafeRegexPattern(rawPattern)) return false;
    try {
      const rx = new RegExp(rawPattern, 'i');
      return rx.test(text.slice(0, 1000));
    } catch {
      return false;
    }
  }

  return false;
}

export async function generateGeminiAutoReply(params: {
  messageText: string;
  contactName: string;
  aiConfig: AiAutoReplyConfig;
}): Promise<{
  reply: string;
  detectedIntent: string;
  confidence: number;
  shouldEscalate: boolean;
  routeTeam: AgentTeam;
}> {
  const ai = getGeminiClient();

  const toneGuide =
    params.aiConfig.tone === 'friendly'
      ? 'Warm, approachable, and helpful.'
      : params.aiConfig.tone === 'concise'
      ? 'Short, direct, under 2 sentences.'
      : 'Polite, clear, enterprise-professional.';

  const systemInstruction = [
    'You are a WhatsApp Business customer communication assistant for VoxCloud CRM.',
    `Tone: ${toneGuide}`,
    'Keep replies concise for WhatsApp (max 3 short sentences, no markdown code fences).',
    'Use ONLY the business context provided below. If the question cannot be answered confidently from the business context or the customer is upset / asks for a human, set shouldEscalate to true.',
    `Business Context:\n${params.aiConfig.businessContext || 'General customer support and sales inquiries.'}`,
  ].join('\n\n');

  const response = await ai.models.generateContent({
    model: 'gemini-2.5-flash',
    contents: `Customer Name: ${params.contactName || 'Customer'}\nIncoming WhatsApp Message: ${params.messageText.slice(0, 1500)}`,
    config: {
      systemInstruction,
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          reply: {
            type: Type.STRING,
            description: 'Concise WhatsApp reply message addressed helpfully to the customer.',
          },
          detectedIntent: {
            type: Type.STRING,
            description: 'Short 2-4 word intent label (e.g., Pricing Inquiry, Order Status, Human Handoff).',
          },
          confidence: {
            type: Type.NUMBER,
            description: 'Confidence score from 0.0 to 1.0.',
          },
          shouldEscalate: {
            type: Type.BOOLEAN,
            description: 'True if the customer needs a human agent or context does not cover the answer.',
          },
          routeTeam: {
            type: Type.STRING,
            description: 'Suggested team: Sales, Support, or General.',
          },
        },
        required: ['reply', 'detectedIntent', 'confidence', 'shouldEscalate', 'routeTeam'],
      },
    },
  });

  const rawText = (response.text || '{}')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  let parsed: {
    reply?: string;
    detectedIntent?: string;
    confidence?: number;
    shouldEscalate?: boolean;
    routeTeam?: string;
  } = {};

  try {
    parsed = JSON.parse(rawText) as typeof parsed;
  } catch {
    parsed = {
      reply: params.aiConfig.fallbackMessage,
      detectedIntent: 'General Inquiry',
      confidence: 0.3,
      shouldEscalate: true,
      routeTeam: 'Support',
    };
  }

  const team: AgentTeam =
    parsed.routeTeam === 'Sales' || parsed.routeTeam === 'Support' || parsed.routeTeam === 'General'
      ? parsed.routeTeam
      : 'General';

  return {
    reply: (parsed.reply || '').trim() || params.aiConfig.fallbackMessage,
    detectedIntent: parsed.detectedIntent || 'General Inquiry',
    confidence: typeof parsed.confidence === 'number' ? Math.max(0, Math.min(1, parsed.confidence)) : 0.7,
    shouldEscalate: Boolean(parsed.shouldEscalate),
    routeTeam: team,
  };
}

export async function evaluateKeywordAndAiBot(params: {
  flow: IvrFlow;
  messageText: string;
  contactName: string;
  withinBusinessHours: boolean;
}): Promise<AutomationMatchResult> {
  const { flow, messageText, contactName, withinBusinessHours } = params;
  const aiConfig = flow.aiAutoReply;
  const rules = [...(flow.keywordRules || [])].sort((a, b) => (a.priority || 0) - (b.priority || 0));

  // 1. Business Hours Out-of-Office Check
  if ((flow.businessHours?.enabled || aiConfig?.activeHoursOnly) && !withinBusinessHours) {
    return {
      matched: true,
      source: 'out_of_office',
      replyText:
        flow.outOfOfficeMessage ||
        'Thanks for messaging us! Our team is currently outside business hours and will respond first thing next business day.',
      detectedIntent: 'After Hours',
      confidence: 1,
    };
  }

  // 2. Explicit Human Escalation Keywords Check
  const lowerMsg = messageText.trim().toLowerCase();
  const escalateTerms = (aiConfig?.escalateKeywords || [])
    .map((k) => k.trim().toLowerCase())
    .filter(Boolean);
  if (
    aiConfig?.fallbackToHuman &&
    escalateTerms.length > 0 &&
    escalateTerms.some((term) => lowerMsg.includes(term))
  ) {
    return {
      matched: true,
      source: 'human_fallback',
      replyText:
        aiConfig.fallbackMessage ||
        'Connecting you to a live human specialist right now. An agent will reply shortly.',
      detectedIntent: 'Human Agent Requested',
      confidence: 1,
      routeToTeam: 'Support',
      escalateToHuman: true,
    };
  }

  // 3. Keyword Rules (Exact / Contains / Regex)
  for (const rule of rules) {
    if (testKeywordRule(rule, messageText)) {
      const cleanLink = (rule.linkUrl || '').trim();
      const baseText = (rule.replyText || '').trim();
      const linkLine = cleanLink
        ? rule.linkTitle?.trim()
          ? `${rule.linkTitle.trim()}: ${cleanLink}`
          : cleanLink
        : '';
      const combinedReply =
        cleanLink && !baseText.includes(cleanLink)
          ? baseText
            ? `${baseText}\n${linkLine}`
            : linkLine
          : baseText;
      return {
        matched: true,
        source: 'keyword_rule',
        replyText: combinedReply,
        mediaType: rule.mediaType || 'text',
        mediaUrl: rule.mediaUrl?.trim() || undefined,
        mediaId: rule.mediaId?.trim() || undefined,
        mediaName: rule.mediaName?.trim() || undefined,
        linkUrl: cleanLink || undefined,
        linkTitle: rule.linkTitle?.trim() || undefined,
        matchedRuleId: rule.id,
        matchedRuleLabel: rule.label,
        matchType: rule.matchType,
        detectedIntent: rule.label,
        confidence: 1,
        routeToTeam: rule.routeTeam || undefined,
      };
    }
  }

  // 4. Gemini AI Intent Auto-Reply
  if (aiConfig?.enabled) {
    try {
      const aiResult = await generateGeminiAutoReply({
        messageText,
        contactName,
        aiConfig,
      });

      if ((aiResult.shouldEscalate || aiResult.confidence < 0.45) && aiConfig.fallbackToHuman) {
        return {
          matched: true,
          source: 'human_fallback',
          replyText:
            aiConfig.fallbackMessage ||
            'Let me connect you with one of our human specialists so you get an accurate answer right away.',
          detectedIntent: aiResult.detectedIntent,
          confidence: aiResult.confidence,
          routeToTeam: aiResult.routeTeam,
          escalateToHuman: true,
        };
      }

      return {
        matched: true,
        source: 'gemini_ai',
        replyText: aiResult.reply,
        detectedIntent: aiResult.detectedIntent,
        confidence: aiResult.confidence,
        routeToTeam: aiResult.routeTeam,
        escalateToHuman: aiResult.shouldEscalate,
      };
    } catch (err) {
      const errMessage = err instanceof Error ? err.message : 'Gemini AI auto-reply failed';
      return {
        matched: false,
        source: 'no_match',
        replyText: '',
        error: errMessage,
      };
    }
  }

  return {
    matched: false,
    source: 'no_match',
    replyText: '',
  };
}
