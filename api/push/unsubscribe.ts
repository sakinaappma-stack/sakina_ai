import { loadAllPushSubscriptions, saveAllPushSubscriptions } from '../_lib/push';

export async function POST(request: Request): Promise<Response> {
  const body = (await request.json().catch(() => null)) as { endpoint?: unknown } | null;
  const endpoint = typeof body?.endpoint === 'string' ? body.endpoint : '';
  if (endpoint) {
    const map = await loadAllPushSubscriptions();
    if (map.delete(endpoint)) {
      await saveAllPushSubscriptions(map);
    }
  }
  return Response.json({ ok: true });
}
