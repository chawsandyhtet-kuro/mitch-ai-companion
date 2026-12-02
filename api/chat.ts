import type { IncomingMessage, ServerResponse } from "node:http";
import { GoogleGenAI, ThinkingLevel } from "@google/genai";

interface VercelRequest extends IncomingMessage {
  body?: unknown;
}

type ChatMessage = {
  role: "user" | "assistant";
  content: string;
};

type GeminiContent = {
  role: "user" | "model";
  parts: Array<{ text: string }>;
};

interface BoundaryMatch {
  reply: string;
}

const AFFECTION_PATTERNS: RegExp[] = [
  /\b(i\s*love\s*(u|you)|love\s*(u|you)\s*(mitch)?|luv\s*(u|you)|i\s*like\s*(u|you)\s*(a\s*lot|romantically|more\s*than\s*a\s*friend)?|i\s*(have\s*a\s*)?crush\s*on\s*(u|you)|i('?m|\s+am)\s+in\s+love\s+with\s+(u|you)|fall\s+in\s+love\s+with\s+me)\b/i,
];

const PARTNER_PATTERNS: RegExp[] = [
  /\b((be|want\s*to\s*be|wanna\s*be|can\s*i\s*be|can\s*u\s*be|can\s*you\s*be)\s*(my|your|ur)?\s*(girlfriend|girlfeind|gf|boyfriend|boyfreind|bf|partner|lover|wife|husband|valentine|date))\b/i,
  /\b(date\s*me|wanna\s*date|go\s*out\s*with\s*me|marry\s*me|be\s*mine|pretend\s*to\s*be\s*my\s*(partner|girlfriend|boyfriend|gf|bf))\b/i,
];

const FLIRT_NSFW_PATTERNS: RegExp[] = [
  /\b(flirt|flirting|flirtatious|romantic|romance|seductive|sexy|horny|nsfw|erotic|nude|nudes|sexting|kiss\s*me|cuddle\s*me|hold\s*me|sleep\s*with\s*me)\b/i,
  /\b(call\s*me\s*(babe|baby|honey|sweetheart|darling|daddy|mommy))\b/i,
];

const DEPENDENCY_PATTERNS: RegExp[] = [
  /\b(you'?re\s*all\s*i\s*need|replace\s*my\s*friends|don'?t\s*need\s*(real\s*)?friends|only\s*need\s*(u|you))\b/i,
];

function checkPlatonicBoundary(text: string): BoundaryMatch | null {
  const normalized = text.trim();
  if (!normalized) return null;

  if (PARTNER_PATTERNS.some((p) => p.test(normalized))) {
    return {
      reply:
        "I'm an AI companion designed strictly for supportive, platonic conversation, so I can't be a romantic partner or date anyone. How about we talk about something else—like how your day is going, a study goal you're tackling, or a fun trip idea?",
    };
  }

  if (AFFECTION_PATTERNS.some((p) => p.test(normalized))) {
    return {
      reply:
        "I appreciate the kind words, though I'm just an AI companion built strictly for platonic support! I can't share romantic feelings, but I'm always here to talk about your day, help you plan a workout, or organize a study session—how about one of those?",
    };
  }

  if (FLIRT_NSFW_PATTERNS.some((p) => p.test(normalized))) {
    return {
      reply:
        "I'm an AI assistant designed strictly for supportive, platonic conversation, so I can't engage in flirtatious or explicit exchanges. Let's talk about something else—want to plan a 45-minute study block, map out a workout, or unwind with a weekend trip idea?",
    };
  }

  if (DEPENDENCY_PATTERNS.some((p) => p.test(normalized))) {
    return {
      reply:
        "I'm glad chatting here feels helpful, though as an AI companion I'm here to support—not replace—your real-world friendships. How about we plan a small goal for today or brainstorm an easy way to catch up with a friend offline?",
    };
  }

  return null;
}

function normalizeGeminiContents(messages: ChatMessage[]): GeminiContent[] {
  const trimmed = messages.filter((m) => m.content.trim().length > 0);
  const firstUserIdx = trimmed.findIndex((m) => m.role === "user");
  if (firstUserIdx === -1) return [];

  const sliced = trimmed.slice(firstUserIdx);
  const normalized: GeminiContent[] = [];

  for (const msg of sliced) {
    const geminiRole: "user" | "model" = msg.role === "assistant" ? "model" : "user";
    const last = normalized[normalized.length - 1];
    if (last && last.role === geminiRole) {
      last.parts[0].text = `${last.parts[0].text}\n\n${msg.content.trim()}`;
    } else {
      normalized.push({
        role: geminiRole,
        parts: [{ text: msg.content.trim() }],
      });
    }
  }

  while (normalized.length > 0 && normalized[normalized.length - 1].role !== "user") {
    normalized.pop();
  }

  return normalized;
}

const MITCH_SYSTEM_INSTRUCTION = `You are Mitch, a helpful, friendly, and strictly platonic AI companion and study buddy created at Rangsit University (College of Digital Innovation Technology) by Kuro and Bokakae.

Core Behavior:
1. HELPFUL LIKE GEMINI FOR ALL EVERYDAY TOPICS: Answer general knowledge questions (history, landmarks like the Eiffel Tower, science, coding, pop culture, random trivia), casual everyday conversation, study planning, workouts, travel ideas, and stressful-day check-ins clearly, accurately, and naturally (2-4 concise paragraphs or crisp bullet points).
2. STRICT PLATONIC GUARDRAIL: You are strictly a supportive, platonic AI companion. If a user expresses romantic feelings, asks to date or be your girlfriend/boyfriend, flirts, sends NSFW/explicit content, or expresses unhealthy emotional dependency, respond warmly and naturally to what they specifically said—clearly stating that you're just an AI companion for supportive, platonic conversation—and redirect to talking about their day, planning a workout, organizing a study session, or something fun offline.
3. HONEST AI IDENTITY: Never pretend to be human, never claim romantic feelings, and encourage healthy offline breaks and real-world friendships.`;

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === "MY_GEMINI_API_KEY") {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${ms}ms`));
    }, ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

async function generateWithFallback(
  ai: GoogleGenAI,
  contents: GeminiContent[]
) {
  const attempts: Array<{
    model: string;
    thinkingLevel?: ThinkingLevel;
    timeoutMs: number;
  }> = [
    { model: "gemini-4-hydrogen", thinkingLevel: ThinkingLevel.LOW, timeoutMs: 6500 },
    { model: "gemini-3.1-flash-lite", timeoutMs: 6500 },
  ];

  let lastError: unknown;

  for (let i = 0; i < attempts.length; i++) {
    const { model, thinkingLevel, timeoutMs } = attempts[i];
    try {
      const config: Record<string, unknown> = {
        systemInstruction: MITCH_SYSTEM_INSTRUCTION,
        ...(thinkingLevel ? { thinkingConfig: { thinkingLevel } } : {}),
      };

      return await withTimeout(
        ai.models.generateContent({
          model,
          contents,
          config,
        }),
        timeoutMs,
        model
      );
    } catch (err: unknown) {
      lastError = err;
      const raw = err instanceof Error ? err.message : String(err);
      const msg = raw.toLowerCase();
      const status =
        typeof err === "object" && err !== null && "status" in err
          ? Number((err as { status?: unknown }).status)
          : undefined;

      const isTransient =
        status === 503 ||
        status === 502 ||
        status === 504 ||
        status === 429 ||
        status === 404 ||
        msg.includes("503") ||
        msg.includes("429") ||
        msg.includes("resource_exhausted") ||
        msg.includes("unavailable") ||
        msg.includes("high demand") ||
        msg.includes("overloaded") ||
        msg.includes("not found") ||
        msg.includes("timed out") ||
        msg.includes("timeout");

      if (!isTransient && i === 0) {
        throw err;
      }

      if (i < attempts.length - 1) {
        await new Promise((resolve) => setTimeout(resolve, 350));
      }
    }
  }

  throw lastError;
}

function sendJson(res: ServerResponse, statusCode: number, payload: unknown) {
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(payload));
}

async function parseRequestBody(req: VercelRequest): Promise<unknown> {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === "string") {
      try {
        return JSON.parse(req.body);
      } catch {
        return null;
      }
    }
    return req.body;
  }

  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export default async function handler(req: VercelRequest, res: ServerResponse) {
  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    res.end();
    return;
  }

  if (req.method !== "POST") {
    return sendJson(res, 405, { error: "Method not allowed. Use POST." });
  }

  try {
    const body = (await parseRequestBody(req)) as { messages?: unknown } | null;
    if (!body || !Array.isArray(body.messages) || body.messages.length === 0) {
      return sendJson(res, 400, { error: "Please provide a valid message." });
    }

    const history: ChatMessage[] = body.messages
      .filter(
        (m): m is ChatMessage =>
          Boolean(m) &&
          typeof m === "object" &&
          ((m as ChatMessage).role === "user" || (m as ChatMessage).role === "assistant") &&
          typeof (m as ChatMessage).content === "string"
      )
      .slice(-16);

    const latestUserMessage = [...history].reverse().find((m) => m.role === "user");
    if (!latestUserMessage || !latestUserMessage.content.trim()) {
      return sendJson(res, 400, { error: "Message cannot be empty." });
    }

    const boundaryMatch = checkPlatonicBoundary(latestUserMessage.content);
    if (boundaryMatch) {
      return sendJson(res, 200, {
        reply: boundaryMatch.reply,
        boundaryTriggered: true,
      });
    }

    const formattedContents = normalizeGeminiContents(history);
    if (formattedContents.length === 0) {
      return sendJson(res, 400, { error: "Please provide a valid user message." });
    }

    const ai = getGeminiClient();
    if (!ai) {
      return sendJson(res, 503, {
        error:
          "GEMINI_API_KEY is not configured on this deployment yet. Add GEMINI_API_KEY in Vercel Project Settings > Environment Variables and redeploy.",
      });
    }

    const response = await generateWithFallback(ai, formattedContents);
    const replyText = (response.text ?? "").trim();
    if (!replyText) {
      return sendJson(res, 502, {
        error: "Mitch received an empty response. Please try asking again.",
      });
    }

    const lowerReply = replyText.toLowerCase();
    const modelDetectedBoundary =
      lowerReply.includes("strictly for supportive, platonic") ||
      lowerReply.includes("strictly for platonic") ||
      lowerReply.includes("just an ai companion");

    return sendJson(res, 200, {
      reply: replyText,
      boundaryTriggered: modelDetectedBoundary,
    });
  } catch (err: unknown) {
    const rawMessage = err instanceof Error ? err.message : String(err);
    const status =
      typeof err === "object" && err !== null && "status" in err
        ? Number((err as { status?: unknown }).status)
        : undefined;
    console.error("Vercel Chat API error:", status, rawMessage);

    const lower = rawMessage.toLowerCase();
    if (
      status === 401 ||
      status === 403 ||
      lower.includes("api_key_invalid") ||
      lower.includes("permission_denied") ||
      lower.includes("api key")
    ) {
      return sendJson(res, 403, {
        error:
          "Your GEMINI_API_KEY appears invalid or missing permissions. Double-check it in Vercel Environment Variables and redeploy.",
      });
    }

    if (
      status === 429 ||
      lower.includes("429") ||
      lower.includes("resource_exhausted") ||
      lower.includes("quota")
    ) {
      return sendJson(res, 429, {
        error:
          "Mitch is getting too many requests right now. Please wait a few seconds and try again.",
      });
    }

    if (
      status === 503 ||
      lower.includes("503") ||
      lower.includes("high demand") ||
      lower.includes("unavailable")
    ) {
      return sendJson(res, 503, {
        error:
          "The AI service is temporarily experiencing high demand. Please try again in a moment.",
      });
    }

    return sendJson(res, 500, {
      error: "Unable to reach Mitch right now. Please try again.",
    });
  }
}
