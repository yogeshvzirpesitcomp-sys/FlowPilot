export const PLAN_IDS = ['free', 'pro', 'business'] as const;
export type PlanId = (typeof PLAN_IDS)[number];
export type PaidPlanId = Exclude<PlanId, 'free'>;

export interface Plan {
  id: PlanId;
  name: string;
  /** Monthly price in US cents. */
  priceCents: number;
  /** null = unlimited. */
  maxWebsites: number | null;
  minIntervalMinutes: number;
  aiSuggestions: boolean;
  /** Higher runs first in the job queue. */
  queuePriority: number;
}

export const PLANS: Record<PlanId, Plan> = {
  free: {
    id: 'free',
    name: 'Free',
    priceCents: 0,
    maxWebsites: 1,
    minIntervalMinutes: 1440,
    aiSuggestions: false,
    queuePriority: 0,
  },
  pro: {
    id: 'pro',
    name: 'Pro',
    priceCents: 1900,
    maxWebsites: 10,
    minIntervalMinutes: 60,
    aiSuggestions: true,
    queuePriority: 0,
  },
  business: {
    id: 'business',
    name: 'Business',
    priceCents: 4900,
    maxWebsites: null,
    minIntervalMinutes: 15,
    aiSuggestions: true,
    queuePriority: 10,
  },
};

/** Schedules a user can pick from. */
export const INTERVALS = [15, 60, 360, 720, 1440, 10080] as const;

export const isPaidPlan = (value: unknown): value is PaidPlanId =>
  value === 'pro' || value === 'business';

export const withinWebsiteLimit = (plan: Plan, countAfter: number) =>
  plan.maxWebsites === null || countAfter <= plan.maxWebsites;

/** The stored interval is the user's wish; the plan decides how often it really runs. */
export const effectiveInterval = (plan: Plan, wantedMinutes: number) =>
  Math.max(plan.minIntervalMinutes, wantedMinutes);
