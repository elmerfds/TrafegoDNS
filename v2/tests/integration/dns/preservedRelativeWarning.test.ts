import { describe, it, expect, afterEach } from 'vitest';
import { createDnsHarness, type DnsHarness } from '../../helpers/dnsManagerHarness.js';
import { explainHostname } from '../../../src/services/HostnameExplainer.js';
import { preservedHostnames } from '../../../src/database/schema/index.js';

let h: DnsHarness | undefined;
afterEach(async () => { await h?.cleanup(); h = undefined; });

describe('explain: preserved entry that is not a full name', () => {
  it('warns that it protects nothing and names the full name to use', async () => {
    h = await createDnsHarness({ providers: [{ id: 'cf', zone: 'example.com' }] });
    await h.sync(['nas.example.com'], { 'nas.example.com': { 'dns.providers': 'all' } });
    const now = new Date();
    await h.db.insert(preservedHostnames).values({ id: 'p1', hostname: 'nas', createdAt: now, updatedAt: now });
    const e = await explainHostname('nas.example.com', h.manager.getLastSyncTrace(), h.manager.getAllProviders());
    expect(e.warnings.join(' ')).toMatch(/The preserved entry "nas" is not a full name, so it does not protect nas\.example\.com\. Preserve "nas\.example\.com" instead/);
    expect(e.preservedBy ?? null).toBeNull();
  });
});
