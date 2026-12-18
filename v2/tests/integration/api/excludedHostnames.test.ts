import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { createTestApp, login, type TestContext } from '../../helpers/testApp.js';

let ctx: TestContext;
let adminToken: string;
let readonlyToken: string;
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const base = '/api/v1/excluded-hostnames';

beforeAll(async () => {
  process.env.EXCLUDED_HOSTNAMES = 'env.example.com, bad*pattern';
  ctx = await createTestApp();
  adminToken = (await login(ctx.app)).token;
  await request(ctx.app).post('/api/v1/users').set(auth(adminToken))
    .send({ username: 'reader1', email: 'ro@test.local', password: 'Role!Passw0rd123', role: 'readonly' });
  readonlyToken = (await login(ctx.app, { username: 'reader1', password: 'Role!Passw0rd123', email: '' })).token;
});
afterAll(async () => {
  delete process.env.EXCLUDED_HOSTNAMES;
  await ctx?.cleanup();
});

describe('excluded hostnames API', () => {
  let id: string;

  it('lists environment patterns as read-only and reports invalid ones', async () => {
    const res = await request(ctx.app).get(base).set(auth(adminToken));
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([
      { id: null, pattern: 'env.example.com', onlyTo: null, excludeFrom: null, note: null, createdBy: null, source: 'env', createdAt: null, updatedAt: null },
    ]);
    expect(res.body.meta.invalidEnvPatterns).toEqual(['bad*pattern']);
    expect(res.body.meta.unmigratedPatterns).toEqual([]);
  });

  it('lists saved patterns the upgrade could not move, until dismissed', async () => {
    const { getDatabase } = await import('../../../src/database/connection.js');
    const { settings } = await import('../../../src/database/schema/index.js');
    await getDatabase().insert(settings).values({ key: 'excluded_hostnames_unmigrated', value: '["foo*.bad"]' });
    expect((await request(ctx.app).get(base).set(auth(adminToken))).body.meta.unmigratedPatterns).toEqual(['foo*.bad']);
    expect((await request(ctx.app).delete(`${base}/unmigrated`).set(auth(readonlyToken))).status).toBe(403);
    const res = await request(ctx.app).delete(`${base}/unmigrated`).set(auth(adminToken));
    expect(res.body.data).toEqual({ cleared: ['foo*.bad'] });
    expect((await request(ctx.app).get(base).set(auth(adminToken))).body.meta.unmigratedPatterns).toEqual([]);
  });

  it('creates a normalized pattern and records who added it', async () => {
    const res = await request(ctx.app).post(base).set(auth(adminToken))
      .send({ pattern: '*.Home.Example.com.', note: 'local only' });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ pattern: '*.home.example.com', note: 'local only', createdBy: 'admin', source: 'list' });
    id = res.body.data.id;
  });

  it('rejects duplicates and invalid patterns', async () => {
    expect((await request(ctx.app).post(base).set(auth(adminToken)).send({ pattern: '*.home.example.com' })).status).toBe(409);
    for (const bad of ['foo*.example.com', '*', 'a..b', '']) {
      expect((await request(ctx.app).post(base).set(auth(adminToken)).send({ pattern: bad })).status).toBe(400);
    }
  });

  it('a write API key can add exclusions; createdBy names the key', async () => {
    const k = await request(ctx.app).post('/api/v1/auth/api-keys').set(auth(adminToken))
      .send({ name: 'gatehouse', permissions: ['read', 'write'] });
    const res = await request(ctx.app).post(base).set('X-API-Key', k.body.data.key).send({ pattern: 'nas.example.com' });
    expect(res.status).toBe(201);
    expect(res.body.data.createdBy).toBe('api-key:gatehouse');
  });

  it('updates the pattern and note', async () => {
    const res = await request(ctx.app).put(`${base}/${id}`).set(auth(adminToken)).send({ pattern: '*.lan.example.com', note: null });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ pattern: '*.lan.example.com', note: null });
    expect((await request(ctx.app).put(`${base}/${id}`).set(auth(adminToken)).send({})).status).toBe(400);
  });

  it('readonly users can read but not write', async () => {
    expect((await request(ctx.app).get(base).set(auth(readonlyToken))).status).toBe(200);
    expect((await request(ctx.app).post(base).set(auth(readonlyToken)).send({ pattern: 'x.example.com' })).status).toBe(403);
    expect((await request(ctx.app).delete(`${base}/${id}`).set(auth(readonlyToken))).status).toBe(403);
  });

  it('deletes, writes an audit entry, then 404s', async () => {
    expect((await request(ctx.app).delete(`${base}/${id}`).set(auth(adminToken))).status).toBe(200);
    expect((await request(ctx.app).get(`${base}/${id}`).set(auth(adminToken))).status).toBe(404);
    const audit = await request(ctx.app).get('/api/v1/audit?resourceType=excluded_hostname').set(auth(adminToken));
    expect(audit.status).toBe(200);
    const actions = (audit.body.data.logs as Array<{ action: string; resourceType: string }>)
      .filter((a) => a.resourceType === 'excluded_hostname').map((a) => a.action).sort();
    expect(actions).toEqual(['create', 'create', 'delete', 'delete', 'update']); // one delete is the dismissed unmigrated patterns
  });

  it('provider rules: names resolve to ids, one kind per entry, unknown providers rejected', async () => {
    const { getDatabase } = await import('../../../src/database/connection.js');
    const { providers } = await import('../../../src/database/schema/index.js');
    const now = new Date();
    await getDatabase().insert(providers).values([
      { id: 'prov-cf', name: 'cloudflare', type: 'cloudflare', credentials: '{}', createdAt: now, updatedAt: now },
      { id: 'prov-29', name: 'dns29', type: 'technitium', credentials: '{}', createdAt: now, updatedAt: now },
    ]);
    const created = await request(ctx.app).post(base).set(auth(adminToken))
      .send({ pattern: '*.home.example.com', onlyTo: ['DNS29'] });
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({ onlyTo: ['prov-29'], excludeFrom: null });
    const ruleId = created.body.data.id;

    expect((await request(ctx.app).post(base).set(auth(adminToken))
      .send({ pattern: 'a.example.com', onlyTo: ['dns29'], excludeFrom: ['cloudflare'] })).status).toBe(400);
    const unknown = await request(ctx.app).post(base).set(auth(adminToken)).send({ pattern: 'b.example.com', excludeFrom: ['nope'] });
    expect(unknown.status).toBe(400);
    expect(unknown.body.error.message).toContain('nope');

    const switched = await request(ctx.app).put(`${base}/${ruleId}`).set(auth(adminToken)).send({ excludeFrom: ['prov-cf'] });
    expect(switched.body.data).toMatchObject({ onlyTo: null, excludeFrom: ['prov-cf'] });
    const cleared = await request(ctx.app).put(`${base}/${ruleId}`).set(auth(adminToken)).send({ excludeFrom: [] });
    expect(cleared.body.data).toMatchObject({ onlyTo: null, excludeFrom: null });
  });

  it('the old setting is gone', async () => {
    expect((await request(ctx.app).get('/api/v1/settings/excluded_hostnames').set(auth(adminToken))).status).toBe(404);
  });
});
