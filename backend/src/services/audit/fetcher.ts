import { lookup as dnsLookup } from 'node:dns';
import { isIP, type LookupFunction } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import ipaddr from 'ipaddr.js';
import { Agent, fetch, type Dispatcher, type Response } from 'undici';
import { JobError } from '../../lib/errors.js';

export const USER_AGENT = 'FlowPilotBot/1.0 (website audit requested by the site owner)';
/** The token matched against robots.txt groups. */
export const ROBOTS_AGENT = 'FlowPilotBot';

const MAX_REDIRECTS = 5;

export interface FetchedPage {
  url: string;
  status: number;
  headers: Headers;
  body: string;
  bytes: number;
  truncated: boolean;
  /** Time until response headers arrived, including redirects. */
  responseMs: number;
}

export interface FetchOptions {
  method?: 'GET' | 'HEAD';
  timeoutMs?: number;
  maxBytes?: number;
  signal?: AbortSignal;
}

export type SafeFetch = (url: string, options?: FetchOptions) => Promise<FetchedPage>;

export function isPublicAddress(address: string): boolean {
  if (!ipaddr.isValid(address)) return false;
  // process() unwraps IPv4-mapped IPv6, so ::ffff:127.0.0.1 is seen as loopback.
  return ipaddr.process(address).range() === 'unicast';
}

const blocked = () =>
  Object.assign(new Error('Address is not public'), { code: 'EPRIVATE' });

/**
 * DNS lookup used by the socket itself. Checking here, not beforehand, means the
 * address that was approved is the address we connect to (no DNS rebinding).
 */
const publicLookup: LookupFunction = (hostname, options, callback) => {
  dnsLookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err, '');
    const first = addresses[0];
    if (!first || !addresses.every((entry) => isPublicAddress(entry.address))) return callback(blocked(), '');
    if (options.all) return callback(null, addresses);
    return callback(null, first.address, first.family);
  });
};

function assertAllowedUrl(url: URL, allowPrivate: boolean) {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new JobError('BAD_URL', 'Only http and https addresses can be audited.', false);
  }
  if (allowPrivate) return;
  if (url.port && url.port !== '80' && url.port !== '443') {
    throw new JobError('BAD_URL', 'Only the standard web ports 80 and 443 are allowed.', false);
  }
  // IP literals never reach the DNS lookup, so they are checked here.
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host) && !isPublicAddress(host)) throw toJobError(blocked(), url);
}

/** Maps low-level network errors to a reason a website owner can understand. */
export function toJobError(err: unknown, url: URL): JobError {
  if (err instanceof JobError) return err;
  const codes: string[] = [];
  let name = '';
  for (let e = err as any; e; e = e.cause) { // eslint-disable-line
    if (e.code) codes.push(String(e.code));
    if (e.name) name ||= String(e.name);
  }
  const has = (...wanted: string[]) => codes.some((code) => wanted.includes(code));
  const host = url.hostname;
  if (has('EPRIVATE')) {
    return new JobError('PRIVATE_ADDRESS', `${host} does not point to a public website.`, false);
  }
  if (has('ENOTFOUND', 'ENODATA')) {
    return new JobError('DOMAIN_NOT_FOUND', `The domain ${host} does not exist.`, false);
  }
  if (has('EAI_AGAIN')) return new JobError('DNS_ERROR', `Could not look up ${host} right now.`, true);
  if (name === 'TimeoutError' || name === 'AbortError' || codes.some((c) => c.includes('TIMEOUT') || c === 'ETIMEDOUT')) {
    return new JobError('TIMEOUT', `${host} took too long to respond.`, true);
  }
  if (codes.some((c) => c.includes('CERT') || c.includes('SELF_SIGNED') || c.includes('UNABLE_TO_'))) {
    return new JobError('TLS_ERROR', `${host} has an invalid HTTPS certificate.`, false);
  }
  if (has('ECONNREFUSED')) return new JobError('CONNECTION_REFUSED', `${host} refused the connection.`, true);
  return new JobError('NETWORK_ERROR', `Could not connect to ${host}.`, true);
}

async function readBody(response: Response, maxBytes: number) {
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  let truncated = false;
  if (response.body) {
    for await (const chunk of response.body as AsyncIterable<Uint8Array>) {
      chunks.push(chunk);
      bytes += chunk.byteLength;
      if (bytes >= maxBytes) {
        truncated = true; // Leaving the loop cancels the stream.
        break;
      }
    }
  }
  const buffer = Buffer.concat(chunks);
  const charset = response.headers.get('content-type')?.match(/charset=["']?([\w-]+)/i)?.[1] ?? 'utf-8';
  let body: string;
  try {
    body = new TextDecoder(charset).decode(buffer);
  } catch {
    body = buffer.toString('utf8');
  }
  return { body, bytes, truncated };
}

/** `allowPrivate` exists for tests against a local server and is never set by the app. */
export function createSafeFetch({ allowPrivate = false } = {}): SafeFetch {
  const dispatcher: Dispatcher = new Agent({
    connect: { timeout: 8_000, ...(allowPrivate ? {} : { lookup: publicLookup }) },
  });

  return async (input, { method = 'GET', timeoutMs = 10_000, maxBytes = 3_000_000, signal } = {}) => {
    let url = new URL(input);
    const timeout = AbortSignal.timeout(timeoutMs);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const started = performance.now();
    try {
      for (let hop = 0; ; hop++) {
        assertAllowedUrl(url, allowPrivate);
        const response = await fetch(url, {
          method,
          dispatcher,
          signal: combined,
          redirect: 'manual', // Every hop goes through the same address checks.
          headers: { 'user-agent': USER_AGENT, accept: 'text/html,application/xhtml+xml,*/*;q=0.8' },
        });
        const location = response.headers.get('location');
        if (response.status >= 300 && response.status < 400 && location) {
          await response.body?.cancel();
          if (hop >= MAX_REDIRECTS) {
            throw new JobError('TOO_MANY_REDIRECTS', `${url.hostname} redirects too many times.`, false);
          }
          url = new URL(location, url);
          continue;
        }
        const responseMs = Math.round(performance.now() - started);
        const content = await readBody(response, maxBytes);
        return {
          url: url.href,
          status: response.status,
          headers: response.headers as unknown as Headers,
          responseMs,
          ...content,
        };
      }
    } catch (err) {
      throw toJobError(err, url);
    }
  };
}

export const safeFetch = createSafeFetch();
export { sleep };
