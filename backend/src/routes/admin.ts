import { Router } from 'express';
import { z } from 'zod';
import { currentUser, idParam, pageQuery, requireAdmin, requireAuth } from '../middleware/index.js';
import { listUsers, setDisabled } from '../services/admin.js';

export const adminRouter = Router();
adminRouter.use(requireAuth, requireAdmin);

adminRouter.get('/users', async (req, res) => {
  const { page, search } = pageQuery.extend({ search: z.string().trim().max(100).optional() }).parse(req.query);
  res.json(await listUsers(page, search || undefined));
});

adminRouter.patch('/users/:id', async (req, res) => {
  const { disabled } = z.object({ disabled: z.boolean() }).parse(req.body);
  res.json(await setDisabled(currentUser(res), idParam(req), disabled));
});
