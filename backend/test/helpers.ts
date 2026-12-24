import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { createApp } from '../src/app.js';
import type { PaidPlanId } from '../src/config/plans.js';
import { User, Website, type UserDoc } from '../src/models/index.js';
import type { AuditReport } from '../src/services/audit/types.js';

export const app = createApp();
export const PASSWORD = 'correct horse battery';

export async function signup() {
  const agent = request.agent(app);
  const email = `${randomUUID()}@test.dev`;
  const res = await agent.post('/api/auth/signup').send({ name: 'Test', email, password: PASSWORD }).expect(201);
  return { agent, email, id: res.body.user.id as string };
}
export type Agent = Awaited<ReturnType<typeof signup>>['agent'];

export const loadUser = async (id: string) => (await User.findById(id)) as UserDoc;

/** Goes through the real mock checkout, webhook included. */
export async function subscribe(agent: Agent, plan: PaidPlanId) {
  const { body } = await agent.post('/api/billing/select-plan').send({ plan }).expect(200);
  const session = new URL(body.url).searchParams.get('session');
  await agent.post(`/api/billing/mock/checkout/${session}/pay`).send({ card: 'success' }).expect(204);
}

export const addSite = (userId: string, fields: Record<string, unknown> = {}) =>
  Website.create({
    userId,
    name: 'Site',
    url: `https://${randomUUID()}.example.com/`,
    intervalMinutes: 1440,
    nextRunAt: new Date(),
    ...fields,
  });

export const cookie = (res: request.Response, name: string) =>
  ((res.headers['set-cookie'] as unknown as string[] | undefined) ?? [])
    .find((entry) => entry.startsWith(`${name}=`))
    ?.split(';')[0];

export const fakeReport = (overallScore = 80): AuditReport => ({
  version: 1,
  url: 'https://example.com/',
  finalUrl: 'https://example.com/',
  auditedAt: new Date().toISOString(),
  overallScore,
  categoryScores: { seo: 80, performance: 80, accessibility: 80, content: 80, security: 80 },
  pages: [],
  site: { https: true, httpRedirectsToHttps: true, robotsTxt: true, sitemapUrl: null, linksChecked: 0, brokenLinks: [] },
  pageSpeed: { status: 'skipped', reason: '' },
  checks: [],
  issues: [
    { id: 'sitemap', category: 'seo', severity: 'high', title: 'No sitemap', detail: 'None', recommendation: 'Add one', affected: [] },
  ],
  notes: [],
});
