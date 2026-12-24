import { existsSync } from 'node:fs';
import { z } from 'zod';

if (process.env.NODE_ENV !== 'test' && existsSync('.env')) process.loadEnvFile('.env');

const optional = z
  .string()
  .optional()
  .transform((v) => (v?.trim() ? v.trim() : undefined));

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().default(4000),
  MONGODB_URI: z.string().default('mongodb://127.0.0.1:27017/flowpilot'),
  FRONTEND_URL: z.url().default('http://localhost:3000'),
  JWT_SECRET: optional,
  TRUST_PROXY: z.coerce.number().int().min(0).default(0),
  BILLING_PROVIDER: optional.pipe(z.enum(['stripe', 'mock']).optional()),
  STRIPE_SECRET_KEY: optional,
  STRIPE_WEBHOOK_SECRET: optional,
  MOCK_WEBHOOK_SECRET: optional,
  AI_PROVIDER: optional.pipe(z.enum(['openrouter', 'gemini', 'groq', 'ollama', 'mock']).optional()),
  AI_API_KEY: optional,
  AI_MODEL: optional,
  AI_BASE_URL: optional,
  PAGESPEED_API_KEY: optional,
  SMTP_URL: optional,
  MAIL_FROM: z.string().default('FlowPilot <no-reply@flowpilot.local>'),
  RUN_WORKER: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(20).default(3),
  SEED_ADMIN_EMAIL: z.string().default('admin@flowpilot.dev'),
  SEED_ADMIN_PASSWORD: optional,
  SEED_DEMO_EMAIL: z.string().default('demo@flowpilot.dev'),
  SEED_DEMO_PASSWORD: optional,
});

const parsed = schema.parse(process.env);
const isProd = parsed.NODE_ENV === 'production';

const billingProvider = parsed.BILLING_PROVIDER ?? (parsed.STRIPE_SECRET_KEY ? 'stripe' : 'mock');

/** Secrets may only fall back to a known value outside production. */
function secret(name: string, value: string | undefined): string {
  if (value && (!isProd || value.length >= 32)) return value;
  if (isProd) throw new Error(`${name} must be set to at least 32 characters in production`);
  return `insecure-dev-only-${name}-0123456789abcdef`;
}

if (billingProvider === 'stripe') {
  if (!parsed.STRIPE_SECRET_KEY) throw new Error('BILLING_PROVIDER=stripe needs STRIPE_SECRET_KEY');
  if (!/^(sk|rk)_test_/.test(parsed.STRIPE_SECRET_KEY)) {
    throw new Error('Only Stripe test-mode keys (sk_test_...) are accepted by this app');
  }
  if (isProd && !parsed.STRIPE_WEBHOOK_SECRET) {
    throw new Error('STRIPE_WEBHOOK_SECRET must be set in production');
  }
}

export const env = {
  ...parsed,
  FRONTEND_URL: parsed.FRONTEND_URL.replace(/\/$/, ''),
  isProd,
  billingProvider,
  aiProvider: parsed.AI_PROVIDER ?? (parsed.AI_API_KEY ? 'openrouter' : 'mock'),
  JWT_SECRET: secret('JWT_SECRET', parsed.JWT_SECRET),
  MOCK_WEBHOOK_SECRET:
    billingProvider === 'mock' ? secret('MOCK_WEBHOOK_SECRET', parsed.MOCK_WEBHOOK_SECRET) : '',
} as const;
