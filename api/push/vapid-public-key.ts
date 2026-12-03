import { getVapidConfig } from '../_lib/push';

export async function GET(): Promise<Response> {
  const { publicKey } = getVapidConfig();
  return Response.json({ publicKey });
}
