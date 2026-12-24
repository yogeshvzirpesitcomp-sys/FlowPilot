import { Router } from 'express';
import { z } from 'zod';
import { PLANS } from '../config/plans.js';
import { badRequest } from '../lib/errors.js';
import { currentUser, requireAuth } from '../middleware/index.js';
import { User, Website, type UserDoc } from '../models/index.js';
import * as billing from '../services/billing/index.js';
import { effectivePlan } from '../services/entitlements.js';

export const billingRouter = Router();

billingRouter.get('/plans', (_req, res) => {
  res.json({ plans: Object.values(PLANS) });
});

billingRouter.use(requireAuth);

async function overview(userId: UserDoc['_id']) {
  const user = (await User.findById(userId)) as UserDoc;
  const { plan, status, currentPeriodEnd, cancelAtPeriodEnd, graceUntil } = user.subscription;
  const [total, active] = await Promise.all([
    Website.countDocuments({ userId }),
    Website.countDocuments({ userId, status: 'active' }),
  ]);
  return {
    provider: billing.provider.name,
    subscription: { plan, status, currentPeriodEnd, cancelAtPeriodEnd, graceUntil },
    effectivePlan: effectivePlan(user).id,
    websites: { total, active },
    plans: Object.values(PLANS),
  };
}

billingRouter.get('/', async (_req, res) => {
  res.json(await overview(currentUser(res)._id));
});

/** New subscribers get a checkout URL; existing ones switch in place. */
billingRouter.post('/select-plan', async (req, res) => {
  const { plan } = z.object({ plan: z.enum(['pro', 'business']) }).parse(req.body);
  const { url } = await billing.selectPlan(currentUser(res), plan);
  res.json({ url, billing: await overview(currentUser(res)._id) });
});

billingRouter.post('/cancel', async (req, res) => {
  const { immediately } = z.object({ immediately: z.boolean() }).parse(req.body);
  await billing.cancelSubscription(currentUser(res), immediately);
  res.json(await overview(currentUser(res)._id));
});

billingRouter.post('/resume', async (_req, res) => {
  await billing.resumeSubscription(currentUser(res));
  res.json(await overview(currentUser(res)._id));
});

billingRouter.post('/settle-payment', async (_req, res) => {
  res.json({ url: await billing.paymentUrl(currentUser(res)) });
});

billingRouter.post('/sync', async (req, res) => {
  const { sessionId } = z.object({ sessionId: z.string().max(200).optional() }).parse(req.body ?? {});
  await billing.syncAfterCheckout(currentUser(res), sessionId);
  res.json(await overview(currentUser(res)._id));
});

// The mock gateway's own pages. Not mounted at all when Stripe is active.
const gateway = billing.mockGateway;
if (gateway) {
  billingRouter.get('/mock/checkout/:session', async (req, res) => {
    res.json(await gateway.getCheckout(req.params.session, currentUser(res).id));
  });

  billingRouter.post('/mock/checkout/:session/pay', async (req, res) => {
    const { card } = z.object({ card: z.enum(['success', 'declined']) }).parse(req.body);
    await gateway.pay(req.params.session, currentUser(res).id, card);
    res.status(204).end();
  });

  billingRouter.post('/mock/renewal', async (req, res) => {
    const { outcome } = z.object({ outcome: z.enum(['success', 'failed']) }).parse(req.body);
    const id = currentUser(res).subscription.subscriptionId;
    if (!id) throw badRequest('NO_SUBSCRIPTION', 'There is no active subscription.');
    await gateway.simulateRenewal(id, outcome);
    res.json(await overview(currentUser(res)._id));
  });
}
