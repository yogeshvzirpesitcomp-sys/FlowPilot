import type { IncomingHttpHeaders } from 'node:http';
import { env } from '../../config/env.js';
import type { PaidPlanId } from '../../config/plans.js';
import { badRequest, conflict, isDuplicateKey } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { User, WebhookEvent, type UserDoc } from '../../models/index.js';
import { GRACE_DAYS, enforcePlanLimits } from '../entitlements.js';
import { sendMail } from '../mail.js';
import { createMockProvider } from './mock.js';
import { createStripeProvider } from './stripe.js';
import type { BillingProvider, SubscriptionSnapshot } from './types.js';

const mock =
  env.billingProvider === 'mock' ? createMockProvider((body, headers) => handleWebhook(body, headers)) : null;

export const provider: BillingProvider = mock
  ? mock.provider
  : createStripeProvider(env.STRIPE_SECRET_KEY as string);

/** Only present when the mock gateway is active. */
export const mockGateway = mock?.gateway ?? null;

/** Subscriptions of another gateway do not count: this one cannot manage them. */
function liveSubscriptionId({ subscription: sub }: UserDoc) {
  const live = sub.status === 'active' || sub.status === 'past_due';
  return live && sub.provider === provider.name ? (sub.subscriptionId ?? null) : null;
}

/** The single place where gateway state becomes app state. Idempotent. */
export async function applySnapshot(snapshot: SubscriptionSnapshot) {
  const user =
    (snapshot.userId ? await User.findById(snapshot.userId) : null) ??
    (await User.findOne({ 'subscription.subscriptionId': snapshot.subscriptionId })) ??
    (snapshot.customerId
      ? await User.findOne({ 'subscription.customerId': snapshot.customerId })
      : null);
  if (!user) {
    logger.warn({ subscriptionId: snapshot.subscriptionId }, 'No user for subscription');
    return;
  }

  const currentId = liveSubscriptionId(user);
  const isOther = currentId !== null && currentId !== snapshot.subscriptionId;
  // An old subscription ending must not take down the one that replaced it.
  if (isOther && snapshot.status !== 'active') return;

  const cancelled = snapshot.status === 'cancelled';
  const graceUntil =
    snapshot.status === 'past_due'
      ? (user.subscription.graceUntil ?? new Date(Date.now() + GRACE_DAYS * 86_400_000))
      : null;

  const updated = await User.findOneAndUpdate(
    {
      _id: user._id,
      $or: [
        { 'subscription.syncedAt': null },
        { 'subscription.syncedAt': { $lte: snapshot.observedAt } },
      ],
    },
    {
      'subscription.provider': provider.name,
      'subscription.plan': cancelled ? 'free' : snapshot.plan,
      'subscription.status': snapshot.status,
      'subscription.customerId': snapshot.customerId ?? user.subscription.customerId,
      'subscription.subscriptionId': cancelled ? null : snapshot.subscriptionId,
      'subscription.currentPeriodEnd': cancelled ? null : snapshot.currentPeriodEnd,
      'subscription.cancelAtPeriodEnd': cancelled ? false : snapshot.cancelAtPeriodEnd,
      'subscription.graceUntil': graceUntil,
      'subscription.graceEnforced': false,
      'subscription.syncedAt': snapshot.observedAt,
    },
  );
  if (!updated) return; // A newer state was already applied.

  await enforcePlanLimits(user._id);
  if (isOther && currentId) {
    // Two checkouts were paid in parallel: keep the newer one, stop billing the older.
    logger.warn({ userId: user.id, currentId }, 'Cancelling superseded subscription');
    await provider.cancel(currentId, true);
  }
}

export async function handleWebhook(rawBody: Buffer, headers: IncomingHttpHeaders) {
  const event = await provider.parseWebhook(rawBody, headers);
  const key = { provider: provider.name, eventId: event.id };
  if (await WebhookEvent.exists(key)) return { duplicate: true };

  if (event.snapshot) await applySnapshot(event.snapshot);

  // Marked processed only after the state is applied. A crash before this line makes the
  // gateway redeliver, and applying the same snapshot twice changes nothing.
  try {
    await WebhookEvent.create({ ...key, type: event.type, processedAt: new Date() });
  } catch (err) {
    if (isDuplicateKey(err)) return { duplicate: true };
    throw err;
  }

  if (event.paymentFailed && event.snapshot?.userId) {
    const user = await User.findById(event.snapshot.userId);
    if (user) {
      await sendMail({
        to: user.email,
        subject: 'Your FlowPilot payment failed',
        text: `We could not renew your plan. Paid features stay on for ${GRACE_DAYS} days while you update your payment method: ${env.FRONTEND_URL}/billing`,
      });
    }
  }
  return { duplicate: false };
}

/** Pulls state from the gateway, so the UI does not depend on webhook timing. */
async function syncNow(subscriptionId: string) {
  const snapshot = await provider.fetchSnapshot(subscriptionId);
  if (snapshot) await applySnapshot(snapshot);
}

export async function selectPlan(user: UserDoc, plan: PaidPlanId): Promise<{ url: string | null }> {
  const subscriptionId = liveSubscriptionId(user);
  if (!subscriptionId) return { url: await provider.createCheckout(user, plan) };
  if (user.subscription.plan === plan && !user.subscription.cancelAtPeriodEnd) {
    throw conflict('SAME_PLAN', 'You are already on this plan.');
  }
  if (user.subscription.status === 'past_due') {
    throw conflict('PAYMENT_DUE', 'Settle the failed payment before changing plans.');
  }
  await provider.changePlan(subscriptionId, plan);
  await syncNow(subscriptionId);
  return { url: null };
}

function requireSubscription(user: UserDoc) {
  const id = liveSubscriptionId(user);
  if (!id) throw badRequest('NO_SUBSCRIPTION', 'There is no active subscription.');
  return id;
}

export async function cancelSubscription(user: UserDoc, immediately: boolean) {
  const id = requireSubscription(user);
  await provider.cancel(id, immediately);
  await syncNow(id);
}

export async function resumeSubscription(user: UserDoc) {
  const id = requireSubscription(user);
  await provider.resume(id);
  await syncNow(id);
}

export const paymentUrl = (user: UserDoc) => provider.paymentUrl(requireSubscription(user));

export async function syncAfterCheckout(user: UserDoc, sessionId: string | undefined) {
  const id = sessionId
    ? await provider.resolveCheckout(sessionId, user.id)
    : liveSubscriptionId(user);
  if (id) await syncNow(id);
}

/** Applies Free limits once a failed payment has outlived its grace period. */
export async function enforceExpiredGrace(now = new Date()) {
  const lapsed = await User.find({
    'subscription.status': 'past_due',
    'subscription.graceUntil': { $lte: now },
    'subscription.graceEnforced': false,
  }).limit(100);
  for (const user of lapsed) {
    await enforcePlanLimits(user._id);
    await User.updateOne({ _id: user._id }, { 'subscription.graceEnforced': true });
  }
}
