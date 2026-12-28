/**
 * Excluded hostnames: never created, updated or deleted by TrafegoDNS, from any source.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { createDnsHarness, type DnsHarness } from '../../helpers/dnsManagerHarness.js';

let h: DnsHarness | undefined;
afterEach(async () => {
  await h?.cleanup();
  h = undefined;
  delete process.env.EXCLUDED_HOSTNAMES;
});

const remote = (i = 0) => [...h!.providers[i]!.remote.values()];
const remoteNames = (i = 0) => remote(i).map((r) => r.name).sort();

async function setup(excluded: string) {
  h = await createDnsHarness();
  await h.setSetting('cleanup_orphaned', 'true');
  await h.setSetting('cleanup_grace_period', '0');
  await h.setExclusions(excluded);
  return h;
}

describe('excluded hostnames', () => {
  it('Traefik routers (file provider, no labels): excluded names are never created', async () => {
    await setup('*.home.example.com');
    await h!.sync(['app.example.com', 'grafana.home.example.com', 'a.b.home.example.com']);
    expect(remoteNames()).toEqual(['app.example.com']);
    expect((await h!.tracked()).map((r) => r.name)).toEqual(['app.example.com']);
  });

  it('Docker labels: excluded names are skipped even when labels ask to manage them', async () => {
    await setup('grafana.example.com');
    await h!.sync(['grafana.example.com', 'app.example.com'], {
      'grafana.example.com': { 'dns.manage': 'true', 'dns.type': 'A', 'dns.content': '192.0.2.50' },
    });
    expect(remoteNames()).toEqual(['app.example.com']);
  });

  it('short names are excluded once expanded to the provider zone', async () => {
    await setup('nas.example.com');
    await h!.sync(['nas', 'app.example.com']);
    expect(remoteNames()).toEqual(['app.example.com']);
  });

  it('the wildcard apex itself is still managed', async () => {
    await setup('*.home.example.com');
    await h!.sync(['home.example.com']);
    expect(remoteNames()).toEqual(['home.example.com']);
  });

  it('existing records are not updated once excluded', async () => {
    await setup('');
    await h!.sync(['app.example.com', 'grafana.example.com']);
    const before = remote().find((r) => r.name === 'grafana.example.com')!;
    await h!.setExclusions('grafana.example.com');
    await h!.sync(['app.example.com', 'grafana.example.com'], {
      'grafana.example.com': { 'dns.type': 'A', 'dns.content': '192.0.2.99' },
    });
    expect(remote().find((r) => r.name === 'grafana.example.com')!.content).toBe(before.content);
  });

  it('orphan cleanup leaves TrafegoDNS-created records alone once they are excluded', async () => {
    await setup('');
    await h!.sync(['app.example.com', 'grafana.home.example.com']);
    await h!.setExclusions('*.home.example.com');
    await h!.sync(['app.example.com']);
    await h!.sync(['app.example.com']); // grace period (0) elapsed
    expect(remoteNames()).toEqual(['app.example.com', 'grafana.home.example.com']);
    const row = (await h!.tracked()).find((r) => r.name === 'grafana.home.example.com')!;
    expect(row).toMatchObject({ managed: true, orphanedAt: null });
  });

  it('orphan cleanup leaves hand-made matching records alone', async () => {
    await setup('*.home.example.com');
    h!.providers[0]!.seed({ type: 'A', name: 'nas.home.example.com', content: '198.51.100.7', ttl: 1 });
    await h!.sync(['app.example.com', 'nas.home.example.com']);
    await h!.sync(['app.example.com']);
    await h!.sync(['app.example.com']);
    const nas = remote().find((r) => r.name === 'nas.home.example.com')!;
    expect(nas.content).toBe('198.51.100.7');
  });

  it('force re-sync does not rewrite excluded records', async () => {
    await setup('');
    await h!.sync(['grafana.example.com']);
    await h!.setExclusions('grafana.example.com');
    const res = await h!.manager.forceResyncRecords();
    expect(res.updated).toBe(0);
  });

  it('reads EXCLUDED_HOSTNAMES from the environment', async () => {
    process.env.EXCLUDED_HOSTNAMES = 'skip.example.com, *.lan.example.com';
    h = await createDnsHarness();
    await h.sync(['skip.example.com', 'x.lan.example.com', 'app.example.com']);
    expect(remoteNames()).toEqual(['app.example.com']);
  });

  it('the list and EXCLUDED_HOSTNAMES both apply', async () => {
    process.env.EXCLUDED_HOSTNAMES = 'env.example.com';
    h = await createDnsHarness();
    await h.setExclusions('list.example.com');
    await h.sync(['env.example.com', 'list.example.com', 'app.example.com']);
    expect(remoteNames()).toEqual(['app.example.com']);
  });

});
