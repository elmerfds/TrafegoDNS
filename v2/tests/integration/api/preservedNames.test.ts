/**
 * Preserved hostnames: entries that could never match are refused, and creating a record with
 * "preserve" ticked stores the record's full name, or nothing for a wildcard record.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { v4 as uuid } from 'uuid';
import { createTestApp, login, type TestContext } from '../../helpers/testApp.js';

let ctx: TestContext;
let token: string;
const providerId = uuid();
const auth = () => ({ Authorization: `Bearer ${token}` });
let providerKeepsRelative = false; // like Pi-hole and AdGuard

beforeAll(async () => {
  ctx = await createTestApp();
  token = (await login(ctx.app)).token;
  const { getDatabase } = await import('../../../src/database/connection.js');
  const { providers } = await import('../../../src/database/schema/index.js');
  const now = new Date();
  const { encryptCredentials } = await import('../../../src/utils/credentialCrypto.js');
  await getDatabase().insert(providers).values({ id: providerId, name: 'cf', type: 'cloudflare', credentials: encryptCredentials({ zoneName: 'example.com' }), createdAt: now, updatedAt: now });
  // A provider stub that, like the real ones, stores full names ("*" -> "*.example.com", "@" -> "example.com")
  const full = (n: string) => (providerKeepsRelative ? n : n === '@' ? 'example.com' : n.endsWith('.example.com') || n === 'example.com' ? n : `${n}.example.com`);
  const provider = {
    getProviderId: () => providerId,
    getProviderName: () => 'cf',
    getRecordsFromCache: async () => [],
    findRecordInCache: () => undefined,
    createRecord: async (r: { type: string; name: string; content: string }) => ({ id: uuid(), type: r.type, name: full(r.name.toLowerCase()), content: r.content, ttl: 1, proxied: false }),
  };
  const { container, ServiceTokens } = await import('../../../src/core/ServiceContainer.js');
  container.registerInstance(ServiceTokens.DNS_MANAGER, {
    getProvider: (id: string) => (id === providerId ? provider : undefined),
    getDefaultProvider: () => provider,
  } as never);
});
afterAll(async () => { await ctx?.cleanup(); });

const preservedList = async () =>
  ((await request(ctx.app).get('/api/v1/preserved-hostnames').set(auth())).body.data as Array<{ hostname: string }>).map((p) => p.hostname).sort();

describe('POST /preserved-hostnames', () => {
  it('refuses "*", "@" and names without a dot, saying why', async () => {
    for (const [hostname, msg] of [['*', /bare "\*" matches nothing/], ['@', /zone name itself/], ['www', /not a full name/]] as const) {
      const res = await request(ctx.app).post('/api/v1/preserved-hostnames').set(auth()).send({ hostname });
      expect(res.status).toBe(400);
      expect(res.body.error.message).toMatch(msg);
    }
  });
  it('accepts a single-label name when a record has exactly that name (Pi-hole, AdGuard)', async () => {
    const { getDatabase } = await import('../../../src/database/connection.js');
    const { dnsRecords } = await import('../../../src/database/schema/index.js');
    const now = new Date();
    await getDatabase().insert(dnsRecords).values({ id: uuid(), providerId, type: 'A', name: 'nas', content: '192.168.1.5', source: 'traefik', createdAt: now, updatedAt: now });
    const res = await request(ctx.app).post('/api/v1/preserved-hostnames').set(auth()).send({ hostname: 'NAS' });
    expect(res.status).toBe(201);
    expect(res.body.warning).toBeUndefined();
    expect(await preservedList()).toContain('nas');
    await request(ctx.app).delete(`/api/v1/preserved-hostnames/${res.body.data.id}`).set(auth());
  });

  it('accepts a name outside every configured zone, with a warning', async () => {
    const res = await request(ctx.app).post('/api/v1/preserved-hostnames').set(auth()).send({ hostname: 'app.home' });
    expect(res.status).toBe(201);
    expect(res.body.warning).toMatch(/not under any configured zone \(example\.com\)/);
    await request(ctx.app).delete(`/api/v1/preserved-hostnames/${res.body.data.id}`).set(auth());
  });

  it('accepts full names and *.domain patterns', async () => {
    expect((await request(ctx.app).post('/api/v1/preserved-hostnames').set(auth()).send({ hostname: 'Keep.Example.com.' })).status).toBe(201);
    expect((await request(ctx.app).post('/api/v1/preserved-hostnames').set(auth()).send({ hostname: '*.admin.example.com' })).status).toBe(201);
    expect(await preservedList()).toEqual(['*.admin.example.com', 'keep.example.com']);
  });
});

describe('creating a record with preserve ticked', () => {
  it('stores the full name, "@" as the zone apex', async () => {
    expect((await request(ctx.app).post('/api/v1/dns/records').set(auth()).send({ type: 'A', name: 'app', content: '192.0.2.1', preserved: true })).status).toBe(201);
    expect((await request(ctx.app).post('/api/v1/dns/records').set(auth()).send({ type: 'TXT', name: '@', content: 'v=spf1 -all', preserved: true })).status).toBe(201);
    const list = await preservedList();
    expect(list).toContain('app.example.com');
    expect(list).toContain('example.com');
    expect(list).not.toContain('app');
    expect(list).not.toContain('@');
  });

  it('keeps a relative name exactly as a provider stores it, with no wildcard note', async () => {
    providerKeepsRelative = true;
    try {
      const res = await request(ctx.app).post('/api/v1/dns/records').set(auth()).send({ type: 'A', name: 'printer', content: '192.168.1.7', preserved: true });
      expect(res.status).toBe(201);
      expect(res.body.message).toBeUndefined();
      expect(await preservedList()).toContain('printer');
    } finally {
      providerKeepsRelative = false;
    }
  });

  it('stores nothing for a wildcard record and says it is already protected', async () => {
    const before = await preservedList();
    const res = await request(ctx.app).post('/api/v1/dns/records').set(auth()).send({ type: 'CNAME', name: '*', content: 'example.com', preserved: true });
    expect(res.status).toBe(201);
    expect(res.body.message).toMatch(/wildcard record made by hand is never changed or removed/);
    expect(await preservedList()).toEqual(before);
  });

  it('multi-provider create does the same: full names, never "*" or "*.zone"', async () => {
    const res = await request(ctx.app).post('/api/v1/dns/records/multi-create').set(auth()).send({
      baseHostname: '*', type: 'CNAME', content: 'example.com', preserved: true, providers: [{ providerId }],
    });
    expect(res.status).toBe(201);
    expect(res.body.message).toMatch(/wildcard record made by hand/);
    const list = await preservedList();
    expect(list).not.toContain('*');
    expect(list).not.toContain('*.example.com');
    const res2 = await request(ctx.app).post('/api/v1/dns/records/multi-create').set(auth()).send({
      baseHostname: 'nas', type: 'A', content: '192.0.2.9', preserved: true, providers: [{ providerId }],
    });
    expect(res2.status).toBe(201);
    expect(await preservedList()).toContain('nas.example.com');
    expect(await preservedList()).not.toContain('nas');
  });
});
