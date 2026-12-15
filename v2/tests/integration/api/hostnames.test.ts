import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { createTestApp, login, type TestContext } from '../../helpers/testApp.js';
import type { SyncTrace } from '../../../src/services/hostnameDecisions.js';

let ctx: TestContext;
let token: string;
let polls = 0;
const auth = () => ({ Authorization: `Bearer ${token}` });

const trace: SyncTrace = {
  syncedAt: new Date('2026-01-01T00:00:00Z'),
  hostnames: new Map([
    ['app.example.com', {
      hostname: 'app.example.com', decision: 'published', reason: 'r', routing: { via: 'zone' },
      targets: [{ providerId: 'none', fqdn: 'app.example.com', decision: 'publish', outcome: 'created', expected: { type: 'A', content: '192.0.2.1' } }],
      origins: [{ kind: 'traefik', router: 'app@docker' }], labels: {},
    }],
    ['x.home.example.com', {
      hostname: 'x.home.example.com', decision: 'excluded', pattern: '*.home.example.com', reason: 'r',
      routing: { via: 'none' }, targets: [], origins: [], labels: {},
    }],
  ]),
};

beforeAll(async () => {
  ctx = await createTestApp();
  const { container, ServiceTokens } = await import('../../../src/core/ServiceContainer.js');
  container.registerInstance(ServiceTokens.DNS_MANAGER, {
    getLastSyncTrace: () => trace,
    getAllProviders: () => new Map(),
    whenIdle: async () => { await new Promise((r) => setTimeout(r, 10)); },
  });
  container.registerInstance(ServiceTokens.DIRECT_MONITOR, { forcePoll: async () => { polls++; } });
  container.registerInstance(ServiceTokens.TRAEFIK_MONITOR, {
    forcePoll: async () => {
      polls++;
      // The sync the poll triggers finishes later; refresh must wait for it
      setTimeout(() => { trace.syncedAt = new Date('2026-01-02T00:00:00Z'); }, 5);
    },
  });
  token = (await login(ctx.app)).token;
});
afterAll(async () => { await ctx?.cleanup(); });

describe('GET /hostnames and /hostnames/:hostname/explain', () => {
  it('requires authentication', async () => {
    expect((await request(ctx.app).get('/api/v1/hostnames')).status).toBe(401);
    expect((await request(ctx.app).get('/api/v1/hostnames/app.example.com/explain')).status).toBe(401);
  });

  it('lists every traced hostname with meta', async () => {
    const res = await request(ctx.app).get('/api/v1/hostnames').set(auth());
    expect(res.status).toBe(200);
    expect(res.body.data.map((h: { hostname: string }) => h.hostname)).toEqual(['app.example.com', 'x.home.example.com']);
    expect(res.body.meta).toEqual({ total: 2, lastSyncAt: '2026-01-01T00:00:00.000Z' });
  });

  it('filters by decision and search', async () => {
    const byDecision = await request(ctx.app).get('/api/v1/hostnames?decision=excluded,error').set(auth());
    expect(byDecision.body.data.map((h: { hostname: string }) => h.hostname)).toEqual(['x.home.example.com']);
    const bySearch = await request(ctx.app).get('/api/v1/hostnames?search=APP').set(auth());
    expect(bySearch.body.data).toHaveLength(1);
    expect((await request(ctx.app).get('/api/v1/hostnames?decision=bogus').set(auth())).status).toBe(400);
  });

  it('explains one hostname', async () => {
    const res = await request(ctx.app).get('/api/v1/hostnames/app.example.com/explain').set(auth());
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      hostname: 'app.example.com', seen: true, decision: 'published', routing: { via: 'zone' },
      origins: [{ kind: 'traefik', router: 'app@docker' }],
    });
    expect(res.body.data.targets[0].state).toBe('missing');
  });

  it('rejects names that are not DNS names', async () => {
    for (const bad of ['*.example.com', 'bad host', 'a..b']) {
      const res = await request(ctx.app).get(`/api/v1/hostnames/${encodeURIComponent(bad)}/explain`).set(auth());
      expect(res.status).toBe(400);
    }
  });
});

describe('POST /hostnames/refresh', () => {
  it('polls and waits for the sync before answering', async () => {
    expect((await request(ctx.app).post('/api/v1/hostnames/refresh')).status).toBe(401);
    const res = await request(ctx.app).post('/api/v1/hostnames/refresh').set(auth());
    expect(res.status).toBe(200);
    expect(polls).toBe(2); // every registered monitor
    expect(res.body.data).toEqual({ lastSyncAt: '2026-01-02T00:00:00.000Z', refreshed: true });
  });
});

describe('GET /hostnames/:hostname/public', () => {
  const answering = () => ({
    setServers: () => {},
    resolveCname: async () => { throw Object.assign(new Error('nf'), { code: 'ENODATA' }); },
    resolve4: async () => [{ address: '192.0.2.1', ttl: 60 }],
    resolve6: async () => { throw Object.assign(new Error('nf'), { code: 'ENODATA' }); },
    resolveTxt: async () => { throw Object.assign(new Error('nf'), { code: 'ENODATA' }); },
  });

  it('compares public DNS with what TrafegoDNS wants', async () => {
    const { setResolverFactory } = await import('../../../src/services/PublicDnsCheck.js');
    setResolverFactory(answering);
    try {
      expect((await request(ctx.app).get('/api/v1/hostnames/app.example.com/public')).status).toBe(401);
      const res = await request(ctx.app).get('/api/v1/hostnames/app.example.com/public').set(auth());
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({ hostname: 'app.example.com', verdict: 'matches' });
      expect(res.body.data.comparisons[0].answered).toEqual(['A 192.0.2.1']);
    } finally {
      setResolverFactory(null);
    }
  });

  it('refuses names TrafegoDNS does not know', async () => {
    const res = await request(ctx.app).get('/api/v1/hostnames/random.example.org/public').set(auth());
    expect(res.status).toBe(404);
    expect((await request(ctx.app).get(`/api/v1/hostnames/${encodeURIComponent('*.example.com')}/public`).set(auth())).status).toBe(400);
  });

  it('answers 503 when the check is turned off', async () => {
    process.env.PUBLIC_DNS_RESOLVERS = 'off';
    try {
      const res = await request(ctx.app).get('/api/v1/hostnames/app.example.com/public').set(auth());
      expect(res.status).toBe(503);
      expect(res.body.error?.code ?? res.body.code).toBe('PUBLIC_CHECK_DISABLED');
    } finally {
      delete process.env.PUBLIC_DNS_RESOLVERS;
    }
  });
});
