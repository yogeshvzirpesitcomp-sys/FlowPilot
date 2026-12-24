import * as cheerio from 'cheerio';
import type { FetchedPage } from './fetcher.js';
import type { PageSummary } from './types.js';

export interface ParsedPage extends PageSummary {
  noindex: boolean;
  canonical: boolean;
  viewport: string | null;
  lang: boolean;
  openGraph: boolean;
  h2Count: number;
  headingSkips: number;
  blockingScripts: number;
  imagesWithoutSize: number;
  inputs: number;
  inputsUnlabelled: number;
  links: number;
  linksWithoutText: number;
  compressed: boolean;
  internalLinks: string[];
}

const SKIP_EXTENSIONS =
  /\.(pdf|jpe?g|png|gif|svg|webp|avif|ico|zip|gz|mp[34]|mov|avi|docx?|xlsx?|pptx?|css|js|json|xml|rss|woff2?)$/i;

const bareHost = (host: string) => host.toLowerCase().replace(/^www\./, '');
export const isSameSite = (a: URL, b: URL) => bareHost(a.host) === bareHost(b.host);

function collectTypes(node: unknown, into: Set<string>) {
  if (Array.isArray(node)) return node.forEach((child) => collectTypes(child, into));
  if (!node || typeof node !== 'object') return;
  const record = node as Record<string, unknown>;
  for (const type of [record['@type']].flat()) if (typeof type === 'string') into.add(type.slice(0, 60));
  if (record['@graph']) collectTypes(record['@graph'], into);
}

export function parsePage(page: FetchedPage): ParsedPage {
  const $ = cheerio.load(page.body);
  const base = new URL(page.url);
  const meta = (name: string) =>
    $(`meta[name="${name}" i]`).first().attr('content')?.replace(/\s+/g, ' ').trim() || null;
  const text = (value: string) => value.replace(/\s+/g, ' ').trim();

  const types = new Set<string>();
  $('script[type="application/ld+json"]').each((_, el) => {
    try {
      collectTypes(JSON.parse($(el).text()), types);
    } catch {
      // Broken JSON-LD counts as missing.
    }
  });
  $('[itemscope][itemtype]').each((_, el) => {
    const type = $(el).attr('itemtype')?.split('/').pop();
    if (type) types.add(type.slice(0, 60));
  });

  const levels = $('h1,h2,h3,h4,h5,h6')
    .toArray()
    .map((el) => Number(el.tagName[1]));
  const headingSkips = levels.filter((level, i) => i > 0 && level - (levels[i - 1] ?? 0) > 1).length;

  const hasName = (el: Parameters<typeof $>[0]) => {
    const node = $(el);
    return Boolean(
      node.attr('aria-label')?.trim() || node.attr('aria-labelledby') || node.attr('title')?.trim(),
    );
  };

  const images = $('img').toArray();
  const inputs = $('input,select,textarea')
    .toArray()
    .filter((el) => !['hidden', 'submit', 'button', 'reset', 'image'].includes($(el).attr('type') ?? ''));
  const labelFor = new Set($('label[for]').toArray().map((el) => $(el).attr('for')));
  const anchors = $('a[href]').toArray();

  const internalLinks = new Set<string>();
  for (const el of anchors) {
    const href = $(el).attr('href');
    if (!href) continue;
    let url: URL;
    try {
      url = new URL(href, base);
    } catch {
      continue;
    }
    if (!/^https?:$/.test(url.protocol) || !isSameSite(url, base)) continue;
    if (SKIP_EXTENSIONS.test(url.pathname)) continue;
    // Never follow links that could change something for the visitor.
    if (/(log|sign)-?out|unsubscribe|add-to-cart|delete/i.test(url.pathname + url.search)) continue;
    url.hash = '';
    if (url.pathname === base.pathname && url.search === base.search) continue;
    internalLinks.add(url.href);
  }

  // Everything that needs scripts/styles is done; drop them to count visible words.
  const headBlocking = $('head script[src]:not([async]):not([defer]):not([type="module"])').length;
  const body = $('body').clone();
  body.find('script,style,noscript,template,svg').remove();
  // Pad tags so words in neighbouring blocks are not glued together.
  const words = text(cheerio.load((body.html() ?? '').replace(/</g, ' <')).text());

  return {
    url: page.url,
    status: page.status,
    responseMs: page.responseMs,
    htmlBytes: page.bytes,
    title: text($('head title').first().text()).slice(0, 300) || null,
    metaDescription: meta('description')?.slice(0, 600) ?? null,
    h1: $('h1').toArray().map((el) => text($(el).text()).slice(0, 200)).filter(Boolean).slice(0, 5),
    headingCount: levels.length,
    wordCount: words ? words.split(' ').length : 0,
    images: images.length,
    // alt="" is correct for decorative images; only a missing attribute is a fault.
    imagesMissingAlt: images.filter((el) => $(el).attr('alt') === undefined && $(el).attr('role') !== 'presentation').length,
    structuredDataTypes: [...types].slice(0, 20),
    noindex: /noindex/i.test(`${meta('robots') ?? ''} ${page.headers.get('x-robots-tag') ?? ''}`),
    canonical: Boolean($('link[rel="canonical" i]').attr('href')),
    viewport: meta('viewport'),
    lang: Boolean($('html').attr('lang')?.trim()),
    openGraph: $('meta[property="og:title"]').length > 0,
    h2Count: levels.filter((level) => level === 2).length,
    headingSkips,
    blockingScripts: headBlocking,
    imagesWithoutSize: images.filter((el) => !($(el).attr('width') && $(el).attr('height')) && !/aspect-ratio|height/.test($(el).attr('style') ?? '')).length,
    inputs: inputs.length,
    inputsUnlabelled: inputs.filter((el) => {
      const id = $(el).attr('id');
      return !(id && labelFor.has(id)) && !$(el).closest('label').length && !hasName(el);
    }).length,
    links: anchors.length,
    linksWithoutText: anchors.filter(
      (el) =>
        !text($(el).text()) &&
        !hasName(el) &&
        !$(el).find('img[alt]:not([alt=""]),svg title,[aria-label]').length,
    ).length,
    compressed: /gzip|br|deflate|zstd/i.test(page.headers.get('content-encoding') ?? ''),
    internalLinks: [...internalLinks],
  };
}
