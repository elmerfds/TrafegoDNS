import { describe, expect, it } from 'vitest';
import {
  PROVIDER_TYPES, changedCredentials, credentialsForCreate, defaultsRows, discoverSentence, initialCredentials,
  isMasked, missingField, providerSentence, publicChoice, publicLabel, publicValue, summaryLine, withDefault,
} from '../../../web/src/next/providerFields';
import type { Provider } from '../../../web/src/api/providers';

const p = (o: Partial<Provider>): Provider => ({ id: '1', name: 'cf', type: 'cloudflare', isDefault: false, enabled: true, publicDns: true, createdAt: '', updatedAt: '', ...o });

describe('provider forms', () => {
  it('covers every provider type with a required field', () => {
    expect(PROVIDER_TYPES.map((t) => t.type).sort()).toEqual(['adguard', 'cloudflare', 'digitalocean', 'pihole', 'rfc2136', 'route53', 'technitium']);
    for (const t of PROVIDER_TYPES) expect(t.fields.some((f) => f.required) || t.type === 'rfc2136').toBe(true);
  });
  it('never prefills secrets and keeps blank fields out of updates', () => {
    const cf = PROVIDER_TYPES[0]!;
    const init = initialCredentials(cf.fields, { apiToken: '••••••••a71c', zoneName: 'example.com' });
    expect(init).toEqual({ apiToken: '', zoneName: 'example.com', zoneId: '', accountId: '' });
    expect(changedCredentials(init, { ...init, apiToken: '' })).toEqual({});
    expect(changedCredentials(init, { ...init, apiToken: ' new ', zoneName: 'example.org' })).toEqual({ apiToken: 'new', zoneName: 'example.org' });
    expect(isMasked('••••x')).toBe(true);
  });
  it('asks for missing required fields unless already stored', () => {
    const cf = PROVIDER_TYPES[0]!;
    expect(missingField(cf.fields, {})).toBe('API token is required.');
    expect(missingField(cf.fields, { zoneName: 'a.com' }, { apiToken: '••••' })).toBeNull();
  });
  it('adds the technitium auth method and trims', () => {
    expect(credentialsForCreate('technitium', { url: ' http://t ', zone: '' })).toEqual({ url: 'http://t', authMethod: 'token' });
  });
  it('maps the public DNS choice both ways', () => {
    expect(publicChoice(null)).toBe('type'); expect(publicChoice(false)).toBe('local'); expect(publicChoice(true)).toBe('public');
    expect(publicValue('type')).toBeNull(); expect(publicValue('local')).toBe(false);
    expect(publicLabel({ publicDns: false, publicDnsOverride: false })).toBe('Local only, set by you');
    expect(publicLabel({ publicDns: true, publicDnsOverride: null })).toBe('Public DNS');
  });
  it('edits defaults and drops empties', () => {
    let s = withDefault({ zone: 'x' }, 'ttl', 300);
    expect(defaultsRows(s.defaults as never)).toEqual([['TTL', '300 seconds']]);
    s = withDefault(s, 'ttl', undefined);
    expect(s).toEqual({ zone: 'x' });
    expect(withDefault({}, 'proxied', false)).toEqual({});
  });
  it('writes plain sentences', () => {
    expect(providerSentence(p({ enabled: false }))).toMatch(/^Turned off/);
    expect(providerSentence(p({ isDefault: true }))).toMatch(/default/);
    expect(summaryLine([p({}), p({ id: '2', enabled: false, name: 'x' })])).toBe('1 of 2 are on. No default is set.');
    expect(summaryLine([])).toBe('No providers yet.');
    expect(discoverSentence({ imported: 1, totalAtProvider: 5, skipped: 4, managed: 3, unmanaged: 2 })).toContain('1 new record added.');
  });
});
