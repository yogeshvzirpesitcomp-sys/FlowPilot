import cookieParser from 'cookie-parser';
import express from 'express';
import helmet from 'helmet';
import mongoose from 'mongoose';
import { env } from './config/env.js';
import { apiLimiter, errorHandler, notFoundHandler, sameOriginWrites } from './middleware/index.js';
import { adminRouter } from './routes/admin.js';
import { authRouter } from './routes/auth.js';
import { billingRouter } from './routes/billing.js';
import { runsRouter, websitesRouter } from './routes/websites.js';
import { handleWebhook } from './services/billing/index.js';

export function createApp() {
  const app = express();
  app.set('trust proxy', env.TRUST_PROXY);
  app.use(helmet());

  app.get('/api/health', (_req, res) => {
    const ok = mongoose.connection.readyState === 1;
    res.status(ok ? 200 : 503).json({ ok });
  });

  // Signatures cover the exact bytes, so this must come before the JSON parser.
  app.post('/api/webhooks/billing', express.raw({ type: '*/*', limit: '1mb' }), async (req, res) => {
    const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    res.json({ received: true, ...(await handleWebhook(body, req.headers)) });
  });

  app.use('/api', apiLimiter, sameOriginWrites, express.json({ limit: '50kb' }), cookieParser());
  app.use('/api', (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  app.use('/api/auth', authRouter);
  app.use('/api/billing', billingRouter);
  app.use('/api/websites', websitesRouter);
  app.use('/api/runs', runsRouter);
  app.use('/api/admin', adminRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
