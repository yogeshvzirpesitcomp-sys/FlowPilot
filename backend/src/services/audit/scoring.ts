import type { ParsedPage } from './page.js';
import {
  CATEGORIES,
  type AuditReport,
  type Category,
  type CheckResult,
  type Issue,
  type PageSpeed,
} from './types.js';

/** How much each category counts towards the overall score. Sums to 100. */
export const CATEGORY_WEIGHTS: Record<Category, number> = {
  seo: 30,
  performance: 25,
  accessibility: 20,
  content: 15,
  security: 10,
};

const MAX_AFFECTED = 10;

export interface SiteFacts extends Pick<AuditReport, 'site' | 'pageSpeed'> {
  pages: ParsedPage[];
  hsts: boolean;
}

interface Rule {
  id: string;
  category: Category;
  label: string;
  weight: number;
  title: string;
  recommendation: string;
  /** Returns null when the check does not apply; it is then left out of the score. */
  run(facts: SiteFacts): { value: number; detail: string; affected?: string[] } | null;
}

/** 1 at or below `good`, 0 at or above `bad`, linear in between. */
export const ramp = (value: number, good: number, bad: number) =>
  Math.min(1, Math.max(0, (bad - value) / (bad - good)));

/** Score = share of pages that pass. */
function perPage(
  pass: (page: ParsedPage) => boolean,
  describe: (failed: number, total: number) => string,
): Rule['run'] {
  return ({ pages }) => {
    const failed = pages.filter((page) => !pass(page));
    return {
      value: 1 - failed.length / pages.length,
      detail: failed.length ? describe(failed.length, pages.length) : `All ${pages.length} pages pass`,
      affected: failed.map((page) => page.url),
    };
  };
}

/** Score = share of elements (images, inputs, links) that pass, across all pages. */
function perElement(
  total: (page: ParsedPage) => number,
  bad: (page: ParsedPage) => number,
  noun: string,
): Rule['run'] {
  return ({ pages }) => {
    const all = pages.reduce((sum, page) => sum + total(page), 0);
    if (!all) return null;
    const failed = pages.reduce((sum, page) => sum + bad(page), 0);
    return {
      value: 1 - failed / all,
      detail: failed ? `${failed} of ${all} ${noun}` : `All ${all} checked elements pass`,
      affected: pages.filter((page) => bad(page) > 0).map((page) => page.url),
    };
  };
}

function duplicates(pages: ParsedPage[], pick: (page: ParsedPage) => string | null) {
  const seen = new Map<string, string[]>();
  for (const page of pages) {
    const value = pick(page);
    if (value) seen.set(value, [...(seen.get(value) ?? []), page.url]);
  }
  return [...seen.values()].filter((urls) => urls.length > 1).flat();
}

const between = (value: string | null, min: number, max: number) =>
  value !== null && value.length >= min && value.length <= max;

export const RULES: Rule[] = [
  // --- SEO
  {
    id: 'title', category: 'seo', label: 'Page titles', weight: 3,
    title: 'Page titles are missing or a poor length',
    recommendation: 'Give every page a specific title of about 15-65 characters with its main topic first.',
    run: perPage((p) => between(p.title, 15, 65), (f, t) => `${f} of ${t} pages have no title or one outside 15-65 characters`),
  },
  {
    id: 'meta-description', category: 'seo', label: 'Meta descriptions', weight: 2,
    title: 'Meta descriptions are missing or a poor length',
    recommendation: 'Write a 50-165 character summary for each page that gives searchers a reason to click.',
    run: perPage((p) => between(p.metaDescription, 50, 165), (f, t) => `${f} of ${t} pages have no description or one outside 50-165 characters`),
  },
  {
    id: 'h1', category: 'seo', label: 'One main heading', weight: 2,
    title: 'Pages do not have exactly one H1',
    recommendation: 'Use a single H1 per page that states what the page is about.',
    run: perPage((p) => p.h1.length === 1, (f, t) => `${f} of ${t} pages have no H1 or more than one`),
  },
  {
    id: 'indexable', category: 'seo', label: 'Open to search engines', weight: 3,
    title: 'Pages tell search engines not to index them',
    recommendation: 'Remove the noindex directive from pages that should appear in search results.',
    run: perPage((p) => !p.noindex, (f, t) => `${f} of ${t} pages are set to noindex`),
  },
  {
    id: 'unique-titles', category: 'seo', label: 'Unique titles', weight: 1,
    title: 'Several pages share the same title',
    recommendation: 'Make each title unique so search engines can tell the pages apart.',
    run: ({ pages }) => {
      if (pages.length < 2) return null;
      const same = duplicates(pages, (p) => p.title);
      return { value: 1 - same.length / pages.length, detail: same.length ? `${same.length} pages reuse a title` : 'Every title is unique', affected: same };
    },
  },
  {
    id: 'canonical', category: 'seo', label: 'Canonical links', weight: 1,
    title: 'Canonical links are missing',
    recommendation: 'Add <link rel="canonical"> to each page so duplicate addresses count as one.',
    run: perPage((p) => p.canonical, (f, t) => `${f} of ${t} pages have no canonical link`),
  },
  {
    id: 'viewport', category: 'seo', label: 'Mobile viewport', weight: 1.5,
    title: 'Pages are not set up for mobile screens',
    recommendation: 'Add <meta name="viewport" content="width=device-width, initial-scale=1">.',
    run: perPage((p) => p.viewport !== null, (f, t) => `${f} of ${t} pages have no viewport tag`),
  },
  {
    id: 'robots-txt', category: 'seo', label: 'robots.txt', weight: 1,
    title: 'robots.txt is missing',
    recommendation: 'Publish /robots.txt and point it at your sitemap.',
    run: ({ site }) => ({ value: site.robotsTxt ? 1 : 0, detail: site.robotsTxt ? 'Found' : 'No robots.txt found' }),
  },
  {
    id: 'sitemap', category: 'seo', label: 'XML sitemap', weight: 1.5,
    title: 'No XML sitemap was found',
    recommendation: 'Generate a sitemap.xml, link it from robots.txt and submit it in Google Search Console.',
    run: ({ site }) => ({ value: site.sitemapUrl ? 1 : 0, detail: site.sitemapUrl ? `Found at ${site.sitemapUrl}` : 'No valid sitemap found' }),
  },
  {
    id: 'structured-data', category: 'seo', label: 'Structured data', weight: 1.5,
    title: 'No structured data (schema.org)',
    recommendation: 'Add JSON-LD such as Organization, LocalBusiness or Product to become eligible for rich results.',
    run: ({ pages }) => {
      const types = [...new Set(pages.flatMap((p) => p.structuredDataTypes))];
      return { value: types.length ? 1 : 0, detail: types.length ? `Found: ${types.slice(0, 6).join(', ')}` : 'No schema.org markup on the audited pages' };
    },
  },
  {
    id: 'open-graph', category: 'seo', label: 'Social sharing tags', weight: 0.5,
    title: 'Social sharing tags are missing',
    recommendation: 'Add og:title, og:description and og:image so shared links show a proper preview.',
    run: perPage((p) => p.openGraph, (f, t) => `${f} of ${t} pages have no Open Graph title`),
  },
  // --- Performance
  {
    id: 'response-time', category: 'performance', label: 'Server response time', weight: 3,
    title: 'The server responds slowly',
    recommendation: 'Cache pages, use a CDN close to your visitors and look for slow database or plugin work.',
    run: ({ pages }) => {
      const average = Math.round(pages.reduce((sum, p) => sum + p.responseMs, 0) / pages.length);
      return { value: ramp(average, 600, 3000), detail: `${average} ms on average`, affected: pages.filter((p) => p.responseMs > 1200).map((p) => p.url) };
    },
  },
  {
    id: 'page-size', category: 'performance', label: 'HTML size', weight: 2,
    title: 'The HTML is heavy',
    recommendation: 'Move large inline scripts, styles and data out of the HTML and shorten very long pages.',
    run: ({ pages }) => {
      const largest = Math.max(...pages.map((p) => p.htmlBytes));
      return { value: ramp(largest, 150_000, 1_000_000), detail: `Largest page is ${Math.round(largest / 1024)} KB of HTML`, affected: pages.filter((p) => p.htmlBytes > 150_000).map((p) => p.url) };
    },
  },
  {
    id: 'compression', category: 'performance', label: 'Compression', weight: 1.5,
    title: 'Pages are sent uncompressed',
    recommendation: 'Turn on Brotli or gzip on your server or CDN.',
    run: perPage((p) => p.compressed || p.htmlBytes < 2048, (f, t) => `${f} of ${t} pages are not compressed`),
  },
  {
    id: 'blocking-scripts', category: 'performance', label: 'Render-blocking scripts', weight: 1.5,
    title: 'Scripts block the page from showing',
    recommendation: 'Add defer or async to scripts in the <head>, or load them at the end of the page.',
    run: ({ pages }) => {
      const worst = Math.max(...pages.map((p) => p.blockingScripts));
      return { value: ramp(worst, 0, 6), detail: worst ? `Up to ${worst} blocking scripts in the <head>` : 'None found', affected: pages.filter((p) => p.blockingScripts > 0).map((p) => p.url) };
    },
  },
  {
    id: 'image-size', category: 'performance', label: 'Image dimensions', weight: 1,
    title: 'Images have no set dimensions',
    recommendation: 'Set width and height on images so the layout does not jump while they load.',
    run: perElement((p) => p.images, (p) => p.imagesWithoutSize, 'images have no width and height'),
  },
  {
    id: 'pagespeed', category: 'performance', label: 'Google PageSpeed (mobile)', weight: 5,
    title: 'Google PageSpeed rates the homepage as slow',
    recommendation: 'Start with the largest image or heading on the homepage: compress it, preload it and cut unused JavaScript.',
    run: ({ pageSpeed }) =>
      pageSpeed.status === 'ok'
        ? { value: pageSpeed.performanceScore / 100, detail: `Performance score ${pageSpeed.performanceScore}/100` }
        : null,
  },
  // --- Accessibility
  {
    id: 'image-alt', category: 'accessibility', label: 'Image alt text', weight: 3,
    title: 'Images have no alt text',
    recommendation: 'Describe each meaningful image in its alt attribute; use alt="" for decoration.',
    run: perElement((p) => p.images, (p) => p.imagesMissingAlt, 'images have no alt attribute'),
  },
  {
    id: 'lang', category: 'accessibility', label: 'Page language', weight: 1.5,
    title: 'The page language is not declared',
    recommendation: 'Set it on the html tag, for example <html lang="en">.',
    run: perPage((p) => p.lang, (f, t) => `${f} of ${t} pages have no lang attribute`),
  },
  {
    id: 'form-labels', category: 'accessibility', label: 'Form labels', weight: 2,
    title: 'Form fields have no label',
    recommendation: 'Connect a <label> to every field; a placeholder alone is not read reliably.',
    run: perElement((p) => p.inputs, (p) => p.inputsUnlabelled, 'form fields have no label'),
  },
  {
    id: 'link-text', category: 'accessibility', label: 'Link text', weight: 1.5,
    title: 'Links have no readable text',
    recommendation: 'Give icon and image links an aria-label or alt text that says where they lead.',
    run: perElement((p) => p.links, (p) => p.linksWithoutText, 'links have no readable text'),
  },
  {
    id: 'heading-order', category: 'accessibility', label: 'Heading order', weight: 1,
    title: 'Heading levels are skipped',
    recommendation: 'Go down one level at a time (H2, then H3); style headings with CSS, not by level.',
    run: perPage((p) => p.headingSkips === 0, (f, t) => `${f} of ${t} pages skip a heading level`),
  },
  {
    id: 'zoom', category: 'accessibility', label: 'Zoom allowed', weight: 1,
    title: 'Visitors cannot zoom in',
    recommendation: 'Remove user-scalable=no and maximum-scale=1 from the viewport tag.',
    run: perPage((p) => !/user-scalable\s*=\s*(no|0)|maximum-scale\s*=\s*1(\.0)?\s*(,|$)/i.test(p.viewport ?? ''), (f, t) => `${f} of ${t} pages block zooming`),
  },
  // --- Content
  {
    id: 'word-count', category: 'content', label: 'Enough text', weight: 3,
    title: 'Some pages have very little text',
    recommendation: 'Answer the questions a visitor has on that page; aim for at least 250 useful words.',
    run: ({ pages }) => {
      const thin = pages.filter((p) => p.wordCount < 250);
      const value = pages.reduce((sum, p) => sum + Math.min(1, p.wordCount / 250), 0) / pages.length;
      return { value, detail: thin.length ? `${thin.length} of ${pages.length} pages have under 250 words` : 'All pages have at least 250 words', affected: thin.map((p) => p.url) };
    },
  },
  {
    id: 'subheadings', category: 'content', label: 'Subheadings', weight: 1.5,
    title: 'Text is not broken up with subheadings',
    recommendation: 'Add H2 subheadings that let visitors scan the page.',
    run: perPage((p) => p.h2Count > 0, (f, t) => `${f} of ${t} pages have no H2`),
  },
  {
    id: 'unique-descriptions', category: 'content', label: 'Unique descriptions', weight: 1,
    title: 'Several pages share the same description',
    recommendation: 'Describe what is specific to each page.',
    run: ({ pages }) => {
      const same = duplicates(pages, (p) => p.metaDescription);
      if (pages.filter((p) => p.metaDescription).length < 2) return null;
      return { value: 1 - same.length / pages.length, detail: same.length ? `${same.length} pages reuse a description` : 'Every description is unique', affected: same };
    },
  },
  // --- Security and reliability
  {
    id: 'https', category: 'security', label: 'HTTPS', weight: 4,
    title: 'The site does not use HTTPS',
    recommendation: 'Install a free TLS certificate (for example from Let’s Encrypt) and serve every page over HTTPS.',
    run: ({ site }) => ({ value: site.https ? 1 : 0, detail: site.https ? 'Served over HTTPS' : 'Served over plain HTTP' }),
  },
  {
    id: 'https-redirect', category: 'security', label: 'HTTP to HTTPS redirect', weight: 1.5,
    title: 'HTTP visitors are not sent to HTTPS',
    recommendation: 'Redirect all http:// addresses to https:// with a permanent (301) redirect.',
    run: ({ site }) =>
      site.httpRedirectsToHttps === null
        ? null
        : { value: site.httpRedirectsToHttps ? 1 : 0, detail: site.httpRedirectsToHttps ? 'Redirects correctly' : 'http:// does not redirect to https://' },
  },
  {
    id: 'hsts', category: 'security', label: 'HSTS header', weight: 0.5,
    title: 'The HSTS header is missing',
    recommendation: 'Send Strict-Transport-Security so browsers always use HTTPS.',
    run: ({ site, hsts }) => (site.https ? { value: hsts ? 1 : 0, detail: hsts ? 'Present' : 'Not sent' } : null),
  },
  {
    id: 'page-status', category: 'security', label: 'Pages load', weight: 2,
    title: 'Some audited pages return an error',
    recommendation: 'Fix or redirect the listed pages, and update links that point to them.',
    run: perPage((p) => p.status < 400, (f, t) => `${f} of ${t} pages returned an error status`),
  },
  {
    id: 'broken-links', category: 'security', label: 'Internal links', weight: 2,
    title: 'Internal links are broken',
    recommendation: 'Correct or remove these links, or redirect the old addresses.',
    run: ({ site }) => {
      if (!site.linksChecked) return null;
      const broken = site.brokenLinks.length;
      return { value: 1 - broken / site.linksChecked, detail: broken ? `${broken} of ${site.linksChecked} sampled links are broken` : `All ${site.linksChecked} sampled links work`, affected: site.brokenLinks.map((l) => l.url) };
    },
  },
];

const SEVERITY_ORDER = { high: 0, medium: 1, low: 2 } as const;
const round2 = (value: number) => Math.round(value * 100) / 100;

export function scoreSite(facts: SiteFacts) {
  const checks: CheckResult[] = [];
  const issues: Issue[] = [];

  for (const rule of RULES) {
    const result = rule.run(facts);
    if (!result) continue;
    const { id, category, label, weight, title, recommendation } = rule;
    checks.push({ id, category, label, weight, value: round2(result.value), detail: result.detail });
    if (result.value >= 0.95) continue;
    // Impact = how important the check is, times how badly it failed.
    const impact = weight * (1 - result.value);
    issues.push({
      id,
      category,
      severity: impact >= 1.5 ? 'high' : impact >= 0.6 ? 'medium' : 'low',
      title,
      detail: result.detail,
      recommendation,
      affected: (result.affected ?? []).slice(0, MAX_AFFECTED),
    });
  }

  const categoryScores = Object.fromEntries(
    CATEGORIES.map((category) => {
      const own = checks.filter((check) => check.category === category);
      const total = own.reduce((sum, check) => sum + check.weight, 0);
      const earned = own.reduce((sum, check) => sum + check.weight * check.value, 0);
      return [category, total ? Math.round((earned / total) * 100) : 100];
    }),
  ) as Record<Category, number>;

  const overallScore = Math.round(
    CATEGORIES.reduce((sum, c) => sum + categoryScores[c] * CATEGORY_WEIGHTS[c], 0) / 100,
  );
  issues.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);
  return { checks, issues, categoryScores, overallScore };
}

export const skippedPageSpeed: PageSpeed = {
  status: 'skipped',
  reason: 'No PageSpeed API key is configured, so Core Web Vitals were not measured.',
};
