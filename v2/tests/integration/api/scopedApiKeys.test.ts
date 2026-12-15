/**
 * Scoped API keys: a key with only resource scopes reaches exactly those routes.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { createTestApp, login, type TestContext } from '../../helpers/testApp.js';

let ctx: TestContext;
let adminToken: string;
let key: string;
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const PASSWORD = 'Role!Passw0rd123';
const GATEHOUSE = ['hostnames:read', 'providers:read', 'exclusions:write', 'preserved:write', 'overrides:write', 'webhooks:write', 'sync:write'];

async function mintKey(token: string, permissions: string[]) {
  return request(ctx.app).post('/api/v1/auth/api-keys').set(auth(token)).send({ name: `k-${permissions.join("-")}`.slice(0, 90), permissions });
}

beforeAll(async () => {
  ctx = await createTestApp();
  const { container, ServiceTokens } = await import('../../../src/core/ServiceContainer.js');
  container.registerInstance(ServiceTokens.DNS_MANAGER, {
    getLastSyncTrace: () => null,
    getAllProviders: () => new Map(),
    getProvider: () => undefined,
  });
  adminToken = (await login(ctx.app)).token;
  const res = await mintKey(adminToken, GATEHOUSE);
  expect(res.status).toBe(201);
  key = res.body.data.key;
});
afterAll(async () => { await ctx?.cleanup(); });

const as = () => ({ 'X-API-Key': key });

describe('provider URLs', () => {
  it('scope-only keys never see them; others see them without user:password or query', async () => {
    const { getDatabase } = await import('../../../src/database/connection.js');
    const { providers } = await import('../../../src/database/schema/index.js');
    const { encryptCredentials } = await import('../../../src/utils/credentialCrypto.js');
    await getDatabase().insert(providers).values({
      id: 'tech-1', name: 'lan-dns', type: 'technitium',
      credentials: encryptCredentials({ url: 'https://admin:hunter2@dns.example.com:5380/api?token=abc', zone: 'home.example.com' }),
    });
    const scoped = await request(ctx.app).get('/api/v1/providers').set(as());
    const s = scoped.body.data.find((p: { id: string }) => p.id === 'tech-1');
    expect(s.settings).toMatchObject({ zone: 'home.example.com' });
    expect(s.settings.url).toBeUndefined();
    const admin = await request(ctx.app).get('/api/v1/providers').set(auth(adminToken));
    expect(admin.body.data.find((p: { id: string }) => p.id === 'tech-1').settings.url).toBe('https://dns.example.com:5380/api');
    expect(JSON.stringify(admin.body)).not.toMatch(/hunter2|token=abc/);
    await getDatabase().delete(providers);
  });
});

describe('a key with only Gatehouse scopes', () => {
  it('sync:write can refresh hostnames', async () => {
    // No monitor runs in tests: 503 means the scope passed the permission check
    expect((await request(ctx.app).post('/api/v1/hostnames/refresh').set(as())).status).toBe(503);
  });

  it('reads hostnames and providers', async () => {
    expect((await request(ctx.app).get('/api/v1/hostnames').set(as())).status).toBe(200);
    expect((await request(ctx.app).get('/api/v1/hostnames/app.example.com/explain').set(as())).status).toBe(200);
    expect((await request(ctx.app).get('/api/v1/providers').set(as())).status).toBe(200);
  });

  it('writes policy, and write scopes include read', async () => {
    const ex = await request(ctx.app).post('/api/v1/excluded-hostnames').set(as()).send({ pattern: '*.home.example.com' });
    expect(ex.status).toBe(201);
    expect((await request(ctx.app).get('/api/v1/excluded-hostnames').set(as())).status).toBe(200);
    expect((await request(ctx.app).delete(`/api/v1/excluded-hostnames/${ex.body.data.id}`).set(as())).status).toBe(200);
    expect((await request(ctx.app).post('/api/v1/preserved-hostnames').set(as()).send({ hostname: 'keep.example.com' })).status).toBe(201);
    expect((await request(ctx.app).get('/api/v1/preserved-hostnames').set(as())).status).toBe(200);
    expect((await request(ctx.app).get('/api/v1/overrides').set(as())).status).toBe(200);
    expect((await request(ctx.app).post('/api/v1/webhooks').set(as())
      .send({ name: 'gh', url: 'https://example.com/h', secret: 's'.repeat(16), events: ['dns.record.created'] })).status).toBe(201);
  });

  it.each([
    ['GET', '/api/v1/dns/records'],
    ['POST', '/api/v1/dns/records'],
    ['GET', '/api/v1/tunnels'],
    ['POST', '/api/v1/providers'],
    ['GET', '/api/v1/providers/x'],
    ['POST', '/api/v1/providers/x/test'],
    ['GET', '/api/v1/settings'],
    ['PUT', '/api/v1/settings/cleanup_orphaned'],
    ['GET', '/api/v1/users'],
    ['GET', '/api/v1/audit'],
    ['GET', '/api/v1/logs'],
    ['GET', '/api/v1/preferences'],
    ['GET', '/api/v1/auth/api-keys'],
    ['GET', '/api/v1/auth/sessions'],
    ['GET', '/api/v1/auth/me'],
    ['POST', '/api/v1/auth/api-keys'],
  ])('cannot %s %s', async (method, path) => {
    const req = request(ctx.app)[method.toLowerCase() as 'get' | 'post' | 'put'](path).set(as());
    const res = method === 'GET' ? await req : await req.send({});
    expect(res.status).toBe(403);
  });
});

describe('creating scoped keys', () => {
  it('rejects unknown permissions', async () => {
    const res = await mintKey(adminToken, ['hostnames:read', 'everything:write']);
    expect(res.status).toBe(400);
  });

  it('a readonly user can grant read scopes but not write scopes', async () => {
    await request(ctx.app).post('/api/v1/users').set(auth(adminToken))
      .send({ username: 'reader1', email: 'reader@test.local', password: PASSWORD, role: 'readonly' });
    const ro = (await login(ctx.app, { username: 'reader1', password: PASSWORD, email: '' })).token;
    expect((await mintKey(ro, ['hostnames:read'])).status).toBe(201);
    expect((await mintKey(ro, ['exclusions:write'])).status).toBe(403);
  });

  it('write scopes stop working when the owner is demoted to readonly', async () => {
    const created = await request(ctx.app).post('/api/v1/users').set(auth(adminToken))
      .send({ username: 'owner1', email: 'owner@test.local', password: PASSWORD, role: 'user' });
    const owner = (await login(ctx.app, { username: 'owner1', password: PASSWORD, email: '' })).token;
    const k = (await mintKey(owner, ['exclusions:write'])).body.data.key;
    expect((await request(ctx.app).post('/api/v1/excluded-hostnames').set('X-API-Key', k).send({ pattern: 'a.example.com' })).status).toBe(201);
    await request(ctx.app).put(`/api/v1/users/${created.body.data.id}`).set(auth(adminToken)).send({ role: 'readonly' });
    expect((await request(ctx.app).post('/api/v1/excluded-hostnames').set('X-API-Key', k).send({ pattern: 'b.example.com' })).status).toBe(403);
  });
});
