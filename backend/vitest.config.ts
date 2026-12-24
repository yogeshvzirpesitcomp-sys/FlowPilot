import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globalSetup: './test/global-setup.ts',
    setupFiles: './test/setup.ts',
    env: {
      NODE_ENV: 'test',
      BILLING_PROVIDER: 'mock',
      AI_PROVIDER: 'mock',
      STRIPE_WEBHOOK_SECRET: 'whsec_test',
      PAGESPEED_API_KEY: '',
      SMTP_URL: '',
    },
    testTimeout: 20_000,
    hookTimeout: 60_000,
  },
});
