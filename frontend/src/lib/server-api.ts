import 'server-only';
import { cookies, headers } from 'next/headers';

const backend = (process.env.BACKEND_URL ?? 'http://127.0.0.1:4000').replace(/\/$/, '');

/**
 * Loads data for the first render. Returns undefined on any failure (an expired access
 * token, a sleeping backend): the client then fetches it, refreshes the session if needed
 * and shows its own loading and error states. Server components cannot set cookies, so
 * token rotation must never happen here.
 */
export async function serverApi<T>(path: string): Promise<T | undefined> {
  const access = (await cookies()).get('fp_access')?.value;
  if (!access) return undefined;
  // Without this, rate limits would see every visitor as this one server.
  const clientIp = (await headers()).get('x-forwarded-for');
  try {
    const response = await fetch(`${backend}/api${path}`, {
      headers: { cookie: `fp_access=${access}`, ...(clientIp ? { 'x-forwarded-for': clientIp } : {}) },
      cache: 'no-store',
      signal: AbortSignal.timeout(4_000),
    });
    return response.ok ? ((await response.json()) as T) : undefined;
  } catch {
    return undefined;
  }
}
