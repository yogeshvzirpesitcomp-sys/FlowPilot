import Stripe from 'stripe';
import { env } from '../../config/env.js';
import { PLANS, isPaidPlan, type PaidPlanId } from '../../config/plans.js';
import { AppError, badRequest } from '../../lib/errors.js';
import { User } from '../../models/index.js';
import type { BillingProvider, SubscriptionSnapshot } from './types.js';

const lookupKey = (plan: PaidPlanId) => `flowpilot_${plan}_monthly`;

export function createStripeProvider(
  secretKey: string,
  config: Stripe.StripeConfig = {},
): BillingProvider {
  const stripe = new Stripe(secretKey, { maxNetworkRetries: 2, timeout: 20_000, ...config });
  const prices = new Map<PaidPlanId, string>();

  /** Finds the plan's price in the Stripe account, creating it on first use. */
  async function priceFor(plan: PaidPlanId): Promise<string> {
    const cached = prices.get(plan);
    if (cached) return cached;
    const key = lookupKey(plan);
    const found = await stripe.prices.list({ lookup_keys: [key], active: true, limit: 1 });
    const price =
      found.data[0] ??
      (await stripe.prices.create(
        {
          currency: 'usd',
          unit_amount: PLANS[plan].priceCents,
          recurring: { interval: 'month' },
          lookup_key: key,
          product_data: { name: `FlowPilot ${PLANS[plan].name}` },
        },
        { idempotencyKey: `${key}_${PLANS[plan].priceCents}` },
      ));
    prices.set(plan, price.id);
    return price.id;
  }

  function toSnapshot(sub: Stripe.Subscription, observedAt: Date): SubscriptionSnapshot | null {
    const item = sub.items.data[0];
    const plan = item?.price.lookup_key?.match(/^flowpilot_(\w+)_monthly$/)?.[1];
    if (!item || !isPaidPlan(plan)) return null;
    const status = {
      active: 'active',
      trialing: 'active',
      past_due: 'past_due',
      unpaid: 'past_due',
      paused: 'past_due',
      canceled: 'cancelled',
      incomplete_expired: 'cancelled',
      incomplete: null,
    }[sub.status as string] as SubscriptionSnapshot['status'] | null | undefined;
    if (!status) return null; // First payment still open: nothing to grant yet.
    return {
      userId: sub.metadata.userId ?? null,
      customerId: typeof sub.customer === 'string' ? sub.customer : sub.customer.id,
      subscriptionId: sub.id,
      plan,
      status,
      currentPeriodEnd: new Date(item.current_period_end * 1000),
      cancelAtPeriodEnd: sub.cancel_at_period_end || sub.cancel_at !== null,
      observedAt,
    };
  }

  async function fetchSnapshot(subscriptionId: string) {
    const observedAt = new Date(); // Taken before the read, so a later read always wins.
    return toSnapshot(await stripe.subscriptions.retrieve(subscriptionId), observedAt);
  }

  const idOf = (ref: string | { id: string } | null | undefined) =>
    typeof ref === 'string' ? ref : (ref?.id ?? null);

  function subscriptionIdOf(event: Stripe.Event): string | null {
    switch (event.type) {
      case 'checkout.session.completed':
        return idOf(event.data.object.subscription);
      case 'customer.subscription.created':
      case 'customer.subscription.updated':
      case 'customer.subscription.deleted':
        return event.data.object.id;
      case 'invoice.paid':
      case 'invoice.payment_failed':
        return idOf(event.data.object.parent?.subscription_details?.subscription);
      default:
        return null;
    }
  }

  return {
    name: 'stripe',

    async createCheckout(user, plan) {
      let customer = user.subscription?.customerId;
      if (!customer) {
        const created = await stripe.customers.create(
          { email: user.email, name: user.name, metadata: { userId: user.id } },
          { idempotencyKey: `customer_${user.id}` },
        );
        customer = created.id;
        await User.updateOne({ _id: user._id }, { 'subscription.customerId': customer });
      }
      const session = await stripe.checkout.sessions.create({
        mode: 'subscription',
        customer,
        client_reference_id: user.id,
        line_items: [{ price: await priceFor(plan), quantity: 1 }],
        subscription_data: { metadata: { userId: user.id } },
        success_url: `${env.FRONTEND_URL}/billing?checkout=success&session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${env.FRONTEND_URL}/billing?checkout=cancelled`,
      });
      if (!session.url) throw new AppError(502, 'GATEWAY_ERROR', 'Stripe did not return a checkout page.');
      return session.url;
    },

    async changePlan(subscriptionId, plan) {
      const sub = await stripe.subscriptions.retrieve(subscriptionId);
      const item = sub.items.data[0];
      if (!item) throw new AppError(502, 'GATEWAY_ERROR', 'Subscription has no plan item.');
      await stripe.subscriptions.update(subscriptionId, {
        items: [{ id: item.id, price: await priceFor(plan) }],
        proration_behavior: 'always_invoice',
        // An upgrade whose payment fails must not grant the higher plan.
        payment_behavior: 'error_if_incomplete',
        cancel_at_period_end: false,
      });
    },

    async cancel(subscriptionId, immediately) {
      if (immediately) await stripe.subscriptions.cancel(subscriptionId);
      else await stripe.subscriptions.update(subscriptionId, { cancel_at_period_end: true });
    },

    async resume(subscriptionId) {
      await stripe.subscriptions.update(subscriptionId, { cancel_at_period_end: false });
    },

    async paymentUrl(subscriptionId) {
      const sub = await stripe.subscriptions.retrieve(subscriptionId, { expand: ['latest_invoice'] });
      const invoice = sub.latest_invoice;
      return invoice && typeof invoice !== 'string' ? (invoice.hosted_invoice_url ?? null) : null;
    },

    fetchSnapshot,

    async resolveCheckout(sessionId, userId) {
      const session = await stripe.checkout.sessions.retrieve(sessionId);
      if (session.client_reference_id !== userId || session.status !== 'complete') return null;
      return idOf(session.subscription);
    },

    async parseWebhook(rawBody, headers) {
      const signature = headers['stripe-signature'];
      if (!env.STRIPE_WEBHOOK_SECRET || typeof signature !== 'string') {
        throw badRequest('BAD_SIGNATURE', 'Missing webhook signature or secret.');
      }
      let event: Stripe.Event;
      try {
        event = stripe.webhooks.constructEvent(rawBody, signature, env.STRIPE_WEBHOOK_SECRET);
      } catch {
        throw badRequest('BAD_SIGNATURE', 'Webhook signature verification failed.');
      }
      const subscriptionId = subscriptionIdOf(event);
      return {
        id: event.id,
        type: event.type,
        paymentFailed: event.type === 'invoice.payment_failed',
        // Stripe does not guarantee event order, so the event only tells us *what* to
        // re-read. The state itself always comes fresh from the API.
        snapshot: subscriptionId ? await fetchSnapshot(subscriptionId) : null,
      };
    },
  };
}
