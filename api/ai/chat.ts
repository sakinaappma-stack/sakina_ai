import {
  buildSakinaChatRequest,
  extractReadableGeminiError,
  generateSakinaTextReply,
} from '../_lib/sakinaAi';

export async function POST(request: Request): Promise<Response> {
  try {
    if (!process.env.GEMINI_API_KEY?.trim()) {
      return Response.json(
        { error: 'GEMINI_API_KEY is not configured in environment secrets.' },
        { status: 503 }
      );
    }

    const body = await request.json().catch(() => null);
    const built = buildSakinaChatRequest(body);
    if (built.ok === false) {
      return Response.json({ error: built.error }, { status: built.status });
    }

    const reply = await generateSakinaTextReply(built);
    return Response.json({ reply });
  } catch (error) {
    console.error('Sakina AI error:', error);
    return Response.json(
      { error: extractReadableGeminiError(error) },
      { status: 500 }
    );
  }
}
