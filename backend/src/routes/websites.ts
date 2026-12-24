import { Router } from 'express';
import { z } from 'zod';
import { INTERVALS } from '../config/plans.js';
import { currentUser, idParam, pageQuery, requireAuth, verifyLimiter } from '../middleware/index.js';
import * as websites from '../services/websites.js';

const url = z.string().trim().min(1, 'Enter a website address.').max(2000);
const name = z.string().trim().max(80);
const interval = z
  .number()
  .int()
  .refine((value) => (INTERVALS as readonly number[]).includes(value), 'Pick one of the listed schedules.');

export const websitesRouter = Router();
websitesRouter.use(requireAuth);

websitesRouter.get('/', async (_req, res) => {
  res.json({ websites: await websites.listWebsites(currentUser(res)) });
});

websitesRouter.post('/', verifyLimiter, async (req, res) => {
  const input = z.object({ url, name: name.optional(), intervalMinutes: interval }).parse(req.body);
  res.status(201).json(await websites.createWebsite(currentUser(res), input));
});

websitesRouter.get('/:id', async (req, res) => {
  res.json(await websites.getWebsite(currentUser(res), idParam(req)));
});

websitesRouter.patch('/:id', verifyLimiter, async (req, res) => {
  const input = z
    .object({
      url: url.optional(),
      name: name.min(1, 'Enter a name.').optional(),
      intervalMinutes: interval.optional(),
      status: z.enum(['active', 'paused']).optional(),
    })
    .parse(req.body);
  res.json(await websites.updateWebsite(currentUser(res), idParam(req), input));
});

websitesRouter.delete('/:id', async (req, res) => {
  await websites.deleteWebsite(currentUser(res), idParam(req));
  res.status(204).end();
});

/** Only queues the audit; the worker does the crawling. */
websitesRouter.post('/:id/run', async (req, res) => {
  res.status(202).json(await websites.runNow(currentUser(res), idParam(req)));
});

websitesRouter.get('/:id/runs', async (req, res) => {
  const { page } = pageQuery.parse(req.query);
  res.json(await websites.listRuns(currentUser(res), idParam(req), page));
});

export const runsRouter = Router();
runsRouter.use(requireAuth);
runsRouter.get('/:id', async (req, res) => {
  res.json(await websites.getRun(currentUser(res), idParam(req)));
});
