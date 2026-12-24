import robotsParser from 'robots-parser';
import { JobError } from '../../lib/errors.js';
import { ROBOTS_AGENT, safeFetch, sleep, type FetchedPage, type SafeFetch } from './fetcher.js';
import { getPageSpeed } from './pagespeed.js';
import { isSameSite, parsePage, type ParsedPage } from './page.js';
import { scoreSite } from './scoring.js';
import type { AuditReport, PageSummary } from './types.js';

const MAX_INTERNAL_PAGES = 5;
const MAX_LINKS_SAMPLED = 10;
/** Hard ceiling for one audit. The queue lease is longer than this. */
export const AUDIT_DEADLINE_MS = 120_000;

/** robots-parser ships CommonJS types that do not resolve as callable under NodeNext. */
type Robots = {
  isAllowed(url: string, agent?: string): boolean | undefined;
  getCrawlDelay(agent?: string): number | undefined;
  getSitemaps(): string[];
};
const parseRobots = robotsParser as unknown as (url: string, body: string) => Robots;

function assertHomepageUsable(page: FetchedPage) {
  const host = new URL(page.url).hostname;
  if ([401, 403, 429].includes(page.status) || (page.status === 503 && page.headers.get('cf-mitigated'))) {
    throw new JobError(
      'BLOCKED',
      `${host} blocked our crawler (HTTP ${page.status}). Allow the user agent "${ROBOTS_AGENT}" and run the audit again.`,
      page.status === 429,
    );
  }
  if (page.status >= 500) {
    throw new JobError('SITE_DOWN', `${host} is returning a server error (HTTP ${page.status}).`, true);
  }
  if (page.status >= 400) {
    throw new JobError('HTTP_ERROR', `The page returned HTTP ${page.status}.`, false);
  }
  if (!isHtml(page)) throw new JobError('NOT_HTML', 'This address does not return a web page.', false);
}

const isHtml = (page: FetchedPage) => {
  const type = page.headers.get('content-type') ?? '';
  return /html/i.test(type) || (!type && /<html/i.test(page.body));
};

async function loadRobots(origin: string, get: SafeFetch, signal: AbortSignal) {
  const url = `${origin}/robots.txt`;
  const response = await get(url, { signal, maxBytes: 500_000 });
  if (response.status >= 500) {
    // RFC 9309: when robots.txt is unreachable the whole site counts as disallowed.
    throw new JobError('ROBOTS_UNAVAILABLE', `robots.txt returned HTTP ${response.status}, so crawling is not allowed right now.`, true);
  }
  // Many sites answer unknown paths with an HTML page and status 200.
  const found = response.status === 200 && !/^\s*</.test(response.body);
  return { robots: parseRobots(url, found ? response.body : ''), found };
}

async function findSitemap(candidates: string[], get: SafeFetch, signal: AbortSignal) {
  for (const url of candidates) {
    try {
      const response = await get(url, { signal, timeoutMs: 8_000, maxBytes: 200_000 });
      const gzipped = /\.gz$/i.test(new URL(url).pathname);
      if (response.status === 200 && (gzipped || /<(urlset|sitemapindex)/i.test(response.body))) return url;
    } catch {
      // A broken sitemap is a finding, not a failure.
    }
  }
  return null;
}

async function checkLink(url: string, get: SafeFetch, signal: AbortSignal) {
  try {
    let response = await get(url, { method: 'HEAD', signal, timeoutMs: 8_000 });
    // Some servers do not support HEAD properly.
    if (response.status >= 400) response = await get(url, { signal, timeoutMs: 8_000, maxBytes: 20_000 });
    return response.status;
  } catch {
    return null;
  }
}

const toSummary = (page: ParsedPage): PageSummary => ({
  url: page.url,
  status: page.status,
  responseMs: page.responseMs,
  htmlBytes: page.htmlBytes,
  title: page.title,
  metaDescription: page.metaDescription,
  h1: page.h1,
  headingCount: page.headingCount,
  wordCount: page.wordCount,
  images: page.images,
  imagesMissingAlt: page.imagesMissingAlt,
  structuredDataTypes: page.structuredDataTypes,
});

/** Crawls a site politely and turns it into a report. Throws JobError on failure. */
export async function auditWebsite(inputUrl: string, get: SafeFetch = safeFetch): Promise<AuditReport> {
  const signal = AbortSignal.timeout(AUDIT_DEADLINE_MS);
  const start = new URL(inputUrl);
  const notes: string[] = [];

  let { robots, found: robotsTxt } = await loadRobots(start.origin, get, signal);
  const disallowed = () =>
    new JobError('ROBOTS_DISALLOWED', `robots.txt on ${start.hostname} does not allow our crawler (${ROBOTS_AGENT}).`, false);
  if (robots.isAllowed(start.href, ROBOTS_AGENT) === false) throw disallowed();

  const homepage = await get(start.href, { signal, timeoutMs: 15_000 });
  assertHomepageUsable(homepage);
  const home = new URL(homepage.url);
  if (home.origin !== start.origin) {
    ({ robots, found: robotsTxt } = await loadRobots(home.origin, get, signal));
    if (robots.isAllowed(home.href, ROBOTS_AGENT) === false) throw disallowed();
  }
  if (homepage.truncated) notes.push('The homepage is very large; only the first 3 MB were read.');

  const pages = [parsePage(homepage)];
  const allowed = (url: string) =>
    new URL(url).origin !== home.origin || robots.isAllowed(url, ROBOTS_AGENT) !== false;
  const candidates = (pages[0]?.internalLinks ?? []).filter(allowed);
  const delayMs = Math.min(5, Math.max(0.3, robots.getCrawlDelay(ROBOTS_AGENT) ?? 0)) * 1000;

  // Pages without a query string are more likely to be real content.
  const queue = [...candidates].sort((a, b) => Number(a.includes('?')) - Number(b.includes('?')));
  const visited = new Set([homepage.url]);
  const linkStatus = new Map<string, number | null>();
  for (const url of queue) {
    if (pages.length > MAX_INTERNAL_PAGES || linkStatus.size >= MAX_INTERNAL_PAGES * 2) break;
    await sleep(delayMs);
    try {
      const page = await get(url, { signal });
      linkStatus.set(url, page.status);
      if (visited.has(page.url) || !isHtml(page) || !isSameSite(new URL(page.url), home)) continue;
      visited.add(page.url);
      // Error pages count as broken links; scoring their titles would only add noise.
      if (page.status < 400) pages.push(parsePage(page));
    } catch {
      linkStatus.set(url, null);
    }
    if (signal.aborted) throw new JobError('TIMEOUT', 'The audit took too long and was stopped.', true);
  }

  for (const url of candidates.filter((link) => !linkStatus.has(link)).slice(0, MAX_LINKS_SAMPLED)) {
    await sleep(delayMs);
    linkStatus.set(url, await checkLink(url, get, signal));
  }
  if (signal.aborted) throw new JobError('TIMEOUT', 'The audit took too long and was stopped.', true);

  const https = home.protocol === 'https:';
  const sitemaps = [...new Set([...robots.getSitemaps().slice(0, 2), `${home.origin}/sitemap.xml`])];
  const [sitemapUrl, httpRedirectsToHttps, pageSpeed] = await Promise.all([
    findSitemap(sitemaps, get, signal),
    https
      ? get(`http://${home.host}/`, { method: 'HEAD', signal, timeoutMs: 8_000 })
          .then((r) => r.url.startsWith('https:'))
          .catch(() => null)
      : null,
    getPageSpeed(home.href, signal),
  ]);

  // 401/403/429 means "not for bots", not "broken".
  const brokenLinks = [...linkStatus]
    .filter(([, status]) => status === null || status === 404 || status === 410 || status >= 500)
    .map(([url, status]) => ({ url, status }));

  if (pages.length === 1) notes.push('No other internal pages could be read, so scores are based on the homepage only.');
  if ((pages[0]?.wordCount ?? 0) < 50) {
    notes.push('The homepage has almost no text without JavaScript. We read the HTML as delivered, so content added by scripts is not counted.');
  }

  const site = { https, httpRedirectsToHttps, robotsTxt, sitemapUrl, linksChecked: linkStatus.size, brokenLinks };
  const scored = scoreSite({
    pages,
    site,
    pageSpeed,
    hsts: Boolean(homepage.headers.get('strict-transport-security')),
  });
  return {
    version: 1,
    url: inputUrl,
    finalUrl: homepage.url,
    auditedAt: new Date().toISOString(),
    ...scored,
    pages: pages.map(toSummary),
    site,
    pageSpeed,
    notes,
  };
}
