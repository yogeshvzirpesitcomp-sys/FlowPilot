import { randomUUID } from 'node:crypto';
import { isValidObjectId } from 'mongoose';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { type PaidPlanId } from '../../config/plans.js';
import { hmac, safeEqual } from '../../lib/crypto.js';
import { AppError, badRequest, notFound } from '../../lib/errors.js';
import { MockCheckout, MockSubscription, type Id } from '../../models/index.js';
import type { BillingProvider } from './types.js';

/**
 * A stand-in payment gateway. It keeps its own state and talks to the app only
 * through signed webhooks, exactly like a real one, so the sync code is identical.
 */
const MONTH_MS = 30 * 24 * 60 * 60 * 1000;
const TOLERANCE_S = 300;
export const MOCK_SIGNATURE_HEADER = 'mock-signature';

const eventSchema = z.object({
  id: z.string(),
  type: z.enum([
    'payment.succeeded',
    'payment.failed',
    'subscription.updated',
    'subscription.cancelled',
  ]),
  createdAt: z.coerce.date(),
  subscription: z
    .object({
      id: z.string(),
      userId: z.string(),
      plan: z.enum(['pro', 'business']),
      status: z.enum(['active', 'past_due', 'cancelled']),
      currentPeriodEnd: z.coerce.date(),
      cancelAtPeriodEnd: z.boolean(),
    })
    .nullable(),
});
type MockEvent = z.infer<typeof eventSchema>;
type Deliver = (rawBody: Buffer, headers: Record<string, string>) => Promise<unknown>;

export function signMockPayload(body: string, timestamp = Math.floor(Date.now() / 1000)) {
  return `t=${timestamp},v1=${hmac(env.MOCK_WEBHOOK_SECRET, `${timestamp}.${body}`)}`;
}

function verify(rawBody: Buffer, header: unknown) {
  const match = typeof header === 'string' ? header.match(/^t=(\d+),v1=([a-f0-9]{64})$/) : null;
  if (!match?.[1] || !match[2]) return false;
  if (Math.abs(Date.now() / 1000 - Number(match[1])) > TOLERANCE_S) return false;
  return safeEqual(match[2], hmac(env.MOCK_WEBHOOK_SECRET, `${match[1]}.${rawBody.toString('utf8')}`));
}

export function createMockProvider(deliver: Deliver) {
  async function emit(type: MockEvent['type'], subscriptionId: Id | null) {
    const createdAt = new Date();
    const sub = subscriptionId ? await MockSubscription.findById(subscriptionId) : null;
    const event: MockEvent = {
      id: `mock_evt_${randomUUID()}`,
      type,
      createdAt,
      subscription: sub && {
        id: sub.id,
        userId: String(sub.userId),
        plan: sub.plan,
        status: sub.status,
        currentPeriodEnd: sub.currentPeriodEnd,
        cancelAtPeriodEnd: sub.cancelAtPeriodEnd,
      },
    };
    const body = JSON.stringify(event);
    await deliver(Buffer.from(body), { [MOCK_SIGNATURE_HEADER]: signMockPayload(body) });
  }

  async function update(subscriptionId: string, set: Record<string, unknown>) {
    const sub = await MockSubscription.findOneAndUpdate(
      { _id: subscriptionId, status: { $ne: 'cancelled' } },
      set,
    );
    if (!sub) throw notFound('Subscription');
  }

  const provider: BillingProvider = {
    name: 'mock',

    async createCheckout(user, plan) {
      const checkout = await MockCheckout.create({
        userId: user._id,
        plan,
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      });
      return `${env.FRONTEND_URL}/billing/mock-checkout?session=${checkout.id}`;
    },

    async changePlan(subscriptionId, plan: PaidPlanId) {
      await update(subscriptionId, { plan, cancelAtPeriodEnd: false });
      await emit('subscription.updated', subscriptionId);
    },

    async cancel(subscriptionId, immediately) {
      await update(subscriptionId, immediately ? { status: 'cancelled' } : { cancelAtPeriodEnd: true });
      await emit(immediately ? 'subscription.cancelled' : 'subscription.updated', subscriptionId);
    },

    async resume(subscriptionId) {
      await update(subscriptionId, { cancelAtPeriodEnd: false });
      await emit('subscription.updated', subscriptionId);
    },

    async paymentUrl() {
      return null; // The billing page offers "simulate successful renewal" instead.
    },

    async fetchSnapshot(subscriptionId) {
      const observedAt = new Date();
      const sub = await MockSubscription.findById(subscriptionId);
      return (
        sub && {
          userId: String(sub.userId),
          customerId: null,
          subscriptionId: sub.id,
          plan: sub.plan,
          status: sub.status,
          currentPeriodEnd: sub.currentPeriodEnd,
          cancelAtPeriodEnd: sub.cancelAtPeriodEnd,
          observedAt,
        }
      );
    },

    async resolveCheckout() {
      return null; // Paying delivers the webhook synchronously; nothing to catch up on.
    },

    async parseWebhook(rawBody, headers) {
      if (!verify(rawBody, headers[MOCK_SIGNATURE_HEADER])) {
        throw badRequest('BAD_SIGNATURE', 'Webhook signature verification failed.');
      }
      const event = eventSchema.parse(JSON.parse(rawBody.toString('utf8')));
      return {
        id: event.id,
        type: event.type,
        paymentFailed: event.type === 'payment.failed',
        snapshot: event.subscription && {
          userId: event.subscription.userId,
          customerId: null,
          subscriptionId: event.subscription.id,
          plan: event.subscription.plan,
          status: event.subscription.status,
          currentPeriodEnd: event.subscription.currentPeriodEnd,
          cancelAtPeriodEnd: event.subscription.cancelAtPeriodEnd,
          observedAt: event.createdAt,
        },
      };
    },
  };

  const openCheckout = async (sessionId: string, userId: string) => {
    const checkout = isValidObjectId(sessionId)
      ? await MockCheckout.findOne({ _id: sessionId, userId, expiresAt: { $gt: new Date() } })
      : null;
    if (!checkout) throw notFound('Checkout session');
    return checkout;
  };

  /** What the gateway's own hosted page and dashboard would do. */
  const gateway = {
    async getCheckout(sessionId: string, userId: string) {
      const checkout = await openCheckout(sessionId, userId);
      return { id: checkout.id as string, plan: checkout.plan, status: checkout.status };
    },

    async pay(sessionId: string, userId: string, card: 'success' | 'declined') {
      await openCheckout(sessionId, userId);
      if (card === 'declined') {
        await emit('payment.failed', null);
        throw new AppError(402, 'CARD_DECLINED', 'The test card was declined. No plan change was made.');
      }
      // open -> paid is atomic, so a double click cannot create two subscriptions.
      const paid = await MockCheckout.findOneAndUpdate(
        { _id: sessionId, status: 'open' },
        { status: 'paid' },
      );
      if (!paid) return;
      const sub = await MockSubscription.create({
        userId,
        plan: paid.plan,
        status: 'active',
        currentPeriodEnd: new Date(Date.now() + MONTH_MS),
      });
      await emit('payment.succeeded', sub._id);
    },

    async simulateRenewal(subscriptionId: string, outcome: 'success' | 'failed') {
      if (outcome === 'failed') {
        await update(subscriptionId, { status: 'past_due' });
        await emit('payment.failed', subscriptionId);
      } else {
        await update(subscriptionId, {
          status: 'active',
          currentPeriodEnd: new Date(Date.now() + MONTH_MS),
        });
        await emit('payment.succeeded', subscriptionId);
      }
    },

    /** Renews or ends subscriptions whose period is over. */
    async processPeriodEnds(now = new Date()) {
      const due = await MockSubscription.find({
        status: 'active',
        currentPeriodEnd: { $lte: now },
      }).limit(100);
      for (const sub of due) {
        if (sub.cancelAtPeriodEnd) await provider.cancel(sub.id, true);
        else await gateway.simulateRenewal(sub.id, 'success');
      }
    },
  };

  return { provider, gateway };
}
