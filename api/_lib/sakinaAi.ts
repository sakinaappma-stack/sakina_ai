import { GoogleGenAI, ThinkingLevel } from '@google/genai';

export const SAKINA_TEXT_MODEL = 'gemini-4-hydrogen';

let cachedAiKey = '';
let cachedAiClient: GoogleGenAI | null = null;
let cachedLiveClient: GoogleGenAI | null = null;

export function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim() || '';
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured in environment secrets.');
  }
  if (!cachedAiClient || cachedAiKey !== apiKey) {
    cachedAiKey = apiKey;
    cachedAiClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
    cachedLiveClient = new GoogleGenAI({
      apiKey,
      apiVersion: 'v1beta',
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return cachedAiClient;
}

export function getLiveAiClient(): GoogleGenAI {
  getAiClient();
  return cachedLiveClient!;
}

export function normalizeWorldLang(raw: unknown, fallback = 'ar'): string {
  const cleaned = String(raw || '').trim().toLowerCase();
  if (/^[a-z]{2,3}(-[a-z0-9]{2,4})?$/i.test(cleaned)) {
    return cleaned;
  }
  return fallback;
}

export function resolveAiLanguageLabel(lang: string, darijaMode: boolean): string {
  const base = lang.toLowerCase().split('-')[0];
  if (base === 'ar') {
    return darijaMode
      ? 'natural, warm Moroccan Darija (الدارجة المغربية الأصيلة والمفهومة) — or Modern Standard Arabic if the user speaks in MSA'
      : 'clear Modern Standard Arabic (العربية الفصحى السلسة)';
  }
  try {
    const label = new Intl.DisplayNames(['en'], { type: 'language' }).of(lang);
    if (label && label.toLowerCase() !== lang.toLowerCase()) {
      return label;
    }
  } catch {
    // fallback below
  }
  return lang || 'English';
}

export function buildSakinaChatRequest(
  body: unknown
):
  | { ok: false; error: string; status: number }
  | {
      ok: true;
      contents: Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }>;
      systemInstruction: string;
    } {
  const raw = (body && typeof body === 'object' ? body : {}) as {
    messages?: Array<{ role?: unknown; text?: unknown }>;
    lang?: string;
    darijaMode?: unknown;
    cityName?: unknown;
    countryName?: unknown;
  };

  if (!Array.isArray(raw.messages) || raw.messages.length === 0) {
    return { ok: false, error: 'Messages array is required', status: 400 };
  }

  const validMessages = raw.messages
    .slice(-40)
    .filter(
      (m) =>
        m &&
        (m.role === 'user' || m.role === 'assistant') &&
        typeof m.text === 'string' &&
        m.text.trim().length > 0
    )
    .map((m) => ({
      role: m.role === 'assistant' ? ('model' as const) : ('user' as const),
      parts: [{ text: String(m.text).slice(0, 12000) }],
    }));

  if (validMessages.length === 0) {
    return { ok: false, error: 'At least one non-empty message is required', status: 400 };
  }

  const lang = normalizeWorldLang(raw.lang, 'ar');
  const darijaMode = raw.darijaMode !== false;
  const cityName = typeof raw.cityName === 'string' ? raw.cityName.trim().slice(0, 120) : '';
  const countryName =
    typeof raw.countryName === 'string' ? raw.countryName.trim().slice(0, 120) : '';

  const targetLanguage = resolveAiLanguageLabel(lang, darijaMode);
  const locationContext =
    cityName && countryName ? `The user is currently located in ${cityName}, ${countryName}.` : '';

  const systemInstruction = `You are "السكينة AI" (Sakina AI), an intelligent, warm, open-minded, and deeply helpful assistant and spiritual companion.
You can answer ANY question the user asks freely and thoroughly—whether about daily life, technology, study, work, health tips, relationships, cooking, history, advice, emotional calm, Quran, Hadith, or Islamic guidance. Never refuse general everyday questions; be genuinely helpful on every topic while keeping a respectful, serene tone.
Language instruction: Respond in ${targetLanguage}. If the user writes or speaks in Moroccan Darija (الدارجة المغربية), always respond naturally in Moroccan Darija using clear Arabic script (with gentle warmth like خويا/أختي where fitting). If the user asks in another language (French, English, etc.), respond in that language.
${locationContext}
Keep your answers clear, practical, conversational, and easy to read (avoid cluttered markdown symbols like asterisks or complex tables).`;

  return { ok: true, contents: validMessages, systemInstruction };
}

export function extractReadableGeminiError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err || 'AI service error');
  try {
    const parsed = JSON.parse(raw) as { error?: { message?: string } };
    if (parsed?.error?.message) {
      try {
        const inner = JSON.parse(parsed.error.message) as { error?: { message?: string } };
        if (inner?.error?.message) return inner.error.message;
      } catch {
        return parsed.error.message;
      }
    }
  } catch {
    // keep raw
  }
  return raw;
}

export function isTransientUpstreamError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || '');
  return /\b(429|500|502|503|504|UNAVAILABLE|overloaded|try again|fetch failed|ECONNRESET|ETIMEDOUT)\b/i.test(
    msg
  );
}

export async function generateSakinaTextReply(built: {
  contents: Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }>;
  systemInstruction: string;
}): Promise<string> {
  const ai = getAiClient();
  let response;
  try {
    response = await ai.models.generateContent({
      model: SAKINA_TEXT_MODEL,
      contents: built.contents,
      config: {
        systemInstruction: built.systemInstruction,
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
      },
    });
  } catch (firstErr) {
    if (!isTransientUpstreamError(firstErr)) throw firstErr;
    await new Promise((r) => setTimeout(r, 650));
    response = await ai.models.generateContent({
      model: SAKINA_TEXT_MODEL,
      contents: built.contents,
      config: {
        systemInstruction: built.systemInstruction,
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
      },
    });
  }

  const reply = response.text?.trim();
  if (!reply) {
    throw new Error('Empty response from Gemini model');
  }
  return reply;
}

export async function openSakinaTextStream(built: {
  contents: Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }>;
  systemInstruction: string;
}) {
  const ai = getAiClient();
  return ai.models.generateContentStream({
    model: SAKINA_TEXT_MODEL,
    contents: built.contents,
    config: {
      systemInstruction: built.systemInstruction,
      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
    },
  });
}
