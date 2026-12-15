import { describe, it, expect } from 'vitest';
import { CloudflareTunnels } from '../../../src/providers/cloudflare/CloudflareTunnels.js';

describe('CloudflareTunnels.removeIngressRule', () => {
  function withIngress(ingress: Array<{ hostname?: string; path?: string; service: string }>) {
    const t = new CloudflareTunnels('cf', 'test-token', 'acct', 'example.com');
    let written: unknown = null;
    Object.assign(t as unknown as Record<string, unknown>, {
      getTunnelConfiguration: async () => ({ ingress }),
      updateTunnelConfiguration: async (_id: string, cfg: unknown) => { written = cfg; },
    });
    return { t, written: () => written as { ingress: Array<{ hostname?: string; path?: string }> } | null };
  }

  it('matches the hostname case-insensitively and leaves other paths alone', async () => {
    const { t, written } = withIngress([
      { hostname: 'App.Example.com', service: 'http://app:80' },
      { hostname: 'app.example.com', path: '/admin', service: 'http://admin:80' },
      { service: 'http_status:404' },
    ]);
    await t.removeIngressRule('abc', 'app.example.com', { path: null, service: 'http://app:80' });
    expect(written()!.ingress).toEqual([
      { hostname: 'app.example.com', path: '/admin', service: 'http://admin:80' },
      { service: 'http_status:404' },
    ]);
  });
});
