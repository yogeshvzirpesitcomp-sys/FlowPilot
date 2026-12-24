import request from 'supertest';
import Stripe from 'stripe';
import { describe, expect, it } from 'vitest';
import { User, WebhookEvent, Website } from '../src/models/index.js';
import { effectivePlan } from '../src/services/entitlements.js';
import { applySnapshot, enforceExpiredGrace, mockGateway } from '../src/services/billing/index.js';
import { signMockPayload } from '../src/services/billing/mock.js';
import { createStripeProvider } from '../src/services/billing/stripe.js';
import type { SubscriptionSnapshot } from '../src/services/billing/types.js';
import { addSite, app, loadUser, signup, subscribe } from './helpers.js';

const activeSites = (userId: string) => Website.countDocuments({ userId, status: 'active' });

const snapshot = (userId: string, fields: Partial<SubscriptionSnapshot> = {}): SubscriptionSnapshot => ({
  userId,
  customerId: null,
  subscriptionId: `sub_${userId}`,
  plan: 'business',
  status: 'active',
  currentPeriodEnd: new Date(Date.now() + 86_400_000),
  cancelAtPeriodEnd: false,
  observedAt: new Date(),
  ...fields,
});

describe('checkout', () => {
  it('upgrades after payment; a declined card changes nothing', async () => {
    const { agent, id } = await signup();
    const { body } = await agent.post('/api/billing/select-plan').send({ plan: 'pro' }).expect(200);
    const path = `/api/billing/mock/checkout/${new URL(body.url).searchParams.get('session')}/pay`;
    await agent.post(path).send({ card: 'declined' }).expect(402);
    expect(effectivePlan(await loadUser(id)).id).toBe('free');
    // A double click must not create two subscriptions.
    await Promise.all([agent.post(path).send({ card: 'success' }), agent.post(path).send({ card: 'success' })]);
    const billing = await agent.get('/api/billing').expect(200);
    expect(billing.body).toMatchObject({ effectivePlan: 'pro', subscription: { status: 'active' } });
  });

  it("cannot pay someone else's session", async () => {
    const a = await signup();
    const b = await signup();
    const { body } = await a.agent.post('/api/billing/select-plan').send({ plan: 'pro' });
    const session = new URL(body.url).searchParams.get('session');
    await b.agent.post(`/api/billing/mock/checkout/${session}/pay`).send({ card: 'success' }).expect(404);
  });
});

describe('webhooks', () => {
  const send = (body: string, signature: string) =>
    request(app)
      .post('/api/webhooks/billing')
      .set('Content-Type', 'application/json')
      .set('mock-signature', signature)
      .send(body);

  const event = (userId: string, id: string) =>
    JSON.stringify({
      id,
      type: 'payment.succeeded',
      createdAt: new Date().toISOString(),
      subscription: {
        id: `sub_${id}`,
        userId,
        plan: 'pro',
        status: 'active',
        currentPeriodEnd: new Date(Date.now() + 86_400_000).toISOString(),
        cancelAtPeriodEnd: false,
      },
    });

  it('rejects forged, altered and stale payloads', async () => {
    const { id } = await signup();
    const body = event(id, 'evt_forged');
    await send(body, 't=1,v1=00').expect(400);
    await send(body.replace('"pro"', '"business"'), signMockPayload(body)).expect(400);
    await send(body, signMockPayload(body, Math.floor(Date.now() / 1000) - 3600)).expect(400);
    expect(effectivePlan(await loadUser(id)).id).toBe('free');
  });

  it('processes a redelivered event once', async () => {
    const { id } = await signup();
    const body = event(id, 'evt_twice');
    expect((await send(body, signMockPayload(body)).expect(200)).body.duplicate).toBe(false);
    expect((await send(body, signMockPayload(body)).expect(200)).body.duplicate).toBe(true);
    expect(await WebhookEvent.countDocuments({ eventId: 'evt_twice' })).toBe(1);
    expect(effectivePlan(await loadUser(id)).id).toBe('pro');
  });

  it('ignores events that arrive out of order', async () => {
    const { id } = await signup();
    const now = Date.now();
    await applySnapshot(snapshot(id, { status: 'cancelled', observedAt: new Date(now) }));
    await applySnapshot(snapshot(id, { status: 'active', observedAt: new Date(now - 5_000) }));
    expect(effectivePlan(await loadUser(id)).id).toBe('free');
  });

  it('keeps the new subscription when an old one is cancelled late', async () => {
    const { id } = await signup();
    await applySnapshot(snapshot(id, { subscriptionId: 'sub_new' }));
    await applySnapshot(snapshot(id, { subscriptionId: 'sub_old', status: 'cancelled' }));
    expect((await loadUser(id)).subscription.subscriptionId).toBe('sub_new');
  });
});

describe('downgrade', () => {
  it('Business with 40 websites to Free keeps the oldest one and restores on upgrade', async () => {
    const { agent, id } = await signup();
    await subscribe(agent, 'business');
    const start = Date.now() - 1_000_000;
    for (let i = 0; i < 40; i++) await addSite(id, { intervalMinutes: 15, createdAt: new Date(start + i * 1000) });
    const oldest = await Website.findOne({ userId: id }).sort({ createdAt: 1 });
    const userPaused = await Website.findOne({ userId: id }).sort({ createdAt: -1 });
    await agent.patch(`/api/websites/${userPaused?.id}`).send({ status: 'paused' }).expect(200);

    await agent.post('/api/billing/cancel').send({ immediately: true }).expect(200);
    expect(await Website.countDocuments({ userId: id })).toBe(40);
    const left = await Website.find({ userId: id, status: 'active' });
    expect(left.map((site) => site.id)).toEqual([oldest?.id]);
    // The 15-minute wish is kept but runs daily on Free.
    const view = await agent.get(`/api/websites/${oldest?.id}`).expect(200);
    expect(view.body).toMatchObject({ intervalMinutes: 15, effectiveIntervalMinutes: 1440 });

    await subscribe(agent, 'pro');
    expect(await activeSites(id)).toBe(10);
    await agent.post('/api/billing/select-plan').send({ plan: 'business' }).expect(200);
    expect(await activeSites(id)).toBe(39); // The one the user paused stays paused.
  });

  it('cancelling at period end keeps the plan until then and can be undone', async () => {
    const { agent, id } = await signup();
    await subscribe(agent, 'pro');
    const cancelled = await agent.post('/api/billing/cancel').send({ immediately: false }).expect(200);
    expect(cancelled.body).toMatchObject({ effectivePlan: 'pro', subscription: { cancelAtPeriodEnd: true } });
    await agent.post('/api/billing/resume').expect(200);
    await agent.post('/api/billing/cancel').send({ immediately: false }).expect(200);
    await mockGateway?.processPeriodEnds(new Date(Date.now() + 31 * 86_400_000));
    expect(effectivePlan(await loadUser(id)).id).toBe('free');
  });

  it('failed payment: grace period, then Free limits, then recovery', async () => {
    const { agent, id } = await signup();
    await subscribe(agent, 'pro');
    await addSite(id);
    await addSite(id);
    await agent.post('/api/billing/mock/renewal').send({ outcome: 'failed' }).expect(200);
    expect(effectivePlan(await loadUser(id)).id).toBe('pro');
    await User.updateOne({ _id: id }, { 'subscription.graceUntil': new Date(Date.now() - 1000) });
    await enforceExpiredGrace();
    expect(effectivePlan(await loadUser(id)).id).toBe('free');
    expect(await activeSites(id)).toBe(1);
    await agent.post('/api/billing/mock/renewal').send({ outcome: 'success' }).expect(200);
    expect(await activeSites(id)).toBe(2);
  });
});

describe('Stripe adapter', () => {
  const subscription = {
    id: 'sub_1',
    object: 'subscription',
    customer: 'cus_1',
    status: 'active',
    metadata: { userId: 'user_1' },
    cancel_at: null,
    cancel_at_period_end: false,
    items: { data: [{ id: 'si_1', current_period_end: 2_000_000_000, price: { lookup_key: 'flowpilot_business_monthly' } }] },
  };
  const requests: string[] = [];
  const provider = createStripeProvider('sk_test_x', {
    httpClient: Stripe.createFetchHttpClient((async (url: string) => {
      requests.push(String(url));
      return new Response(JSON.stringify(subscription), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof fetch),
  });
  const stale = JSON.stringify({
    id: 'evt_1',
    object: 'event',
    type: 'customer.subscription.updated',
    data: { object: { ...subscription, status: 'past_due' } },
  });

  it('verifies the signature and reads the live state instead of trusting the event', async () => {
    const signature = await new Stripe('sk_test_x').webhooks.generateTestHeaderStringAsync({ payload: stale, secret: 'whsec_test' });
    const event = await provider.parseWebhook(Buffer.from(stale), { 'stripe-signature': signature });
    expect(event.snapshot).toMatchObject({ userId: 'user_1', plan: 'business', status: 'active', subscriptionId: 'sub_1' });
    expect(requests[0]).toContain('/v1/subscriptions/sub_1');
  });

  it('rejects a bad signature', async () => {
    await expect(provider.parseWebhook(Buffer.from(stale), { 'stripe-signature': 't=1,v1=bad' })).rejects.toMatchObject({ code: 'BAD_SIGNATURE' });
  });
});
