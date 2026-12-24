export const CATEGORIES = ['seo', 'performance', 'accessibility', 'content', 'security'] as const;
export type Category = (typeof CATEGORIES)[number];
export type Severity = 'high' | 'medium' | 'low';

export interface CheckResult {
  id: string;
  category: Category;
  label: string;
  /** Share of the category score this check carries, relative to its siblings. */
  weight: number;
  /** 0 (failed) to 1 (passed). */
  value: number;
  /** What was measured, in plain words. */
  detail: string;
}

export interface Issue {
  id: string;
  category: Category;
  severity: Severity;
  title: string;
  detail: string;
  recommendation: string;
  /** Pages or links concerned, capped. */
  affected: string[];
}

export interface PageSummary {
  url: string;
  status: number;
  responseMs: number;
  htmlBytes: number;
  title: string | null;
  metaDescription: string | null;
  h1: string[];
  headingCount: number;
  wordCount: number;
  images: number;
  imagesMissingAlt: number;
  structuredDataTypes: string[];
}

export type PageSpeed =
  | {
      status: 'ok';
      performanceScore: number;
      lcpMs: number | null;
      cls: number | null;
      tbtMs: number | null;
    }
  | { status: 'skipped' | 'unavailable'; reason: string };

export interface AuditReport {
  version: 1;
  url: string;
  finalUrl: string;
  auditedAt: string;
  overallScore: number;
  categoryScores: Record<Category, number>;
  pages: PageSummary[];
  site: {
    https: boolean;
    httpRedirectsToHttps: boolean | null;
    robotsTxt: boolean;
    sitemapUrl: string | null;
    linksChecked: number;
    brokenLinks: { url: string; status: number | null }[];
  };
  pageSpeed: PageSpeed;
  checks: CheckResult[];
  issues: Issue[];
  /** Things the reader should know about how complete this audit is. */
  notes: string[];
}
