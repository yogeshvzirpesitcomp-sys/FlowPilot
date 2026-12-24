import { createServer, type RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createChatProvider, mockProvider, parseAiOutput } from '../src/services/ai/index.js';
import { buildReportPrompt } from '../src/services/ai/prompt.js';
import { createSafeFetch, isPublicAddress, safeFetch } from '../src/services/audit/fetcher.js';
import { auditWebsite } from '../src/services/audit/index.js';
import { CATEGORY_WEIGHTS, ramp } from '../src/services/audit/scoring.js';
import { normaliseUrl, verifyWebsite } from '../src/services/audit/validate-url.js';
import { fakeReport } from './helpers.js';

const localFetch = createSafeFetch({ allowPrivate: true });
const page = (title: string, body: string) =>
  `<!doctype html><html lang="en"><head><title>${title}</title><meta name="viewport" content="width=device-width"></head><body>${body}</body></html>`;
const LINKS = [1, 2, 3, 4, 5, 6, 7].map((n) => `<a href="/p${n}">Page ${n}</a>`).join('');

let handler: RequestListener;
let hits: string[] = [];
let base = '';
const server = createServer((req, res) => {
  hits.push(`${req.method} ${req.url}`);
  handler(req, res);
});
beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());

const site =
  (routes: Record<string, [number, string] | undefined>): RequestListener =>
  (req, res) => {
    const [status, body] = routes[req.url ?? ''] ?? [404, 'missing'];
    res.writeHead(status, { 'content-type': body.startsWith('<') ? 'text/html' : 'text/plain' }).end(body);
  };

beforeEach(() => {
  hits = [];
  handler = site({
    '/': [200, page('Home of the test site', `<h1>Hi</h1><img src="a.png"><img src="b.png" alt="B">${LINKS}<a href="/private">x</a>`)],
    '/robots.txt': [200, 'User-agent: *\nDisallow: /private'],
    ...Object.fromEntries([1, 2, 3, 4, 5, 6].map((n) => [`/p${n}`, [200, page(`Page number ${n} title`, '<h1>Page</h1>')]])),
  });
});

describe('audit', () => {
  it('reads the homepage plus five pages, obeys robots.txt and reports problems', async () => {
    const report = await auditWebsite(base, localFetch);
    expect(report.pages).toHaveLength(6);
    expect(hits.some((hit) => hit.includes('/private'))).toBe(false);
    expect(report.site.brokenLinks).toEqual([{ url: `${base}/p7`, status: 404 }]);
    expect(report.pages[0]).toMatchObject({ images: 2, imagesMissingAlt: 1 });
    const ids = report.issues.map((issue) => issue.id);
    expect(ids).toEqual(expect.arrayContaining(['https', 'sitemap', 'image-alt', 'structured-data', 'broken-links']));
    expect(report.overallScore).toBeGreaterThan(0);
    expect(report.overallScore).toBeLessThan(80);
    expect(report.pageSpeed.status).toBe('skipped');
  });

  it.each([
    [503, 'SITE_DOWN', true],
    [403, 'BLOCKED', false],
    [404, 'HTTP_ERROR', false],
  ])('homepage HTTP %i becomes %s', async (status, code, transient) => {
    handler = site({ '/': [status, '<p>x</p>'] });
    await expect(auditWebsite(base, localFetch)).rejects.toMatchObject({ code, transient });
  });

  it('stops when robots.txt disallows us or is broken', async () => {
    handler = site({ '/': [200, page('t', '')], '/robots.txt': [200, 'User-agent: *\nDisallow: /'] });
    await expect(auditWebsite(base, localFetch)).rejects.toMatchObject({ code: 'ROBOTS_DISALLOWED' });
    expect(hits).toEqual(['GET /robots.txt']);
    handler = site({ '/robots.txt': [500, 'x'] });
    await expect(auditWebsite(base, localFetch)).rejects.toMatchObject({ code: 'ROBOTS_UNAVAILABLE', transient: true });
  });

  it('times out and caps the download size', async () => {
    handler = () => {};
    await expect(localFetch(base, { timeoutMs: 100 })).rejects.toMatchObject({ code: 'TIMEOUT', transient: true });
    handler = (_req, res) => void res.end('x'.repeat(500_000));
    expect((await localFetch(base, { maxBytes: 1000 })).truncated).toBe(true);
  });
});

describe('SSRF protection', () => {
  it.each(['127.0.0.1', '10.0.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', '::ffff:127.0.0.1', 'fd00::1', 'fe80::1'])(
    'treats %s as private',
    (address) => expect(isPublicAddress(address)).toBe(false),
  );
  it('allows public addresses', () => {
    expect(isPublicAddress('93.184.215.14')).toBe(true);
    expect(isPublicAddress('2606:4700::1111')).toBe(true);
  });
  it('blocks literals, names that resolve to loopback, odd ports and other schemes', async () => {
    await expect(safeFetch('http://169.254.169.254/latest')).rejects.toMatchObject({ code: 'PRIVATE_ADDRESS' });
    await expect(safeFetch('http://[::1]/')).rejects.toMatchObject({ code: 'PRIVATE_ADDRESS' });
    await expect(safeFetch('http://2130706433/')).rejects.toMatchObject({ code: 'PRIVATE_ADDRESS' });
    await expect(safeFetch('http://localhost/')).rejects.toMatchObject({ code: 'PRIVATE_ADDRESS' });
    await expect(safeFetch('http://example.com:27017/')).rejects.toMatchObject({ code: 'BAD_URL' });
    await expect(safeFetch('file:///etc/passwd')).rejects.toMatchObject({ code: 'BAD_URL' });
  });
});

describe('URL validation', () => {
  it('normalises input and rejects nonsense', () => {
    expect(normaliseUrl(' Example.com#top ').url.href).toBe('https://example.com/');
    for (const bad of ['', 'hello', 'http://localhost', 'ftp://example.com', 'https://u:p@example.com', '10.0.0.1']) {
      expect(() => normaliseUrl(bad)).toThrow();
    }
  });
  it('explains a missing domain and falls back to http for bare domains', async () => {
    const { JobError } = await import('../src/lib/errors.js');
    const missing = vi.fn().mockRejectedValue(new JobError('DOMAIN_NOT_FOUND', 'The domain x.com does not exist.', false));
    await expect(verifyWebsite('x.com', missing)).rejects.toMatchObject({ status: 422, message: expect.stringContaining('does not exist') });
    const httpOnly = vi.fn(async (url: string) => {
      if (url.startsWith('https')) throw new JobError('CONNECTION_REFUSED', '', true);
      return { url, status: 200 } as never;
    });
    expect(await verifyWebsite('x.com', httpOnly)).toBe('http://x.com/');
  });
});

describe('scoring', () => {
  it('uses weights that sum to 100 and a clamped ramp', () => {
    expect(Object.values(CATEGORY_WEIGHTS).reduce((a, b) => a + b)).toBe(100);
    expect([ramp(0, 10, 20), ramp(15, 10, 20), ramp(99, 10, 20)]).toEqual([1, 0.5, 0]);
  });
});

describe('AI', () => {
  const good = { summary: 'ok', suggestions: [{ title: 't', area: 'seo', priority: 'high', whatToUpdate: 'w', why: 'y' }] };
  const chat = (response: Response) =>
    createChatProvider({ name: 'x', baseUrl: 'https://ai.test', model: 'm', apiKey: 'k', fetchImpl: vi.fn(async () => response) as unknown as typeof fetch });
  const reply = (content: string) => new Response(JSON.stringify({ choices: [{ message: { content } }] }));

  it('accepts fenced JSON and rejects anything off-schema as retryable', async () => {
    expect(await chat(reply('```json\n' + JSON.stringify(good) + '\n```')).suggest(fakeReport())).toEqual(good);
    expect(() => parseAiOutput('sorry')).toThrow(expect.objectContaining({ code: 'AI_BAD_OUTPUT', transient: true }));
    expect(() => parseAiOutput('{"summary":"x","suggestions":[]}')).toThrow();
  });
  it('separates rate limits from a wrong key', async () => {
    const limited = new Response('', { status: 429, headers: { 'retry-after': '7' } });
    await expect(chat(limited).suggest(fakeReport())).rejects.toMatchObject({ transient: true, retryAfterMs: 7000 });
    await expect(chat(new Response('', { status: 401 })).suggest(fakeReport())).rejects.toMatchObject({ transient: false });
  });
  it('sends the report, and the mock only repeats its findings', async () => {
    expect(JSON.parse(buildReportPrompt(fakeReport())).issues[0].id).toBe('sitemap');
    expect((await mockProvider.suggest(fakeReport())).suggestions[0]?.title).toBe('No sitemap');
  });
});
