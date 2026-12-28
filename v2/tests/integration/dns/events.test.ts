/**
 * Event payloads for webhooks: record reason and source, drift updates, per-provider sync
 * completion, and hostname decision changes.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { createDnsHarness, type DnsHarness } from '../../helpers/dnsManagerHarness.js';
import { eventBus, EventTypes, type EventType } from '../../../src/core/EventBus.js';

let h: DnsHarness | undefined;
const unsubs: Array<() => void> = [];
afterEach(async () => {
  unsubs.splice(0).forEach((u) => u());
  await h?.cleanup();
  h = undefined;
});

function capture(type: EventType): Array<Record<string, unknown>> {
  const seen: Array<Record<string, unknown>> = [];
  unsubs.push(eventBus.subscribe(type, (d) => { seen.push(d as Record<string, unknown>); }));
  return seen;
}
// EventBus handlers run asynchronously
const settle = () => new Promise((r) => setTimeout(r, 20));

describe('record events', () => {
  it('created carries reason and the Traefik router', async () => {
    h = await createDnsHarness();
    const created = capture(EventTypes.DNS_RECORD_CREATED);
    await h.manager.processHostnames(['app.example.com'], {}, { 'app.example.com': [{ kind: 'traefik', router: 'app@docker' }] });
    await settle();
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ providerId: 'p1', reason: 'created', source: { kind: 'traefik', router: 'app@docker' } });
  });

  it('a drifted record is updated and published as updated with reason drift', async () => {
    h = await createDnsHarness();
    await h.sync(['app.example.com']);
    const updated = capture(EventTypes.DNS_RECORD_UPDATED);
    for (const r of h.providers[0]!.remote.values()) r.content = '198.51.100.9';
    await h.providers[0]!.refreshRecordCache();
    await h.sync(['app.example.com']);
    await settle();
    expect(updated).toHaveLength(1);
    expect(updated[0]).toMatchObject({ providerId: 'p1', reason: 'drift', record: { name: 'app.example.com', content: '192.0.2.1' } });
  });

  it('a label change is published as updated with reason config_changed', async () => {
    h = await createDnsHarness();
    await h.sync(['app.example.com'], { 'app.example.com': { 'dns.content': '192.0.2.10' } });
    const updated = capture(EventTypes.DNS_RECORD_UPDATED);
    await h.sync(['app.example.com'], { 'app.example.com': { 'dns.content': '192.0.2.20' } });
    await settle();
    expect(updated).toHaveLength(1);
    expect(updated[0]).toMatchObject({ reason: 'config_changed', record: { content: '192.0.2.20' } });
  });

  it('config_changed is recognised whatever the case of the stored name', async () => {
    h = await createDnsHarness();
    await h.sync(['app.example.com'], { 'app.example.com': { 'dns.content': '192.0.2.10' } });
    const { getDatabase } = await import('../../../src/database/connection.js');
    const { dnsRecords } = await import('../../../src/database/schema/index.js');
    await getDatabase().update(dnsRecords).set({ name: 'App.Example.com' });
    const updated = capture(EventTypes.DNS_RECORD_UPDATED);
    await h.sync(['app.example.com'], { 'app.example.com': { 'dns.content': '192.0.2.20' } });
    await settle();
    expect(updated[0]).toMatchObject({ reason: 'config_changed' });
  });

  it('orphaned and deleted carry their reasons', async () => {
    h = await createDnsHarness();
    await h.setSetting('cleanup_orphaned', 'true');
    await h.setSetting('cleanup_grace_period', '0');
    const orphaned = capture(EventTypes.DNS_RECORD_ORPHANED);
    const deleted = capture(EventTypes.DNS_RECORD_DELETED);
    await h.sync(['old.example.com', 'app.example.com']);
    await h.sync(['app.example.com']);
    await h.sync(['app.example.com']);
    await settle();
    expect(orphaned[0]).toMatchObject({ providerId: 'p1', reason: 'hostname_gone', source: { kind: 'traefik' } });
    expect(deleted[0]).toMatchObject({ providerId: 'p1', reason: 'orphan_cleanup' });
  });

  it('sync completed is published per provider with counts, only when something changed', async () => {
    h = await createDnsHarness({ providers: [{ id: 'p1' }, { id: 'p2' }] });
    const done = capture(EventTypes.DNS_SYNC_COMPLETED);
    await h.sync(['a.example.com', 'b.example.com']);
    await settle();
    expect(done.map((d) => d.providerId).sort()).toEqual(['p1', 'p2']);
    expect(done[0]).toMatchObject({ recordsProcessed: 2, recordsCreated: 2, recordsUpdated: 0, errors: [] });
    done.length = 0;
    await h.sync(['a.example.com', 'b.example.com']);
    await settle();
    expect(done).toEqual([]); // nothing changed: no event
  });
});

it('a record that keeps failing sends sync completed once, and again when it recovers', async () => {
  h = await createDnsHarness();
  const done = capture(EventTypes.DNS_SYNC_COMPLETED);
  const fake = h.providers[0]!;
  const original = fake.createRecord.bind(fake);
  let failing = true;
  fake.createRecord = async (input) => {
    if (failing) throw new Error('zone is read-only');
    return original(input);
  };
  await h.sync(['app.example.com']);
  await h.sync(['app.example.com']);
  await settle();
  expect(done).toHaveLength(1);
  expect((done[0]!.errors as string[])[0]).toContain('zone is read-only');
  failing = false;
  await h.sync(['app.example.com']);
  await settle();
  expect(done).toHaveLength(2);
  expect(done[1]).toMatchObject({ recordsCreated: 1, errors: [] });
});

describe('hostname decision events', () => {
  it('nothing on the first sync, then one event per changed name', async () => {
    h = await createDnsHarness();
    const changed = capture(EventTypes.HOSTNAME_DECISION_CHANGED);
    const excluded = capture(EventTypes.HOSTNAME_EXCLUDED);
    await h.sync(['a.example.com', 'b.example.com', 'c.example.com']);
    await settle();
    expect(changed).toEqual([]);

    await h.setExclusions('a.example.com');
    await h.sync(['a.example.com', 'b.example.com', 'd.example.com']);
    await settle();
    const byName = Object.fromEntries(changed.map((c) => [c.hostname, c]));
    expect(Object.keys(byName).sort()).toEqual(['a.example.com', 'c.example.com', 'd.example.com']);
    expect(byName['a.example.com']).toMatchObject({ previous: 'published', decision: 'excluded', pattern: 'a.example.com' });
    expect(byName['c.example.com']).toMatchObject({ previous: 'published', decision: 'not_seen', targets: [] });
    expect(byName['d.example.com']).toMatchObject({ previous: 'not_seen', decision: 'published' });
    expect((byName['d.example.com']!.targets as unknown[])).toEqual([{ providerId: 'p1', fqdn: 'd.example.com', decision: 'publish' }]);
    expect(excluded).toHaveLength(1);
    expect(excluded[0]).toMatchObject({ hostname: 'a.example.com', pattern: 'a.example.com' });

    changed.length = 0;
    await h.sync(['a.example.com', 'b.example.com', 'd.example.com']);
    await settle();
    expect(changed).toEqual([]);
  });
});
