import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RefreshToken, User } from '../src/models/index.js';
import { mailer } from '../src/services/mail.js';
import { PASSWORD, app, cookie, signup } from './helpers.js';

afterEach(() => vi.restoreAllMocks());

const refreshWith = (token: string) => request(app).post('/api/auth/refresh').set('Cookie', token);

async function loginToken(email: string) {
  const res = await request(app).post('/api/auth/login').send({ email, password: PASSWORD }).expect(200);
  return cookie(res, 'fp_refresh') as string;
}

describe('sign-up and login', () => {
  it('stores a bcrypt hash and never returns it', async () => {
    const { email, agent } = await signup();
    expect((await User.findOne({ email }))?.passwordHash).toMatch(/^\$2[aby]\$/);
    const me = await agent.get('/api/auth/me').expect(200);
    expect(JSON.stringify(me.body)).not.toContain('$2');
  });

  it('rejects duplicates, bad input and wrong passwords', async () => {
    const { email } = await signup();
    const post = (path: string, body: object) => request(app).post(`/api/auth/${path}`).send(body);
    await post('signup', { name: 'A', email: email.toUpperCase(), password: PASSWORD }).expect(409);
    await post('signup', { name: 'A', email: 'nope', password: PASSWORD }).expect(400);
    await post('signup', { name: 'A', email: 'a@b.co', password: 'short' }).expect(400);
    const wrong = await post('login', { email, password: 'wrong-password' }).expect(401);
    const unknown = await post('login', { email: 'nobody@test.dev', password: 'wrong-password' }).expect(401);
    expect(wrong.body).toEqual(unknown.body);
    await post('login', { email: { $ne: null }, password: PASSWORD }).expect(400);
  });

  it('refuses writes from other origins', async () => {
    await request(app).post('/api/auth/logout').set('Origin', 'https://evil.example').expect(403);
  });
});

describe('refresh token rotation', () => {
  it('issues a new token each time and ends the family when an old one returns', async () => {
    const { email } = await signup();
    const first = await loginToken(email);
    const second = cookie(await refreshWith(first).expect(200), 'fp_refresh') as string;
    expect(second).not.toBe(first);

    // Outside the grace window the replayed token means theft.
    await RefreshToken.updateMany({ rotatedAt: { $ne: null } }, { rotatedAt: new Date(Date.now() - 60_000) });
    await refreshWith(first).expect(401);
    await refreshWith(second).expect(401);
  });

  it('tolerates two tabs refreshing at once', async () => {
    const { email } = await signup();
    const token = await loginToken(email);
    const results = await Promise.all([refreshWith(token), refreshWith(token)]);
    expect(results.map((r) => r.status)).toEqual([200, 200]);
  });

  it('logout revokes the token on the server', async () => {
    const { email } = await signup();
    const token = await loginToken(email);
    await request(app).post('/api/auth/logout').set('Cookie', token).expect(204);
    await refreshWith(token).expect(401);
  });
});

describe('password reset', () => {
  async function requestToken(email: string) {
    const send = vi.spyOn(mailer, 'send').mockResolvedValue();
    await request(app).post('/api/auth/forgot-password').send({ email }).expect(202);
    await vi.waitFor(() => expect(send).toHaveBeenCalled());
    return send.mock.calls[0]?.[0].text.match(/#token=([\w-]+)/)?.[1] as string;
  }
  const reset = (token: string, password: string) =>
    request(app).post('/api/auth/reset-password').send({ token, password });

  it('works once and ends every session', async () => {
    const { email, agent } = await signup();
    const refresh = await loginToken(email);
    const token = await requestToken(email);
    // Two parallel uses: exactly one wins.
    const statuses = (await Promise.all([reset(token, 'new-password-1'), reset(token, 'new-password-1')])).map((r) => r.status);
    expect(statuses.sort()).toEqual([204, 400]);
    await refreshWith(refresh).expect(401);
    await request(app).post('/api/auth/login').send({ email, password: PASSWORD }).expect(401);
    await request(app).post('/api/auth/login').send({ email, password: 'new-password-1' }).expect(200);
    expect(agent).toBeDefined();
  });

  it('expires, and answers the same for unknown emails', async () => {
    const { email } = await signup();
    const token = await requestToken(email);
    vi.useFakeTimers({ now: Date.now() + 31 * 60_000, toFake: ['Date'] });
    try {
      await reset(token, 'new-password-1').expect(400);
    } finally {
      vi.useRealTimers();
    }
    await request(app).post('/api/auth/forgot-password').send({ email: 'ghost@test.dev' }).expect(202);
  });
});

describe('admin', () => {
  it('is closed to users; disabling an account locks it out at once', async () => {
    const admin = await signup();
    const target = await signup();
    await admin.agent.get('/api/admin/users').expect(403);
    await User.updateOne({ _id: admin.id }, { role: 'admin' });

    const list = await admin.agent.get('/api/admin/users').query({ search: target.email }).expect(200);
    expect(list.body.users).toHaveLength(1);

    await target.agent.get('/api/auth/me').expect(200);
    await admin.agent.patch(`/api/admin/users/${target.id}`).send({ disabled: true }).expect(200);
    await target.agent.get('/api/auth/me').expect(403);
    await target.agent.post('/api/auth/refresh').expect(401);
    await request(app).post('/api/auth/login').send({ email: target.email, password: PASSWORD }).expect(403);
    await admin.agent.patch(`/api/admin/users/${admin.id}`).send({ disabled: true }).expect(400);
  });
});
