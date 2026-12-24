import type { IncomingHttpHeaders } from 'node:http';
import type { PaidPlanId } from '../../config/plans.js';
import type { UserDoc } from '../../models/index.js';

/** Gateway-neutral view of a subscription. The only thing that may change a user's plan. */
export interface SubscriptionSnapshot {
  userId: string | null;
  customerId: string | null;
  subscriptionId: string;
  plan: PaidPlanId;
  status: 'active' | 'past_due' | 'cancelled';
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
  /** When the gateway state was read. Used to drop out-of-order updates. */
  observedAt: Date;
}

export interface BillingEvent {
  id: string;
  type: string;
  paymentFailed: boolean;
  /** Null for events that do not change a subscription. */
  snapshot: SubscriptionSnapshot | null;
}

export interface BillingProvider {
  readonly name: 'stripe' | 'mock';
  /** Returns the URL of the gateway's hosted checkout page. */
  createCheckout(user: UserDoc, plan: PaidPlanId): Promise<string>;
  changePlan(subscriptionId: string, plan: PaidPlanId): Promise<void>;
  cancel(subscriptionId: string, immediately: boolean): Promise<void>;
  resume(subscriptionId: string): Promise<void>;
  /** Hosted page where a failed payment can be settled, if the gateway has one. */
  paymentUrl(subscriptionId: string): Promise<string | null>;
  /** Reads the current state straight from the gateway. */
  fetchSnapshot(subscriptionId: string): Promise<SubscriptionSnapshot | null>;
  /** Resolves a finished checkout to its subscription, if it belongs to this user. */
  resolveCheckout(sessionId: string, userId: string): Promise<string | null>;
  /** Verifies authenticity, then normalises. Throws on a bad signature. */
  parseWebhook(rawBody: Buffer, headers: IncomingHttpHeaders): Promise<BillingEvent>;
}
