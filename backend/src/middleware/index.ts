import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import { ZodError, z } from 'zod';
import { env } from '../config/env.js';
import { AppError, forbidden, notFound } from '../lib/errors.js';
import { logger } from '../lib/logger.js';
import type { UserDoc } from '../models/index.js';
import { authenticate } from '../services/auth.js';

export const ACCESS_COOKIE = 'fp_access';

declare module 'express-serve-static-core' {
  interface Locals {
    user: UserDoc;
  }
}

export const currentUser = (res: Response) => res.locals.user as UserDoc;

export const requireAuth: RequestHandler = async (req, res, next) => {
  res.locals.user = await authenticate(req.cookies[ACCESS_COOKIE]);
  next();
};

export const requireAdmin: RequestHandler = (_req, res, next) => {
  if (currentUser(res).role !== 'admin') throw forbidden('ADMIN_ONLY', 'Only admins can do this.');
  next();
};

/** CSRF: browsers always send Origin on cross-site writes, and it cannot be forged by a page. */
export const sameOriginWrites: RequestHandler = (req, _res, next) => {
  const { origin } = req.headers;
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && origin && origin !== env.FRONTEND_URL) {
    throw forbidden('BAD_ORIGIN', 'This request came from an unknown website.');
  }
  next();
};

const limiter = (windowMinutes: number, limit: number, key?: (req: Request) => string) =>
  rateLimit({
    windowMs: windowMinutes * 60_000,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    skip: () => env.NODE_ENV === 'test',
    keyGenerator: (req) => (key ? key(req) : ipKeyGenerator(req.ip ?? '')),
    handler: () => {
      throw new AppError(429, 'RATE_LIMITED', 'Too many attempts. Please wait a few minutes.');
    },
  });

const emailKey = (req: Request) => `email:${String(req.body?.email ?? '').toLowerCase().trim()}`;

export const apiLimiter = limiter(1, 300);
/** Per account, so spreading guesses over many addresses does not help. */
export const loginLimiter = limiter(15, 10, emailKey);
export const resetRequestLimiter = limiter(60, 5, emailKey);
export const authIpLimiter = limiter(15, 60);
/** Adding a website makes our server send requests, so it gets its own limit. */
export const verifyLimiter = limiter(10, 30);

export const objectId = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id');
/** Unknown or malformed ids look the same to the client. */
export const idParam = (req: Request) => {
  const parsed = objectId.safeParse(req.params.id);
  if (!parsed.success) throw notFound('Item');
  return parsed.data;
};
export const pageQuery = z.object({ page: z.coerce.number().int().min(1).max(10_000).default(1) });

export const notFoundHandler: RequestHandler = () => {
  throw notFound('Endpoint');
};

export function errorHandler(err: unknown, _req: Request, res: Response, next: NextFunction) {
  if (res.headersSent) return next(err);
  if (err instanceof AppError) {
    return res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details } });
  }
  if (err instanceof ZodError) {
    const issue = err.issues[0];
    return res.status(400).json({
      error: {
        code: 'VALIDATION',
        message: issue?.message ?? 'Invalid input.',
        details: err.issues.map(({ path, message }) => ({ field: path.join('.'), message })),
      },
    });
  }
  const status = (err as { status?: unknown }).status;
  if (typeof status === 'number' && status >= 400 && status < 500) {
    return res.status(status).json({ error: { code: 'BAD_REQUEST', message: 'The request could not be read.' } });
  }
  logger.error({ err }, 'Unhandled error');
  return res.status(500).json({ error: { code: 'INTERNAL', message: 'Something went wrong. Please try again.' } });
}
