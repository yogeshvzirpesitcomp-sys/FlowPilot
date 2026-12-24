export type PlanId = 'free' | 'pro' | 'business';

export interface User {
  id: string;
  name: string;
  email: string;
  role: 'user' | 'admin';
  plan: PlanId;
}

export interface Plan {
  id: PlanId;
  name: string;
  priceCents: number;
  maxWebsites: number | null;
  minIntervalMinutes: number;
  aiSuggestions: boolean;
  queuePriority: number;
}

export interface Billing {
  provider: 'stripe' | 'mock';
  subscription: {
    plan: PlanId;
    status: 'none' | 'active' | 'past_due' | 'cancelled';
    currentPeriodEnd: string | null;
    cancelAtPeriodEnd: boolean;
    graceUntil: string | null;
  };
  effectivePlan: PlanId;
  websites: { total: number; active: number };
  plans: Plan[];
}

export interface Website {
  id: string;
  name: string;
  url: string;
  intervalMinutes: number;
  effectiveIntervalMinutes: number;
  status: 'active' | 'paused';
  pausedReason: 'user' | 'plan_limit' | null;
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastRunStatus: 'succeeded' | 'failed' | null;
  lastScore: number | null;
  openRun: { id: string; status: 'queued' | 'running'; phase: 'audit' | 'ai' } | null;
}

export interface RunSummary {
  id: string;
  trigger: 'schedule' | 'manual' | 'created';
  status: 'queued' | 'running' | 'succeeded' | 'failed';
  phase: 'audit' | 'ai' | 'done';
  attempts: number;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  retryAt: string | null;
  error: { code: string; message: string } | null;
  score: number | null;
  aiStatus: 'pending' | 'succeeded' | 'failed' | 'not_in_plan';
}

export interface RunPage {
  runs: RunSummary[];
  total: number;
  page: number;
  pageSize: number;
}

export type Category = 'seo' | 'performance' | 'accessibility' | 'content' | 'security';
export type Level = 'high' | 'medium' | 'low';

export interface Report {
  finalUrl: string;
  auditedAt: string;
  overallScore: number;
  categoryScores: Record<Category, number>;
  pages: {
    url: string;
    status: number;
    responseMs: number;
    htmlBytes: number;
    title: string | null;
    wordCount: number;
  }[];
  pageSpeed:
    | { status: 'ok'; performanceScore: number; lcpMs: number | null; cls: number | null; tbtMs: number | null }
    | { status: 'skipped' | 'unavailable'; reason: string };
  checks: { id: string; category: Category; label: string; value: number; detail: string }[];
  issues: {
    id: string;
    category: Category;
    severity: Level;
    title: string;
    detail: string;
    recommendation: string;
    affected: string[];
  }[];
  notes: string[];
}

export interface AiResult {
  summary: string;
  suggestions: {
    title: string;
    area: 'seo' | 'speed' | 'accessibility' | 'content';
    priority: Level;
    whatToUpdate: string;
    why: string;
  }[];
  provider: string;
  model: string;
}

export interface RunDetail extends RunSummary {
  websiteId: string;
  attemptLog: { at: string; phase: string; code: string; message: string }[];
  report: Report | null;
  ai: AiResult | null;
  aiError: string | null;
}

export interface AdminUser {
  id: string;
  name: string;
  email: string;
  role: 'user' | 'admin';
  plan: PlanId;
  subscriptionStatus: string;
  disabled: boolean;
  createdAt: string;
  websites: number;
}
export interface AdminUserPage {
  users: AdminUser[];
  total: number;
  page: number;
  pageSize: number;
}
