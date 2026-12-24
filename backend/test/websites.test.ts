import { beforeEach, describe, expect, it, vi } from 'vitest';
import { JobError } from '../src/lib/errors.js';
import { Run, Website } from '../src/models/index.js';
import { addSite, signup, subscribe } from './helpers.js';

// The live check itself is covered in audit.test.ts.
const verify = vi.hoisted(() => vi.fn());
vi.mock('../src/services/audit/validate-url.js', () => ({ verifyWebsite: verify }));
beforeEach(() => {
  verify.mockReset().mockImplementation(async (url: string) => `https://${url}/`);
});

describe('plan limits on the server', () => {
  it('Free: one website, daily at most', async () => {
    const { agent } = await signup();
    const post = (url: string, intervalMinutes: number) => agent.post('/api/websites').send({ url, intervalMinutes });
    const hourly = await post('a.com', 60).expect(403);
    expect(hourly.body.error.code).toBe('INTERVAL_LIMIT');
    const { body } = await post('a.com', 1440).expect(201);
    expect(body.openRun.status).toBe('queued');
    expect((await post('b.com', 1440).expect(403)).body.error.code).toBe('WEBSITE_LIMIT');
    await agent.patch(`/api/websites/${body.id}`).send({ intervalMinutes: 60 }).expect(403);
  });

  it('parallel creates cannot exceed the limit', async () => {
    const { agent, id } = await signup();
    const results = await Promise.all(
      ['a', 'b', 'c', 'd', 'e'].map((n) => agent.post('/api/websites').send({ url: `${n}.com`, intervalMinutes: 1440 })),
    );
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(await Website.countDocuments({ userId: id })).toBe(1);
  });

  it('Pro may go hourly but not every 15 minutes', async () => {
    const { agent } = await signup();
    await subscribe(agent, 'pro');
    await agent.post('/api/websites').send({ url: 'a.com', intervalMinutes: 60 }).expect(201);
    await agent.post('/api/websites').send({ url: 'b.com', intervalMinutes: 15 }).expect(403);
    await agent.post('/api/websites').send({ url: 'a.com', intervalMinutes: 60 }).expect(409);
  });

  it('resuming a paused website counts against the limit', async () => {
    const { agent, id } = await signup();
    await addSite(id);
    const paused = await addSite(id, { status: 'paused', pausedReason: 'plan_limit' });
    await agent.patch(`/api/websites/${paused.id}`).send({ status: 'active' }).expect(403);
  });

  it('"run now" follows the plan schedule', async () => {
    const { agent, id } = await signup();
    const site = await addSite(id);
    await agent.post(`/api/websites/${site.id}/run`).expect(202);
    await agent.post(`/api/websites/${site.id}/run`).expect(409);
    await Run.updateOne({ websiteId: site._id }, { open: false, status: 'succeeded' });
    await agent.post(`/api/websites/${site.id}/run`).expect(429);
  });
});

describe('access', () => {
  it("hides other users' websites and runs", async () => {
    const owner = await signup();
    const other = await signup();
    const site = await addSite(owner.id);
    const run = await Run.create({ websiteId: site._id, userId: owner.id, runKey: 'x', trigger: 'manual', availableAt: new Date() });
    await other.agent.get(`/api/websites/${site.id}`).expect(404);
    await other.agent.get(`/api/websites/${site.id}/runs`).expect(404);
    await other.agent.patch(`/api/websites/${site.id}`).send({ name: 'mine' }).expect(404);
    await other.agent.delete(`/api/websites/${site.id}`).expect(404);
    await other.agent.get(`/api/runs/${run.id}`).expect(404);
    await owner.agent.get(`/api/runs/${run.id}`).expect(200);
    await owner.agent.get('/api/websites/not-an-id').expect(404);
  });

  it('deleting a website removes its history', async () => {
    const { agent, id } = await signup();
    const site = await addSite(id);
    await agent.post(`/api/websites/${site.id}/run`).expect(202);
    await agent.delete(`/api/websites/${site.id}`).expect(204);
    expect(await Run.countDocuments({ websiteId: site._id })).toBe(0);
  });

  it('does not save a website that fails the live check', async () => {
    const { agent, id } = await signup();
    verify.mockRejectedValue(new JobError('X', 'x', false));
    await agent.post('/api/websites').send({ url: 'nope.com', intervalMinutes: 1440 });
    expect(await Website.countDocuments({ userId: id })).toBe(0);
  });
});
