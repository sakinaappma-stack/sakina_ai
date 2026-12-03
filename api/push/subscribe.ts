import {
  loadAllPushSubscriptions,
  saveAllPushSubscriptions,
  validatePushSubscribeBody,
} from '../_lib/push';

export async function POST(request: Request): Promise<Response> {
  const body = await request.json().catch(() => null);
  const validated = validatePushSubscribeBody(body);
  if (validated.ok === false) {
    return Response.json({ error: validated.error }, { status: 400 });
  }

  const map = await loadAllPushSubscriptions();
  const existing = map.get(validated.record.endpoint);
  map.set(validated.record.endpoint, {
    ...validated.record,
    firedKeys: existing?.firedKeys || [],
    updatedAt: Date.now(),
  });
  await saveAllPushSubscriptions(map);

  return Response.json({ ok: true });
}
