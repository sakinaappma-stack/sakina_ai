import {
  buildSakinaChatRequest,
  extractReadableGeminiError,
  isTransientUpstreamError,
  openSakinaTextStream,
} from '../../_lib/sakinaAi';

export async function POST(request: Request): Promise<Response> {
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

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let aborted = request.signal.aborted;
      const onAbort = () => {
        aborted = true;
      };
      request.signal.addEventListener('abort', onAbort, { once: true });

      const enqueueSse = (payload: Record<string, unknown>) => {
        if (!aborted) {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
        }
      };

      try {
        let emittedText = false;
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            const aiStream = await openSakinaTextStream(built);
            for await (const chunk of aiStream) {
              if (aborted) break;
              const text = chunk.text;
              if (text) {
                emittedText = true;
                enqueueSse({ chunk: text });
              }
            }
            break;
          } catch (err) {
            if (attempt === 0 && !emittedText && !aborted && isTransientUpstreamError(err)) {
              await new Promise((r) => setTimeout(r, 650));
              continue;
            }
            throw err;
          }
        }

        if (!aborted) {
          if (!emittedText) {
            enqueueSse({ error: 'Empty response from Gemini model' });
          } else {
            enqueueSse({ done: true });
          }
        }
      } catch (error) {
        console.error('Sakina AI stream error:', error);
        enqueueSse({ error: extractReadableGeminiError(error) });
      } finally {
        request.signal.removeEventListener('abort', onAbort);
        try {
          controller.close();
        } catch {
          // already closed
        }
      }
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    },
  });
}
