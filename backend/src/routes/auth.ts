import { Router, type CookieOptions, type Response } from 'express';
import { z } from 'zod';
import { env } from '../config/env.js';
import {
  ACCESS_COOKIE,
  authIpLimiter,
  currentUser,
  loginLimiter,
  requireAuth,
  resetRequestLimiter,
} from '../middleware/index.js';
import type { UserDoc } from '../models/index.js';
import * as auth from '../services/auth.js';
import { effectivePlan } from '../services/entitlements.js';

const REFRESH_COOKIE = 'fp_refresh';
/** Not a credential: tells the frontend whether showing the dashboard shell makes sense. */
const HINT_COOKIE = 'fp_session';

const base: CookieOptions = { httpOnly: true, secure: env.isProd, sameSite: 'lax' };
const cookies: [string, CookieOptions][] = [
  [ACCESS_COOKIE, { ...base, path: '/' }],
  [REFRESH_COOKIE, { ...base, path: '/api/auth' }],
  [HINT_COOKIE, { ...base, path: '/' }],
];

export const userView = (user: UserDoc) => ({
  id: user.id as string,
  name: user.name,
  email: user.email,
  role: user.role,
  plan: effectivePlan(user).id,
});

function sendSession(res: Response, session: auth.Session, status = 200) {
  const values = [session.accessToken, session.refreshToken, '1'];
  const ages = [auth.ACCESS_TTL_S, auth.REFRESH_TTL_S, auth.REFRESH_TTL_S];
  cookies.forEach(([name, options], i) =>
    res.cookie(name, values[i], { ...options, maxAge: (ages[i] ?? 0) * 1000 }),
  );
  res.status(status).json({ user: userView(session.user) });
}

const clearSession = (res: Response) => cookies.forEach(([name, options]) => res.clearCookie(name, options));

const email = z.string().trim().toLowerCase().max(254).pipe(z.email('Enter a valid email address.'));
const password = z
  .string()
  .min(8, 'Use at least 8 characters for the password.')
  // bcrypt silently ignores everything after 72 bytes.
  .refine((value) => Buffer.byteLength(value) <= 72, 'The password is too long (72 bytes at most).');

export const authRouter = Router();
// Only the guessable endpoints: /me and /refresh are called on every visit.
authRouter.use(['/signup', '/login', '/forgot-password', '/reset-password'], authIpLimiter);

authRouter.post('/signup', async (req, res) => {
  const input = z
    .object({ name: z.string().trim().min(1, 'Enter your name.').max(80), email, password })
    .parse(req.body);
  sendSession(res, await auth.signup(input), 201);
});

authRouter.post('/login', loginLimiter, async (req, res) => {
  const input = z.object({ email, password: z.string().min(1, 'Enter your password.').max(200) }).parse(req.body);
  sendSession(res, await auth.login(input.email, input.password));
});

authRouter.post('/refresh', async (req, res) => {
  try {
    sendSession(res, await auth.rotate(req.cookies[REFRESH_COOKIE]));
  } catch (err) {
    clearSession(res);
    throw err;
  }
});

authRouter.post('/logout', async (req, res) => {
  await auth.logout(req.cookies[REFRESH_COOKIE]);
  clearSession(res);
  res.status(204).end();
});

authRouter.post('/forgot-password', resetRequestLimiter, async (req, res) => {
  const input = z.object({ email }).parse(req.body);
  // Not awaited: response time must not reveal whether the account exists.
  void auth.requestPasswordReset(input.email).catch(() => {});
  res.status(202).json({ message: 'If that account exists, a reset link is on its way.' });
});

authRouter.post('/reset-password', async (req, res) => {
  const input = z.object({ token: z.string().min(1).max(200), password }).parse(req.body);
  await auth.resetPassword(input.token, input.password);
  clearSession(res);
  res.status(204).end();
});

authRouter.get('/me', requireAuth, (_req, res) => {
  res.json({ user: userView(currentUser(res)) });
});
