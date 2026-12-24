import { badRequest, notFound } from '../lib/errors.js';
import { User, Website, type UserDoc } from '../models/index.js';
import { revokeAllSessions } from './auth.js';
import { effectivePlan } from './entitlements.js';

const PAGE_SIZE = 20;
const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const toView = (user: UserDoc, websites: number) => ({
  id: user.id as string,
  name: user.name,
  email: user.email,
  role: user.role,
  plan: effectivePlan(user).id,
  subscriptionStatus: user.subscription.status,
  disabled: Boolean(user.disabledAt),
  createdAt: user.createdAt,
  websites,
});

export async function listUsers(page: number, search?: string) {
  const pattern = search ? new RegExp(escapeRegex(search), 'i') : null;
  const filter = pattern ? { $or: [{ email: pattern }, { name: pattern }] } : {};
  const [users, total] = await Promise.all([
    User.find(filter).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * PAGE_SIZE).limit(PAGE_SIZE),
    User.countDocuments(filter),
  ]);
  const counts = await Website.aggregate<{ _id: unknown; count: number }>([
    { $match: { userId: { $in: users.map((user) => user._id) } } },
    { $group: { _id: '$userId', count: { $sum: 1 } } },
  ]);
  const byUser = new Map(counts.map((row) => [String(row._id), row.count]));
  return { users: users.map((user) => toView(user, byUser.get(user.id) ?? 0)), total, page, pageSize: PAGE_SIZE };
}

export async function setDisabled(admin: UserDoc, userId: string, disabled: boolean) {
  if (admin.id === userId) throw badRequest('SELF_DISABLE', 'You cannot disable your own account.');
  const user = await User.findByIdAndUpdate(
    userId,
    { disabledAt: disabled ? new Date() : null },
    { returnDocument: 'after' },
  );
  if (!user) throw notFound('User');
  if (disabled) await revokeAllSessions(user._id);
  return toView(user, await Website.countDocuments({ userId: user._id }));
}
