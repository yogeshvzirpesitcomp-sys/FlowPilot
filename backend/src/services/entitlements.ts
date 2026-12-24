import { setTimeout as sleep } from 'node:timers/promises';
import { PLANS, effectiveInterval, type Plan } from '../config/plans.js';
import { AppError } from '../lib/errors.js';
import { User, Website, type Id, type UserDoc, type WebsiteDoc } from '../models/index.js';

export const GRACE_DAYS = 3;
const LOCK_MS = 10_000;

type Entitled = Pick<UserDoc, 'subscription'>;

/** The plan whose limits apply right now. Every server-side check goes through here. */
export function effectivePlan(user: Entitled, now = new Date()): Plan {
  const sub = user.subscription;
  if (sub.status === 'none' || sub.status === 'cancelled') return PLANS.free;
  if (sub.status === 'past_due' && (!sub.graceUntil || sub.graceUntil <= now)) return PLANS.free;
  return PLANS[sub.plan];
}

/**
 * Serialises "count websites, then change them" per user. Without it two parallel
 * requests could both see room for one more website.
 */
export async function withQuotaLock<T>(userId: Id, work: (user: UserDoc) => Promise<T>) {
  for (let attempt = 0; attempt < 50; attempt++) {
    const now = new Date();
    const until = new Date(now.getTime() + LOCK_MS);
    const user = await User.findOneAndUpdate(
      { _id: userId, $or: [{ quotaLockUntil: null }, { quotaLockUntil: { $lt: now } }] },
      { quotaLockUntil: until },
      { returnDocument: 'after' },
    );
    if (user) {
      try {
        return await work(user);
      } finally {
        await User.updateOne({ _id: userId, quotaLockUntil: until }, { quotaLockUntil: null });
      }
    }
    await sleep(50 + Math.random() * 50);
  }
  throw new AppError(409, 'BUSY', 'Another change is in progress. Please try again.');
}

/**
 * Brings a user's websites in line with their plan after any subscription change.
 * Over the limit: the oldest websites stay active, the rest are paused (never deleted).
 * Room again: websites paused by the plan resume, websites paused by the user do not.
 * Safe to run any number of times.
 */
export async function enforcePlanLimits(userId: Id) {
  await withQuotaLock(userId, async (user) => {
    const now = new Date();
    const plan = effectivePlan(user, now);
    const sites = await Website.find({ userId }).sort({ createdAt: 1, _id: 1 });
    let room = plan.maxWebsites ?? Infinity;

    const keep = new Set<string>();
    for (const site of sites) {
      if (site.status === 'active' && room > 0) {
        keep.add(site.id);
        room--;
      }
    }
    for (const site of sites) {
      if (site.status === 'paused' && site.pausedReason === 'plan_limit' && room > 0) {
        keep.add(site.id);
        room--;
      }
    }

    const updates = sites.flatMap((site): { id: WebsiteDoc['_id']; set: Partial<WebsiteDoc> }[] => {
      if (!keep.has(site.id)) {
        return site.status === 'active'
          ? [{ id: site._id, set: { status: 'paused', pausedReason: 'plan_limit' } }]
          : [];
      }
      const next = site.lastRunAt
        ? site.lastRunAt.getTime() + effectiveInterval(plan, site.intervalMinutes) * 60_000
        : site.nextRunAt.getTime();
      return [
        {
          id: site._id,
          set: {
            status: 'active',
            pausedReason: null,
            nextRunAt: new Date(Math.max(next, now.getTime())),
          },
        },
      ];
    });
    if (updates.length) {
      await Website.bulkWrite(
        updates.map(({ id, set }) => ({ updateOne: { filter: { _id: id }, update: { $set: set } } })),
      );
    }
  });
}
