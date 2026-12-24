import { effectiveInterval, withinWebsiteLimit, type Plan } from '../config/plans.js';
import { AppError, conflict, forbidden, isDuplicateKey, notFound } from '../lib/errors.js';
import { enqueueManualRun, scheduleWebsite } from '../jobs/queue.js';
import { Run, Website, type RunDoc, type UserDoc, type WebsiteDoc } from '../models/index.js';
import { verifyWebsite } from './audit/validate-url.js';
import { effectivePlan, withQuotaLock } from './entitlements.js';

const RUNS_PAGE = 20;
const FAILED_RETRY_MS = 60_000;
const EVERY = { free: 'day', pro: 'hour', business: '15 minutes' } as const;

const websiteLimitError = (plan: Plan) =>
  forbidden(
    'WEBSITE_LIMIT',
    `The ${plan.name} plan includes ${plan.maxWebsites} active website${plan.maxWebsites === 1 ? '' : 's'}. Upgrade to add more.`,
  );

function assertInterval(plan: Plan, minutes: number) {
  if (minutes >= plan.minIntervalMinutes) return;
  throw forbidden('INTERVAL_LIMIT', `The ${plan.name} plan cannot audit that often. Pick a longer schedule or upgrade.`);
}

async function findOwned(user: UserDoc, id: string) {
  const site = await Website.findOne({ _id: id, userId: user._id });
  if (!site) throw notFound('Website');
  return site;
}

type OpenRun = Pick<RunDoc, 'id' | 'status' | 'phase' | 'attempts'> | null;

const toView = (site: WebsiteDoc, plan: Plan, openRun: OpenRun) => ({
  id: site.id as string,
  name: site.name,
  url: site.url,
  intervalMinutes: site.intervalMinutes,
  effectiveIntervalMinutes: effectiveInterval(plan, site.intervalMinutes),
  status: site.status,
  pausedReason: site.pausedReason ?? null,
  nextRunAt: site.status === 'active' ? site.nextRunAt : null,
  lastRunAt: site.lastRunAt ?? null,
  lastRunStatus: site.lastRunStatus ?? null,
  lastScore: site.lastScore ?? null,
  openRun: openRun && { id: openRun.id as string, status: openRun.status, phase: openRun.phase },
});

const withOpenRun = async (site: WebsiteDoc, plan: Plan) =>
  toView(site, plan, (await Run.findOne({ websiteId: site._id, open: true }).select('status phase attempts')) as OpenRun);

export async function listWebsites(user: UserDoc) {
  const plan = effectivePlan(user);
  const sites = await Website.find({ userId: user._id }).sort({ createdAt: -1 });
  const open = await Run.find({ websiteId: { $in: sites.map((s) => s._id) }, open: true }).select('websiteId status phase attempts');
  const bySite = new Map(open.map((run) => [String(run.websiteId), run as unknown as OpenRun]));
  return sites.map((site) => toView(site, plan, bySite.get(site.id) ?? null));
}

export const getWebsite = async (user: UserDoc, id: string) =>
  withOpenRun(await findOwned(user, id), effectivePlan(user));

export async function createWebsite(user: UserDoc, input: { url: string; name?: string; intervalMinutes: number }) {
  const plan = effectivePlan(user);
  assertInterval(plan, input.intervalMinutes);
  // Cheap check first, so nobody waits for a live request only to hit the limit.
  if (!withinWebsiteLimit(plan, (await Website.countDocuments({ userId: user._id })) + 1)) {
    throw websiteLimitError(plan);
  }
  const url = await verifyWebsite(input.url);

  const site = await withQuotaLock(user._id, async (fresh) => {
    const current = effectivePlan(fresh);
    assertInterval(current, input.intervalMinutes);
    if (!withinWebsiteLimit(current, (await Website.countDocuments({ userId: fresh._id })) + 1)) {
      throw websiteLimitError(current);
    }
    return saveUnique(() =>
      Website.create({
        userId: fresh._id,
        url,
        name: input.name || new URL(url).hostname.replace(/^www\./, ''),
        intervalMinutes: input.intervalMinutes,
        nextRunAt: new Date(),
      }),
    );
  });
  // Already due, so the scheduler would queue it anyway; doing it now saves the wait.
  await scheduleWebsite(site, user);
  return getWebsite(user, site.id);
}

async function saveUnique<T>(save: () => Promise<T>) {
  try {
    return await save();
  } catch (err) {
    if (isDuplicateKey(err)) throw conflict('DUPLICATE_WEBSITE', 'You have already added this website.');
    throw err;
  }
}

export async function updateWebsite(
  user: UserDoc,
  id: string,
  input: { url?: string; name?: string; intervalMinutes?: number; status?: 'active' | 'paused' },
) {
  const site = await findOwned(user, id);
  const url = input.url !== undefined && input.url !== site.url ? await verifyWebsite(input.url) : site.url;

  return withQuotaLock(user._id, async (fresh) => {
    const plan = effectivePlan(fresh);
    const set: Record<string, unknown> = { url };
    if (input.name !== undefined) set.name = input.name;

    let interval = site.intervalMinutes;
    if (input.intervalMinutes !== undefined && input.intervalMinutes !== interval) {
      assertInterval(plan, input.intervalMinutes);
      interval = input.intervalMinutes;
      set.intervalMinutes = interval;
    }
    if (input.status === 'paused' && site.status === 'active') {
      Object.assign(set, { status: 'paused', pausedReason: 'user' });
    }
    if (input.status === 'active' && site.status === 'paused') {
      const active = await Website.countDocuments({ userId: fresh._id, status: 'active' });
      if (!withinWebsiteLimit(plan, active + 1)) throw websiteLimitError(plan);
      Object.assign(set, { status: 'active', pausedReason: null });
    }
    if (set.intervalMinutes || set.status === 'active') {
      const next = (site.lastRunAt?.getTime() ?? 0) + effectiveInterval(plan, interval) * 60_000;
      set.nextRunAt = new Date(Math.max(next, Date.now()));
    }
    const updated = await saveUnique(() =>
      Website.findOneAndUpdate({ _id: site._id, userId: fresh._id }, { $set: set }, { returnDocument: 'after' }),
    );
    if (!updated) throw notFound('Website');
    return withOpenRun(updated, plan);
  });
}

export async function deleteWebsite(user: UserDoc, id: string) {
  const site = await findOwned(user, id);
  // Website first: the worker checks it, so no new results appear for a deleted site.
  await Website.deleteOne({ _id: site._id });
  await Run.deleteMany({ websiteId: site._id });
}

/** "Run now" follows the plan's shortest schedule, otherwise it would be a way around it. */
export async function runNow(user: UserDoc, id: string) {
  const site = await findOwned(user, id);
  if (site.status === 'paused') throw conflict('PAUSED', 'Resume this website before running an audit.');
  const plan = effectivePlan(user);
  const last = await Run.findOne({ websiteId: site._id }).sort({ createdAt: -1 }).select('open status createdAt');
  if (last?.open) throw conflict('ALREADY_RUNNING', 'An audit is already queued or running.');
  if (last) {
    const wait = last.status === 'failed' ? FAILED_RETRY_MS : plan.minIntervalMinutes * 60_000;
    const availableAt = new Date(last.createdAt.getTime() + wait);
    if (availableAt > new Date()) {
      const message =
        last.status === 'failed'
          ? 'The last audit has only just failed. Give it a minute.'
          : `The ${plan.name} plan allows one audit every ${EVERY[plan.id]}.`;
      throw new AppError(429, 'RUN_TOO_SOON', message, { availableAt });
    }
  }
  if (!(await enqueueManualRun(site, user))) {
    throw conflict('ALREADY_RUNNING', 'An audit is already queued or running.');
  }
  return getWebsite(user, id);
}

const summary = (run: RunDoc) => ({
  id: run.id as string,
  trigger: run.trigger,
  status: run.status,
  phase: run.phase,
  attempts: run.attempts,
  createdAt: run.createdAt,
  startedAt: run.startedAt ?? null,
  finishedAt: run.finishedAt ?? null,
  retryAt: run.status === 'queued' && run.attemptLog.length ? run.availableAt : null,
  error: run.error ? { code: run.error.code, message: run.error.message } : null,
  score: run.score ?? null,
  aiStatus: run.aiStatus,
});

export async function listRuns(user: UserDoc, websiteId: string, page: number) {
  const site = await findOwned(user, websiteId);
  const [runs, total] = await Promise.all([
    Run.find({ websiteId: site._id })
      .sort({ createdAt: -1 })
      .skip((page - 1) * RUNS_PAGE)
      .limit(RUNS_PAGE)
      .select('-report -ai'),
    Run.countDocuments({ websiteId: site._id }),
  ]);
  return { runs: runs.map((run) => summary(run as unknown as RunDoc)), total, page, pageSize: RUNS_PAGE };
}

export async function getRun(user: UserDoc, id: string) {
  const run = (await Run.findOne({ _id: id, userId: user._id })) as unknown as RunDoc | null;
  if (!run) throw notFound('Run');
  return {
    ...summary(run),
    websiteId: String(run.websiteId),
    attemptLog: run.attemptLog.map(({ at, phase, code, message }) => ({ at, phase, code, message })),
    report: run.report,
    ai: run.ai,
    aiError: run.aiError ?? null,
  };
}
