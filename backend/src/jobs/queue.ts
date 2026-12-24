import { randomUUID } from 'node:crypto';
import { PLANS, effectiveInterval, type Plan } from '../config/plans.js';
import { env } from '../config/env.js';
import { JobError, isDuplicateKey } from '../lib/errors.js';
import { logger } from '../lib/logger.js';
import { Run, User, Website, type RunDoc, type UserDoc, type WebsiteDoc } from '../models/index.js';
import { generateSuggestions } from '../services/ai/index.js';
import { auditWebsite } from '../services/audit/index.js';
import { effectivePlan } from '../services/entitlements.js';
import { sendMail } from '../services/mail.js';

/** Longer than the audit deadline and the AI timeout, so a live worker never loses its lease. */
export const LEASE_MS = 180_000;
export const MAX_ATTEMPTS = { audit: 3, ai: 4 } as const;
type Phase = keyof typeof MAX_ATTEMPTS;

/** 30s, 60s, 120s... with jitter, capped at 10 minutes. */
export const backoffMs = (attempt: number, random = Math.random()) =>
  Math.round(Math.min(600_000, 30_000 * 2 ** (attempt - 1)) * (0.8 + random * 0.4));

// ---------------------------------------------------------------- enqueue

/** Adds a run unless this slot was already queued or the website has an open run. */
async function insertRun(site: WebsiteDoc, plan: Plan, runKey: string, trigger: RunDoc['trigger']) {
  try {
    return await Run.create({
      websiteId: site._id,
      userId: site.userId,
      runKey,
      trigger,
      priority: plan.queuePriority,
      availableAt: new Date(),
    });
  } catch (err) {
    if (isDuplicateKey(err)) return null;
    throw err;
  }
}

/**
 * Queues the due slot of a website and moves the schedule on.
 * If we crash between the two writes, the next tick repeats the insert with the same
 * runKey, the unique index rejects it, and only the schedule moves.
 */
export async function scheduleWebsite(site: WebsiteDoc, user: UserDoc, now = new Date()) {
  const plan = effectivePlan(user, now);
  const slot = site.nextRunAt;
  if (!user.disabledAt) {
    await insertRun(site, plan, `${site.id}:${slot.getTime()}`, site.lastRunAt ? 'schedule' : 'created');
  }
  // Missed slots (server asleep, website paused) collapse into this one run.
  const step = effectiveInterval(plan, site.intervalMinutes) * 60_000;
  const missed = Math.max(0, Math.floor((now.getTime() - slot.getTime()) / step));
  await Website.updateOne(
    { _id: site._id, nextRunAt: slot },
    { nextRunAt: new Date(slot.getTime() + (missed + 1) * step), ...(user.disabledAt ? {} : { lastRunAt: now }) },
  );
}

export async function scheduleDueWebsites(now = new Date()) {
  const due = await Website.find({ status: 'active', nextRunAt: { $lte: now } })
    .sort({ nextRunAt: 1 })
    .limit(500);
  const users = await User.find({ _id: { $in: [...new Set(due.map((site) => String(site.userId)))] } });
  const byId = new Map(users.map((user) => [user.id as string, user]));
  for (const site of due) {
    const user = byId.get(String(site.userId));
    if (user) await scheduleWebsite(site, user, now);
  }
  return due.length;
}

export async function enqueueManualRun(site: WebsiteDoc, user: UserDoc) {
  const run = await insertRun(site, effectivePlan(user), `${site.id}:manual:${randomUUID()}`, 'manual');
  if (run) await Website.updateOne({ _id: site._id }, { lastRunAt: new Date() });
  return run;
}

// ---------------------------------------------------------------- claim

/**
 * Atomically leases one run. Expired leases (crashed workers) are picked up first.
 * `fair` ignores plan priority, so steady Business traffic cannot starve other plans.
 */
export async function claimRun({ fair = false, now = new Date() } = {}): Promise<RunDoc | null> {
  const lease = {
    $set: {
      status: 'running' as const,
      lockToken: randomUUID(),
      lockedUntil: new Date(now.getTime() + LEASE_MS),
    },
    $inc: { attempts: 1 },
  };
  const options = { returnDocument: 'after' as const };
  const crashed = await Run.findOneAndUpdate(
    { status: 'running', lockedUntil: { $lt: now } },
    lease,
    { ...options, sort: { lockedUntil: 1 } },
  );
  const run =
    crashed ??
    (await Run.findOneAndUpdate({ status: 'queued', availableAt: { $lte: now } }, lease, {
      ...options,
      sort: fair ? { availableAt: 1 } : { priority: -1, availableAt: 1 },
    }));
  return run as RunDoc | null;
}

// ---------------------------------------------------------------- process

/** Every write is fenced by the lease token: a worker that lost its lease changes nothing. */
const updateOwned = (run: RunDoc, update: Record<string, unknown>) =>
  Run.findOneAndUpdate({ _id: run._id, lockToken: run.lockToken }, update, {
    returnDocument: 'after',
  }) as unknown as Promise<RunDoc | null>;

const released = { lockToken: null, lockedUntil: null };

async function finish(run: RunDoc, fields: Record<string, unknown>) {
  const done = await updateOwned(run, {
    $set: { ...fields, ...released, phase: 'done', open: false, finishedAt: new Date() },
  });
  if (!done) return;
  const status = done.status as 'succeeded' | 'failed';
  const before = await Website.findOneAndUpdate(
    { _id: run.websiteId },
    { lastRunStatus: status, ...(done.score === null ? {} : { lastScore: done.score }) },
  );
  // Alert on the change to "failing", not on every failed run.
  if (status === 'failed' && before && before.lastRunStatus !== 'failed') {
    const user = await User.findById(run.userId);
    if (user && !user.disabledAt) {
      await sendMail({
        to: user.email,
        subject: `FlowPilot could not audit ${before.name}`,
        text: `${done.error?.message ?? 'The audit failed.'}\n\nDetails: ${env.FRONTEND_URL}/websites/${before.id}`,
      });
    }
  }
}

const asJobError = (err: unknown) =>
  err instanceof JobError
    ? err
    : new JobError('INTERNAL', 'Something went wrong on our side while running this audit.', true);

/** Retries transient failures with backoff; returns false when the phase is out of chances. */
async function retryLater(run: RunDoc, phase: Phase, error: JobError) {
  const entry = { at: new Date(), phase, code: error.code, message: error.message };
  const canRetry = error.transient && run.attempts < MAX_ATTEMPTS[phase];
  const wait = Math.max(backoffMs(run.attempts), Math.min(error.retryAfterMs ?? 0, 900_000));
  await updateOwned(run, {
    $push: { attemptLog: entry },
    ...(canRetry
      ? { $set: { ...released, status: 'queued', availableAt: new Date(Date.now() + wait) } }
      : {}),
  });
  return canRetry;
}

export interface JobDeps {
  audit: typeof auditWebsite;
  suggest: typeof generateSuggestions;
}
const defaultDeps: JobDeps = { audit: auditWebsite, suggest: generateSuggestions };

export async function processRun(claimed: RunDoc, deps: JobDeps = defaultDeps): Promise<void> {
  let run = claimed;
  const [site, user] = await Promise.all([Website.findById(run.websiteId), User.findById(run.userId)]);
  if (!site || !user || user.disabledAt || site.status === 'paused') {
    const message = !site || !user ? 'The website was removed.' : user.disabledAt ? 'The account is disabled.' : 'The website was paused before the audit started.';
    // A saved report is kept even if the AI step is now moot.
    if (!run.report) return finish(run, { status: 'failed', error: { code: 'CANCELLED', message }, aiStatus: 'failed' });
  }

  // --- Phase 1: audit. Skipped when an earlier attempt already saved the report.
  if (run.phase === 'audit' && site) {
    if (run.attempts > MAX_ATTEMPTS.audit) {
      return finish(run, {
        status: 'failed',
        aiStatus: 'failed',
        error: { code: 'CRASHED', message: 'The audit was interrupted several times and was stopped.' },
      });
    }
    if (!run.startedAt) await updateOwned(run, { $set: { startedAt: new Date() } });
    try {
      const report = await deps.audit(site.url);
      const saved = await updateOwned(run, {
        $set: {
          report,
          score: report.overallScore,
          phase: 'ai',
          attempts: 1,
          lockedUntil: new Date(Date.now() + LEASE_MS),
        },
      });
      if (!saved) return; // Lost the lease or the website was deleted.
      run = saved;
    } catch (err) {
      const error = asJobError(err);
      if (error.code === 'INTERNAL') logger.error({ err, runId: run.id }, 'Audit crashed');
      if (await retryLater(run, 'audit', error)) return;
      return finish(run, {
        status: 'failed',
        aiStatus: 'failed',
        error: { code: error.code, message: error.message },
      });
    }
  }

  // --- Phase 2: AI. Works from the saved report, so retries never crawl the site again.
  if (!run.report) return;
  const plan = user ? effectivePlan(user) : PLANS.free;
  if (!plan.aiSuggestions) return finish(run, { status: 'succeeded', aiStatus: 'not_in_plan' });
  if (run.attempts > MAX_ATTEMPTS.ai) {
    return finish(run, { status: 'succeeded', aiStatus: 'failed', aiError: 'The AI step was interrupted several times.' });
  }
  try {
    const ai = await deps.suggest(run.report);
    await finish(run, { status: 'succeeded', aiStatus: 'succeeded', ai });
  } catch (err) {
    const error = asJobError(err);
    if (error.code === 'INTERNAL') logger.error({ err, runId: run.id }, 'AI step crashed');
    if (await retryLater(run, 'ai', error)) return;
    // The audit itself worked, so the run succeeds without suggestions.
    await finish(run, { status: 'succeeded', aiStatus: 'failed', aiError: error.message });
  }
}

/** Hands a run back on shutdown without using up an attempt. */
export const releaseRun = (run: RunDoc) =>
  updateOwned(run, { $set: { ...released, status: 'queued', availableAt: new Date() }, $inc: { attempts: -1 } });
