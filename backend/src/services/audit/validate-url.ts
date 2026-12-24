import { AppError, JobError } from '../../lib/errors.js';
import { safeFetch, type FetchedPage, type SafeFetch } from './fetcher.js';

const invalid = (message: string) => new AppError(422, 'INVALID_WEBSITE', message);

/** Turns user input into a URL, or explains what is wrong with it. */
export function normaliseUrl(input: string): { url: URL; schemeGiven: boolean } {
  const trimmed = input.trim();
  const schemeGiven = /^[a-z][a-z\d+.-]*:\/\//i.test(trimmed);
  let url: URL;
  try {
    url = new URL(schemeGiven ? trimmed : `https://${trimmed}`);
  } catch {
    throw invalid('That is not a valid website address. Try something like https://example.com.');
  }
  if (!/^https?:$/.test(url.protocol)) throw invalid('The address must start with http:// or https://.');
  if (url.username || url.password) throw invalid('Remove the username and password from the address.');
  if (!/\.[a-z][a-z\d-]*[a-z\d]$/i.test(url.hostname)) {
    throw invalid('Enter a full domain name, such as example.com.');
  }
  url.hash = '';
  return { url, schemeGiven };
}

/** Confirms the site is real and public: format, DNS, then a live request. */
export async function verifyWebsite(input: string, get: SafeFetch = safeFetch): Promise<string> {
  const { url, schemeGiven } = normaliseUrl(input);
  let page: FetchedPage;
  try {
    page = await get(url.href, { timeoutMs: 12_000, maxBytes: 100_000 }).catch((err) => {
      const domainMissing = err instanceof JobError && err.code === 'DOMAIN_NOT_FOUND';
      if (schemeGiven || domainMissing) throw err;
      // The user typed a bare domain; the site may be HTTP only.
      return get(url.href.replace(/^https/, 'http'), { timeoutMs: 12_000, maxBytes: 100_000 });
    });
  } catch (err) {
    if (err instanceof JobError) throw invalid(err.message);
    throw err;
  }
  if (page.status === 404 || page.status === 410) {
    throw invalid(`That page does not exist (HTTP ${page.status}).`);
  }
  if (page.status >= 500) {
    throw invalid(`The website is answering with an error (HTTP ${page.status}). Try again once it is back up.`);
  }
  // 401/403/429 proves the site is real; the audit itself will report the block.
  return page.url;
}
