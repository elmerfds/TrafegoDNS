/** Pure helpers for the API reference screen: filtering, who can call, key scope, examples. */
import type { Endpoint, EndpointGroup } from './apiEndpoints';

export type Method = Endpoint['method'];
export interface Entry { key: string; group: EndpointGroup; endpoint: Endpoint; fullPath: string }

export function fullPath(group: EndpointGroup, e: Endpoint): string {
  // A group at "/" mounts its list at the base path without a trailing slash
  return e.path === '/' ? group.basePath : `${group.basePath}${e.path}`;
}

export function entries(groups: EndpointGroup[]): Entry[] {
  return groups.flatMap((g) => g.endpoints.map((e) => {
    const p = fullPath(g, e);
    return { key: `${e.method} ${p}`, group: g, endpoint: e, fullPath: p };
  }));
}

/** Search matches method, path, description and group name; every word must match. */
export function filterEntries(all: Entry[], query: string, method: Method | 'all'): Entry[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return all.filter((x) => {
    if (method !== 'all' && x.endpoint.method !== method) return false;
    const hay = `${x.endpoint.method} ${x.fullPath} ${x.endpoint.description} ${x.group.name}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

export function whoCanCall(e: Endpoint): string {
  if (e.auth === 'none') return 'Anyone, no sign-in needed';
  if (e.permission === 'admin') return 'Admins only';
  if (e.permission === 'write') return 'Users and admins; read-only users cannot';
  return 'Anyone signed in';
}

/** Which key scope or permission opens this endpoint. Mirrors requirePermission in the server routes. */
export function keyAccess(group: EndpointGroup, e: Endpoint): string {
  if (e.auth === 'none') return 'No key needed';
  if (e.permission === 'admin') return 'Keys cannot reach admin endpoints with read or write; only an admin key with full access';
  const rw = e.method === 'GET' ? 'read' : 'write';
  const p = e.path;
  const sync = 'write or sync:write';
  const map: Record<string, string> = {
    Hostnames: e.method === 'POST' ? sync : 'read or hostnames:read',
    'Excluded Hostnames': `${rw} or exclusions:${rw}`,
    'Preserved Hostnames': `${rw} or preserved:${rw}`,
    'Hostname Overrides': `${rw} or overrides:${rw}`,
    Webhooks: `${rw} or webhooks:${rw}`,
  };
  if (map[group.name]) return map[group.name]!;
  if (group.name === 'DNS Records') {
    if (p === '/records/sync') return sync;
    if (e.method === 'GET' && (p === '/records' || p === '/records/:id')) return 'read or records:read';
  }
  if (group.name === 'Providers' && e.method === 'GET' && p === '/') return 'read or providers:read';
  if (e.permission === 'read' || e.permission === 'write') return e.permission;
  return 'Any key';
}

export function answers(e: Endpoint): Array<{ code: string; text: string; tone: 'ok' | 'att' | 'bad' | 'off' }> {
  const out: Array<{ code: string; text: string; tone: 'ok' | 'att' | 'bad' | 'off' }> = [
    { code: e.method === 'POST' && !/\/(test|sync|refresh|revoke-all|login|logout|multi-create|import|bulk-delete|discover|deploy|reset)/.test(e.path) ? '200 or 201' : '200', text: 'Done. The result is in data.', tone: 'ok' },
  ];
  if (e.body) out.push({ code: '400', text: 'Something in the request body is missing or not valid. The message says what.', tone: 'att' });
  if (e.auth !== 'none') out.push({ code: '401', text: 'No valid sign-in or key was sent.', tone: 'att' });
  if (e.permission === 'admin' || e.permission === 'write') out.push({ code: '403', text: 'Your role or key is not allowed to do this.', tone: 'att' });
  if (/:/.test(e.path)) out.push({ code: '404', text: 'Nothing has that name or id.', tone: 'off' });
  return out;
}

const SAMPLE: Record<string, string> = {
  ':id': 'ID', ':hostname': 'app.example.com', ':key': 'KEY', ':type': 'cloudflare',
};

export function examplePath(p: string): string {
  return p.replace(/:[a-z]+/gi, (m) => SAMPLE[m] ?? m.slice(1).toUpperCase());
}

function sampleValue(type: string): unknown {
  const t = type.replace(/\?$/, '');
  if (t.startsWith('string[]')) return ['string'];
  if (t.startsWith('number')) return 0;
  if (t.startsWith('boolean')) return true;
  return 'string';
}

/** Required body fields (those not marked with ?) as an example JSON object. */
export function exampleBody(e: Endpoint): string | null {
  if (!e.body) return null;
  const o: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(e.body)) {
    if (/\?/.test(k) || /\?(\s|$)/.test(v) || v.startsWith('{')) continue;
    o[k] = sampleValue(v);
  }
  return JSON.stringify(o, null, 2);
}

export function curlExample(x: Entry, origin: string): string {
  const e = x.endpoint;
  const lines = ['curl'];
  if (e.method !== 'GET') lines[0] += ` -X ${e.method}`;
  if (e.auth !== 'none') lines.push(`-H 'X-API-Key: YOUR_KEY'`);
  const body = exampleBody(e);
  if (body) lines.push(`-H 'Content-Type: application/json'`, `-d '${body.replace(/\n\s*/g, ' ')}'`);
  lines.push(`'${origin}${examplePath(x.fullPath)}'`);
  return `${lines[0]} \\\n  ${lines.slice(1).join(' \\\n  ')}`;
}

export interface BodyField { name: string; type: string; optional: boolean }
export function bodyFields(e: Endpoint): BodyField[] {
  return Object.entries(e.body ?? {}).map(([k, v]) => ({
    name: k.replace(/\?$/, ''), type: v.replace(/\?$/, ''), optional: k.endsWith('?') || /\?(\s|$)/.test(v),
  }));
}
