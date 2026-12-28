/**
 * The preserved-name clean-up as DNSManager runs it at start: zones come from every provider on
 * file, and nothing is rewritten when an enabled provider failed to load.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { eq } from 'drizzle-orm';
import { createDnsHarness, type DnsHarness } from '../../helpers/dnsManagerHarness.js';
import { dnsRecords, preservedHostnames, providers } from '../../../src/database/schema/index.js';
import { encryptCredentials } from '../../../src/utils/credentialCrypto.js';

let h: DnsHarness | undefined;
afterEach(async () => { await h?.cleanup(); h = undefined; });

async function setup() {
  h = await createDnsHarness({ providers: [{ id: 'cf', zone: 'a.example.com' }, { id: 'tech', zone: 'b.example.net' }] });
  await h.db.update(providers).set({ type: 'cloudflare', credentials: encryptCredentials({ zoneName: 'a.example.com' }) }).where(eq(providers.id, 'cf'));
  await h.db.update(providers).set({ type: 'technitium', credentials: encryptCredentials({ zone: 'b.example.net' }) }).where(eq(providers.id, 'tech'));
  const now = new Date();
  await h.db.insert(dnsRecords).values([
    { id: 'r1', providerId: 'cf', type: 'A', name: 'www.a.example.com', content: '192.0.2.1', source: 'traefik', createdAt: now, updatedAt: now },
    { id: 'r2', providerId: 'tech', type: 'A', name: 'www.b.example.net', content: '192.0.2.2', source: 'traefik', createdAt: now, updatedAt: now },
    { id: 'r3', providerId: 'cf', type: 'A', name: 'mail.a.example.com', content: '192.0.2.3', source: 'traefik', createdAt: now, updatedAt: now },
  ]);
  await h.db.insert(preservedHostnames).values([
    { id: 'p1', hostname: 'www', createdAt: now, updatedAt: now },
    { id: 'p2', hostname: 'mail', createdAt: now, updatedAt: now },
    { id: 'p3', hostname: '*', createdAt: now, updatedAt: now },
  ]);
}
const preserved = async () => (await h!.db.select().from(preservedHostnames)).map((p) => p.hostname).sort();
const instances = () => (h!.manager as unknown as { providerInstances: Map<string, unknown> }).providerInstances;

describe('preserved-name clean-up at start', () => {
  it('with Technitium enabled but failed to load: rewrites nothing, only removes "*"', async () => {
    await setup();
    instances().delete('tech'); // enabled in the table, not loaded
    await h!.manager.cleanUpPreservedNames();
    expect(await preserved()).toEqual(['mail', 'www']);
    // Next start with everything loaded: "www" is ambiguous (both zones), "mail" is not
    instances().set('tech', {});
    await h!.manager.cleanUpPreservedNames();
    expect(await preserved()).toEqual(['mail.a.example.com', 'www']);
  });

  it('a disabled provider that still has records counts: "www" stays ambiguous', async () => {
    await setup();
    await h!.db.update(providers).set({ enabled: false }).where(eq(providers.id, 'tech'));
    instances().delete('tech'); // disabled, so not loaded, and that is not a failure
    await h!.manager.cleanUpPreservedNames();
    expect(await preserved()).toEqual(['mail.a.example.com', 'www']);
  });

  it('a provider without a fixed zone (Pi-hole, no domain) with a matching record makes the entry ambiguous', async () => {
    await setup();
    await h!.db.update(providers).set({ type: 'pihole', credentials: encryptCredentials({ url: 'http://pihole.example.com' }) }).where(eq(providers.id, 'tech'));
    await h!.db.update(dnsRecords).set({ name: 'mail.lan' }).where(eq(dnsRecords.id, 'r2'));
    await h!.manager.cleanUpPreservedNames();
    // "www": only www.a.example.com in a fixed zone -> rewritten; "mail": the Pi-hole has mail.lan -> left
    expect(await preserved()).toEqual(['mail', 'www.a.example.com']);
  });
});
