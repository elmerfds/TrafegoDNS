/**
 * Hardening regressions: route guards, CSRF on cookie auth, JSON-only bodies,
 * session revocation on admin password reset, record import validation.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { createTestApp, login, type TestContext } from '../../helpers/testApp.js';

let ctx: TestContext;
let adminToken: string;
const tokens: Record<string, string> = {};
const ids: Record<string, string> = {};
const PASSWORD = 'Role!Passw0rd123';
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const cookieOf = (cookies: string[]) => cookies.map((c) => c.split(';')[0]).join('; ');

beforeAll(async () => {
  ctx = await createTestApp();
  adminToken = (await login(ctx.app)).token;
  for (const role of ['user', 'readonly'] as const) {
    const res = await request(ctx.app).post('/api/v1/users').set(auth(adminToken))
      .send({ username: `h${role}`, email: `h${role}@test.local`, password: PASSWORD, role });
    ids[role] = res.body.data.id;
    tokens[role] = (await login(ctx.app, { username: `h${role}`, password: PASSWORD, email: '' })).token;
  }
});
afterAll(async () => { await ctx?.cleanup(); });

describe('route guards', () => {
  it.each(['user', 'readonly'])('%s cannot read application logs', async (role) => {
    expect((await request(ctx.app).get('/api/v1/logs').set(auth(tokens[role]!))).status).toBe(403);
  });

  it('admin can read application logs', async () => {
    expect((await request(ctx.app).get('/api/v1/logs').set(auth(adminToken))).status).toBe(200);
  });

  it('readonly cannot run a provider connection test', async () => {
    expect((await request(ctx.app).post('/api/v1/providers/some-id/test').set(auth(tokens.readonly!))).status).toBe(403);
  });

  it('a user cannot create or change tunnel ingress rules', async () => {
    const body = { hostname: 'app.example.com', service: 'http://192.168.1.1' };
    expect((await request(ctx.app).post('/api/v1/tunnels/t1/ingress').set(auth(tokens.user!)).send(body)).status).toBe(403);
    expect((await request(ctx.app).put('/api/v1/tunnels/t1/ingress/app.example.com').set(auth(tokens.user!)).send(body)).status).toBe(403);
  });
});

describe('CSRF on cookie auth', () => {
  it('rejects a cookie-authenticated write without X-Requested-With', async () => {
    const { cookies } = await login(ctx.app);
    const res = await request(ctx.app).post('/api/v1/auth/sessions/revoke-all').set('Cookie', cookieOf(cookies));
    expect(res.status).toBe(403);
  });

  it('accepts it with X-Requested-With, and cookie reads need no header', async () => {
    const { cookies } = await login(ctx.app);
    const c = cookieOf(cookies);
    expect((await request(ctx.app).get('/api/v1/auth/me').set('Cookie', c)).status).toBe(200);
    expect((await request(ctx.app).put('/api/v1/auth/profile').set('Cookie', c).set('X-Requested-With', 'XMLHttpRequest')
      .send({ email: 'admin@test.local' })).status).toBe(200);
  });

  it('does not parse form-encoded bodies', async () => {
    const res = await request(ctx.app).post('/api/v1/webhooks').set(auth(adminToken))
      .type('form').send('name=x&url=https%3A%2F%2Fexample.com%2Fh&secret=ssssssssssssssss&events=dns.record.created');
    expect(res.status).toBe(400);
  });
});

describe('admin password reset', () => {
  it('signs the user out everywhere', async () => {
    const t = (await login(ctx.app, { username: 'huser', password: PASSWORD, email: '' })).token;
    expect((await request(ctx.app).get('/api/v1/auth/me').set(auth(t))).status).toBe(200);
    const newPassword = 'Reset!Passw0rd456';
    expect((await request(ctx.app).put(`/api/v1/users/${ids.user}`).set(auth(adminToken)).send({ password: newPassword })).status).toBe(200);
    expect((await request(ctx.app).get('/api/v1/auth/me').set(auth(t))).status).toBe(401);
    expect((await request(ctx.app).get('/api/v1/auth/me').set(auth(adminToken))).status).toBe(200);
    tokens.user = (await login(ctx.app, { username: 'huser', password: newPassword, email: '' })).token;
  });
});

describe('record import validation', () => {
  it('rejects a malformed envelope', async () => {
    expect((await request(ctx.app).post('/api/v1/dns/records/import').set(auth(adminToken)).send({ records: 'nope', providerId: 'p' })).status).toBe(400);
    expect((await request(ctx.app).post('/api/v1/dns/records/import').set(auth(adminToken))
      .send({ records: new Array(501).fill({}), providerId: 'p' })).status).toBe(400);
  });
});
