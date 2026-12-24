import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LEASE_MS, backoffMs, claimRun, processRun, releaseRun, scheduleDueWebsites, scheduleWebsite, type JobDeps } from '../src/jobs/queue.js';
import { JobError } from '../src/lib/errors.js';
import { Run, User, Website, type RunDoc } from '../src/models/index.js';
import { mailer } from '../src/services/mail.js';
import { addSite, fakeReport, loadUser, signup, subscribe } from './helpers.js';

const ai = { summary: 's', suggestions: [], provider: 'mock', model: 'm', generatedAt: '' };
const deps = (over: Partial<JobDeps> = {}) => ({
  audit: vi.fn(async () => fakeReport()),
  suggest: vi.fn(async () => ai),
  ...over,
});
const claim = async (options?: Parameters<typeof claimRun>[0]) => (await claimRun(options)) as RunDoc;
const reload = async (run: RunDoc) => (await Run.findById(run._id)) as unknown as RunDoc;
const makeDue = (run: RunDoc) => Run.updateOne({ _id: run._id }, { availableAt: new Date() });

async function siteFor(plan: 'free' | 'pro' | 'business') {
  const { agent, id } = await signup();
  if (plan !== 'free') await subscribe(agent, plan);
  return { site: await addSite(id), user: await loadUser(id) };
}

beforeEach(async () => {
  await Promise.all([Run.deleteMany({}), Website.deleteMany({})]);
});
afterEach(() => vi.restoreAllMocks());

describe('scheduling', () => {
  it('queues one run per slot, even with parallel schedulers or after a crash', async () => {
    const { site, user } = await siteFor('free');
    await Promise.all([scheduleDueWebsites(), scheduleDueWebsites(), scheduleDueWebsites()]);
    expect(await Run.countDocuments()).toBe(1);

    // Crash after the insert, before the schedule moved: the slot is replayed.
    await Run.updateMany({}, { open: false, status: 'succeeded' });
    await Website.updateOne({ _id: site._id }, { nextRunAt: site.nextRunAt });
    await scheduleWebsite(site, user);
    expect(await Run.countDocuments()).toBe(1);
    const next = (await Website.findById(site._id))?.nextRunAt as Date;
    expect(next.getTime() - site.nextRunAt.getTime()).toBe(1440 * 60_000);
  });

  it('collapses missed slots into one run', async () => {
    const { site } = await siteFor('free');
    await Website.updateOne({ _id: site._id }, { nextRunAt: new Date(Date.now() - 5.5 * 86_400_000) });
    await scheduleDueWebsites();
    await scheduleDueWebsites();
    expect(await Run.countDocuments()).toBe(1);
    expect((await Website.findById(site._id))?.nextRunAt.getTime()).toBeGreaterThan(Date.now());
  });

  it('skips paused websites and disabled accounts', async () => {
    const a = await siteFor('free');
    const b = await siteFor('free');
    await Website.updateOne({ _id: a.site._id }, { status: 'paused' });
    await User.updateOne({ _id: b.user._id }, { disabledAt: new Date() });
    await scheduleDueWebsites();
    expect(await Run.countDocuments()).toBe(0);
  });

  it('serves Business first, except in the fair lane', async () => {
    const free = await siteFor('free');
    await scheduleWebsite(free.site, free.user);
    const business = await siteFor('business');
    await scheduleWebsite(business.site, business.user);
    const first = await claim();
    expect(String(first.websiteId)).toBe(business.site.id);
    await releaseRun(first);
    await Run.updateOne({ websiteId: free.site._id }, { availableAt: new Date(Date.now() - 1000) });
    expect(String((await claim({ fair: true })).websiteId)).toBe(free.site.id);
  });

  it('never gives one run to two workers', async () => {
    const { site, user } = await siteFor('free');
    await scheduleWebsite(site, user);
    const claims = await Promise.all(Array.from({ length: 8 }, () => claimRun()));
    expect(claims.filter(Boolean)).toHaveLength(1);
  });
});

describe('processing', () => {
  it('Free gets the report only; Pro gets suggestions made from the report', async () => {
    for (const plan of ['free', 'pro'] as const) {
      const { site, user } = await siteFor(plan);
      await scheduleWebsite(site, user);
      const d = deps();
      const run = await claim();
      await processRun(run, d);
      const done = await reload(run);
      expect(done).toMatchObject({ status: 'succeeded', open: false, score: 80 });
      expect(done.aiStatus).toBe(plan === 'free' ? 'not_in_plan' : 'succeeded');
      if (plan === 'free') expect(d.suggest).not.toHaveBeenCalled();
      else expect(d.suggest).toHaveBeenCalledWith(expect.objectContaining({ overallScore: 80 }));
      expect((await Website.findById(site._id))?.lastScore).toBe(80);
    }
  });

  it('retries transient failures with backoff, then fails with the reason and one alert', async () => {
    const send = vi.spyOn(mailer, 'send').mockResolvedValue();
    const { site, user } = await siteFor('free');
    await scheduleWebsite(site, user);
    const d = deps({ audit: vi.fn().mockRejectedValue(new JobError('TIMEOUT', 'Too slow', true)) });
    let run = await claim();
    for (let attempt = 1; attempt < 3; attempt++) {
      await processRun(run, d);
      const waiting = await reload(run);
      expect(waiting.status).toBe('queued');
      expect(waiting.availableAt.getTime()).toBeGreaterThan(Date.now() + 20_000);
      expect(await claimRun()).toBeNull();
      await makeDue(run);
      run = await claim();
    }
    await processRun(run, d);
    const failed = await reload(run);
    expect(failed).toMatchObject({ status: 'failed', open: false });
    expect(failed.error?.message).toBe('Too slow');
    expect(failed.attemptLog).toHaveLength(3);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('does not retry permanent failures and survives unexpected errors', async () => {
    const { site, user } = await siteFor('free');
    await scheduleWebsite(site, user);
    const run = await claim();
    await processRun(run, deps({ audit: vi.fn().mockRejectedValue(new JobError('BLOCKED', 'Blocked', false)) }));
    expect(await reload(run)).toMatchObject({ status: 'failed', attempts: 1 });

    const other = await siteFor('free');
    await scheduleWebsite(other.site, other.user);
    const second = await claim();
    await processRun(second, deps({ audit: vi.fn().mockRejectedValue(new TypeError('bug')) }));
    expect((await reload(second)).status).toBe('queued');
  });

  it('an AI rate limit retries only the AI step', async () => {
    const { site, user } = await siteFor('pro');
    await scheduleWebsite(site, user);
    const d = deps({
      suggest: vi.fn().mockRejectedValueOnce(new JobError('AI_RATE_LIMIT', 'Slow down', true, 300_000)).mockResolvedValue(ai),
    });
    const run = await claim();
    await processRun(run, d);
    const waiting = await reload(run);
    expect(waiting).toMatchObject({ status: 'queued', phase: 'ai', score: 80 });
    expect(waiting.availableAt.getTime()).toBeGreaterThan(Date.now() + 290_000);
    await makeDue(run);
    await processRun(await claim(), d);
    expect(await reload(run)).toMatchObject({ status: 'succeeded', aiStatus: 'succeeded' });
    expect(d.audit).toHaveBeenCalledTimes(1);
  });

  it('keeps the report when the AI fails for good', async () => {
    const { site, user } = await siteFor('pro');
    await scheduleWebsite(site, user);
    const run = await claim();
    await processRun(run, deps({ suggest: vi.fn().mockRejectedValue(new JobError('AI_ERROR', 'HTTP 401', false)) }));
    expect(await reload(run)).toMatchObject({ status: 'succeeded', aiStatus: 'failed', aiError: 'HTTP 401', score: 80 });
  });

  it('recovers a crashed worker without duplicates; the late worker cannot write', async () => {
    const { site, user } = await siteFor('free');
    await scheduleWebsite(site, user);
    const crashed = await claim();
    const takeover = await claim({ now: new Date(Date.now() + LEASE_MS + 1000) });
    expect(takeover.id).toBe(crashed.id);
    await processRun(takeover, deps({ audit: vi.fn(async () => fakeReport(90)) }));
    await processRun(crashed, deps({ audit: vi.fn(async () => fakeReport(10)) }));
    expect(await Run.countDocuments()).toBe(1);
    expect((await reload(crashed)).score).toBe(90);
    expect((await Website.findById(site._id))?.lastScore).toBe(90);
  });

  it('gives up on a run that keeps crashing the worker', async () => {
    const { site, user } = await siteFor('free');
    await scheduleWebsite(site, user);
    const run = await claim();
    for (let i = 1; i <= 3; i++) await claim({ now: new Date(Date.now() + i * (LEASE_MS + 1000)) });
    const d = deps();
    await processRun(await reload(run), d);
    expect(d.audit).not.toHaveBeenCalled();
    expect((await reload(run)).error?.code).toBe('CRASHED');
  });
});

it('backoff doubles and is capped', () => {
  expect([1, 2, 3].map((n) => backoffMs(n, 0.5))).toEqual([30_000, 60_000, 120_000]);
  expect(backoffMs(20, 0.5)).toBe(600_000);
});
