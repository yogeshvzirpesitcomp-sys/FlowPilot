import { env } from '../../config/env.js';
import { skippedPageSpeed } from './scoring.js';
import type { PageSpeed } from './types.js';

/** Optional Core Web Vitals. Never fails the audit and never invents numbers. */
export async function getPageSpeed(url: string, signal: AbortSignal): Promise<PageSpeed> {
  if (!env.PAGESPEED_API_KEY) return skippedPageSpeed;
  try {
    const endpoint = new URL('https://www.googleapis.com/pagespeedonline/v5/runPagespeed');
    endpoint.search = new URLSearchParams({
      url,
      strategy: 'mobile',
      category: 'performance',
      key: env.PAGESPEED_API_KEY,
    }).toString();
    const response = await fetch(endpoint, { signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]) });
    if (!response.ok) throw new Error(`status ${response.status}`);
    const { lighthouseResult: result } = (await response.json()) as {
      lighthouseResult: {
        categories: { performance: { score: number | null } };
        audits: Record<string, { numericValue?: number } | undefined>;
      };
    };
    const score = result.categories.performance.score;
    if (score === null) throw new Error('no score');
    const metric = (id: string) => result.audits[id]?.numericValue ?? null;
    return {
      status: 'ok',
      performanceScore: Math.round(score * 100),
      lcpMs: metric('largest-contentful-paint'),
      cls: metric('cumulative-layout-shift'),
      tbtMs: metric('total-blocking-time'),
    };
  } catch {
    return { status: 'unavailable', reason: 'PageSpeed Insights did not answer in time for this run.' };
  }
}
