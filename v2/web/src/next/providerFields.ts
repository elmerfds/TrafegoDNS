/** Provider types, their credential forms and the sentences the Providers screen shows. */
import type { Provider, ProviderType } from '../api/providers';

export interface CredentialField {
  key: string;
  label: string;
  secret?: boolean;
  required?: boolean;
  placeholder?: string;
  hint?: string;
}

export interface TypeMeta {
  type: ProviderType;
  name: string;
  mono: string;
  description: string;
  fields: CredentialField[];
}

export const PROVIDER_TYPES: TypeMeta[] = [
  { type: 'cloudflare', name: 'Cloudflare', mono: 'CF', description: 'Public DNS with proxying and tunnels.', fields: [
    { key: 'apiToken', label: 'API token', secret: true, required: true, hint: 'Create a token with the DNS edit permission under My profile, API tokens.' },
    { key: 'zoneName', label: 'Zone name', required: true, placeholder: 'example.com', hint: 'The domain Cloudflare manages.' },
    { key: 'zoneId', label: 'Zone ID', hint: 'Optional. Shown on the domain overview page.' },
    { key: 'accountId', label: 'Account ID', hint: 'Optional. Needed for Cloudflare Tunnels.' },
  ] },
  { type: 'digitalocean', name: 'DigitalOcean', mono: 'DO', description: 'Public DNS for your DigitalOcean domains.', fields: [
    { key: 'apiToken', label: 'API token', secret: true, required: true, hint: 'Generate one under API, Tokens in the DigitalOcean console.' },
    { key: 'domain', label: 'Domain', required: true, placeholder: 'example.com' },
  ] },
  { type: 'route53', name: 'AWS Route 53', mono: 'R53', description: 'Public DNS in Route 53 hosted zones.', fields: [
    { key: 'accessKeyId', label: 'Access key ID', required: true, hint: 'An IAM user with Route 53 permissions.' },
    { key: 'secretAccessKey', label: 'Secret access key', secret: true, required: true },
    { key: 'zoneName', label: 'Zone name', required: true, placeholder: 'example.com' },
    { key: 'hostedZoneId', label: 'Hosted zone ID', hint: 'Optional. Found from the zone name when left empty.' },
    { key: 'region', label: 'Region', placeholder: 'us-east-1' },
  ] },
  { type: 'technitium', name: 'Technitium DNS', mono: 'TD', description: 'Your own authoritative DNS server.', fields: [
    { key: 'url', label: 'Server URL', required: true, placeholder: 'http://technitium:5380' },
    { key: 'zone', label: 'Zone', required: true, placeholder: 'example.com' },
    { key: 'apiToken', label: 'API token', secret: true, required: true, hint: 'Created in the Technitium admin panel under Administration.' },
  ] },
  { type: 'rfc2136', name: 'RFC 2136', mono: '2136', description: 'Dynamic updates for BIND, PowerDNS, Knot and others.', fields: [
    { key: 'server', label: 'DNS server', required: true, placeholder: '192.168.1.1 or ns1.example.com', hint: 'Address of your authoritative server.' },
    { key: 'port', label: 'Port', placeholder: '53' },
    { key: 'zone', label: 'Zone', required: true, placeholder: 'example.com' },
    { key: 'keyName', label: 'TSIG key name', placeholder: 'tsig-key' },
    { key: 'keyAlgorithm', label: 'TSIG algorithm', placeholder: 'hmac-sha256', hint: 'hmac-sha256, hmac-sha512, hmac-sha1 or hmac-md5.' },
    { key: 'keySecret', label: 'TSIG secret', secret: true, hint: 'Base64 encoded. Create one with tsig-keygen.' },
  ] },
  { type: 'adguard', name: 'AdGuard Home', mono: 'AG', description: 'Local DNS with ad blocking.', fields: [
    { key: 'url', label: 'Server URL', required: true, placeholder: 'http://adguard:80' },
    { key: 'username', label: 'Username', required: true, placeholder: 'admin' },
    { key: 'password', label: 'Password', secret: true, required: true },
    { key: 'domain', label: 'Domain filter', placeholder: 'example.com', hint: 'Optional. Only manage records in this domain.' },
  ] },
  { type: 'pihole', name: 'Pi-hole', mono: 'PH', description: 'Local DNS for the whole network.', fields: [
    { key: 'url', label: 'Server URL', required: true, placeholder: 'http://pihole:80' },
    { key: 'password', label: 'Web password', secret: true, required: true },
    { key: 'domain', label: 'Domain filter', placeholder: 'example.com', hint: 'Optional. Only manage records in this domain.' },
  ] },
];

export const RECORD_TYPES = ['A', 'AAAA', 'CNAME', 'MX', 'TXT', 'SRV', 'CAA', 'NS'];

export function typeMeta(type: string): TypeMeta | undefined {
  return PROVIDER_TYPES.find((t) => t.type === type);
}

export function typeName(type: string): string {
  return typeMeta(type)?.name ?? type;
}

export function typeMono(type: string): string {
  return typeMeta(type)?.mono ?? type.slice(0, 2).toUpperCase();
}

/** The server masks stored secrets as bullets plus the last characters. */
export function isMasked(value: string | undefined): boolean {
  return !!value && value.startsWith('••••');
}

/** What a field starts as when editing: plain values come back, secrets stay empty. */
export function initialCredentials(fields: CredentialField[], stored: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of fields) {
    const v = stored?.[f.key];
    out[f.key] = v && !isMasked(v) && !f.secret ? v : '';
  }
  return out;
}

/** Only fields the person changed are sent; empty means keep what is stored. */
export function changedCredentials(initial: Record<string, string>, edited: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(edited)) {
    const t = v.trim();
    if (t !== '' && t !== (initial[k] ?? '')) out[k] = t;
  }
  return out;
}

/** First required field left empty, as a sentence; null when the form is complete. */
export function missingField(fields: CredentialField[], values: Record<string, string>, stored?: Record<string, string>): string | null {
  for (const f of fields) {
    if (f.required && !values[f.key]?.trim() && !stored?.[f.key]) return `${f.label} is required.`;
  }
  return null;
}

export function credentialsForCreate(type: ProviderType, values: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(values)) if (v.trim() !== '') out[k] = v.trim();
  if (type === 'technitium') out.authMethod = 'token';
  return out;
}

export type PublicChoice = 'type' | 'public' | 'local';

export function publicChoice(override: boolean | null | undefined): PublicChoice {
  return override === true ? 'public' : override === false ? 'local' : 'type';
}

export function publicValue(choice: PublicChoice): boolean | null {
  return choice === 'public' ? true : choice === 'local' ? false : null;
}

export function publicLabel(p: Pick<Provider, 'publicDns' | 'publicDnsOverride'>): string {
  const base = p.publicDns ? 'Public DNS' : 'Local only';
  return p.publicDnsOverride === true || p.publicDnsOverride === false ? `${base}, set by you` : base;
}

export interface Defaults { recordType?: string; content?: string; ttl?: number; proxied?: boolean; publicIp?: string; publicIpv6?: string }

export function defaultsOf(settings: Record<string, unknown> | undefined): Defaults {
  const d = settings?.defaults;
  return d && typeof d === 'object' ? (d as Defaults) : {};
}

/** Rows for "New records look like this". Empty when the provider follows the global defaults. */
export function defaultsRows(d: Defaults): Array<[string, string]> {
  const rows: Array<[string, string]> = [];
  if (d.recordType) rows.push(['Type', d.recordType]);
  if (d.content) rows.push(['Content', d.content]);
  if (d.ttl) rows.push(['TTL', `${d.ttl} seconds`]);
  if (d.proxied) rows.push(['Proxy', 'On']);
  if (d.publicIp) rows.push(['Public IPv4', d.publicIp]);
  if (d.publicIpv6) rows.push(['Public IPv6', d.publicIpv6]);
  return rows;
}

/** Writes new defaults into settings, dropping empty values and the whole key when nothing is left. */
export function withDefault(settings: Record<string, unknown>, key: keyof Defaults, value: string | number | boolean | undefined): Record<string, unknown> {
  const next: Record<string, unknown> = { ...defaultsOf(settings) };
  if (value === undefined || value === '' || value === false) delete next[key]; else next[key] = value;
  const out = { ...settings };
  if (Object.keys(next).length > 0) out.defaults = next; else delete out.defaults;
  return out;
}

/** One plain sentence on what this provider does for the person. */
export function providerSentence(p: Pick<Provider, 'name' | 'type' | 'enabled' | 'isDefault' | 'publicDns'>): string {
  if (!p.enabled) return `Turned off. Nothing is written to ${p.name} and the records already there are left as they are.`;
  const where = p.publicDns ? 'Public DNS.' : 'Answers on your network only, so public checks skip it.';
  return p.isDefault
    ? `The default provider. Names that no rule claims are written here. ${where}`
    : `Receives the names that rules send to it. ${where}`;
}

export function summaryLine(list: Provider[]): string {
  if (list.length === 0) return 'No providers yet.';
  const on = list.filter((p) => p.enabled).length;
  const def = list.find((p) => p.isDefault);
  return `${on} of ${list.length} ${list.length === 1 ? 'is' : 'are'} on.${def ? ` Names no rule claims go to the default, ${def.name}.` : ' No default is set.'}`;
}

export function discoverSentence(r: { imported: number; totalAtProvider: number; skipped: number; managed: number; unmanaged: number }): string {
  const found = r.imported === 0 ? 'No new records found.' : `${r.imported} new ${r.imported === 1 ? 'record' : 'records'} added.`;
  return `${found} ${r.totalAtProvider} at the provider: ${r.managed} written by TrafegoDNS and ${r.unmanaged} that were there before. Records that were there before are never removed by cleanup.`;
}
