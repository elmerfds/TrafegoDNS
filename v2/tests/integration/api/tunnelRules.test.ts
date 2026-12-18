/**
 * Manual tunnel routes honour provider rules: a route the rules forbid is refused with 409.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { createTestApp, login, type TestContext } from '../../helpers/testApp.js';

let ctx: TestContext;
let token: string;
const added: string[] = [];
const auth = () => ({ Authorization: `Bearer ${token}` });

beforeAll(async () => {
  ctx = await createTestApp();
  const { container, ServiceTokens } = await import('../../../src/core/ServiceContainer.js');
  container.registerInstance(ServiceTokens.DNS_MANAGER, {
    tunnelRuleBlocking: async (name: string) => (name.endsWith('home.example.com') ? '*.home.example.com' : undefined),
  });
  container.registerInstance(ServiceTokens.TUNNEL_MANAGER, {
    isTunnelSupportAvailable: () => true,
    getTunnel: async (id: string) => ({ id, name: 'home' }),
    addIngressRule: async (_id: string, rule: { hostname: string }) => {
      added.push(rule.hostname);
      return { id: 'r1', ...rule };
    },
    removeIngressRule: async () => {},
    deployRouteConfig: async (_id: string, cfg: { routes: Array<{ hostname: string }> }) => {
      added.push(...cfg.routes.map((r) => r.hostname));
    },
    getIngressRules: async () => [],
  });
  token = (await login(ctx.app)).token;
});
afterAll(async () => { await ctx?.cleanup(); });

describe('manual tunnel routes and provider rules', () => {
  it('refuses a route a rule forbids, naming the rule', async () => {
    const res = await request(ctx.app).post('/api/v1/tunnels/t1/ingress').set(auth())
      .send({ hostname: 'nas.home.example.com', service: 'http://nas:80' });
    expect(res.status).toBe(409);
    expect(JSON.stringify(res.body)).toContain('*.home.example.com');
    const upd = await request(ctx.app).put('/api/v1/tunnels/t1/ingress/old.example.com').set(auth())
      .send({ hostname: 'nas.home.example.com', service: 'http://nas:80' });
    expect(upd.status).toBe(409);
    const deploy = await request(ctx.app).put('/api/v1/tunnels/t1/config').set(auth())
      .send({ ingress: [{ hostname: 'app.example.com', service: 'http://app:80' }, { hostname: 'nas.home.example.com', service: 'http://nas:80' }] });
    expect(deploy.status).toBe(409);
    expect(added).toEqual([]);
  });

  it('allows other routes', async () => {
    const res = await request(ctx.app).post('/api/v1/tunnels/t1/ingress').set(auth())
      .send({ hostname: 'app.example.com', service: 'http://app:80' });
    expect(res.status).toBe(201);
    expect(added).toEqual(['app.example.com']);
  });
});
