/**
 * Public DNS check: ask public resolvers what they answer for a hostname and line that up
 * against the records TrafegoDNS wants. Answers "what does the internet actually see?".
 *
 * - Only targets at public, authoritative providers are compared (see publicDnsProviders.ts).
 *   Internal providers (split horizon) are reported as not_applicable, and a name published only
 *   to internal DNS is never sent to a public resolver.
 * - Lookups go over DNS over HTTPS by default, so a router or Pi-hole that intercepts port 53
 *   cannot change the answer. Plain DNS (UDP) is an opt-in fallback.
 * - Only names TrafegoDNS knows are checked (the caller enforces that), so the API is not an open
 *   lookup service. Results are cached briefly, concurrent requests share one lookup, and a sync
 *   that changes a name's records clears its cache entry.
 */
import { Resolver } from 'node:dns/promises';
import net from 'node:net';
import { URL } from 'node:url';
import { fetchWithTimeout } from '../utils/fetchWithTimeout.js';
import { eventBus, EventTypes } from '../core/EventBus.js';
import type { ExpectedRecord } from './hostnameDecisions.js';
import type { HostnameExplanation, ExplainedProvider } from './HostnameExplainer.js';

export const DEFAULT_DOH_RESOLVERS = ['https://cloudflare-dns.com/dns-query', 'https://dns.google/resolve'];
export const DEFAULT_UDP_RESOLVERS = ['1.1.1.1', '8.8.8.8'];
const QUERY_TIMEOUT_MS = 3000;
/** A DoH answer larger than this is refused (real answers for one name are a few KB at most). */
const MAX_DOH_BODY_BYTES = 64 * 1024;
const CACHE_TTL_MS = 30_000;
const CACHE_MAX = 500;

export type QueryType = 'A' | 'AAAA' | 'CNAME' | 'TXT';
export type Transport = 'doh' | 'udp';

/** One resolver's answer for one name and type. */
export interface TypeAnswer {
  /** ok: answered with data; nxdomain: the name does not exist; nodata: exists, nothing of this type; error: failed or timed out. */
  status: 'ok' | 'nxdomain' | 'nodata' | 'error';
  /** The CNAME the name points at, when the answer shows one. */
  cname: string | null;
  /** Values of the queried type (addresses, CNAME target, TXT strings). */
  values: Array<{ data: string; ttl: number }>;
  error?: string;
}

export type Lookup = (server: string, name: string, type: QueryType) => Promise<TypeAnswer>;

/**
 * matches         public DNS answers with what TrafegoDNS wants
 * differs         public DNS answers with something else
 * not_found       public DNS has no answer for the name
 * proxied         the record is proxied, so the answer is the provider's edge and only its presence is checked
 * cannot_check    a CNAME flattened at the zone apex, or a type that is not compared
 * mixed           resolvers disagree (usually a change still spreading)
 * unknown         every resolver failed for the types that matter
 * not_applicable  not public DNS: the target is at an internal provider, or the name is not published to public DNS
 */
export type PublicVerdict =
  | 'matches'
  | 'differs'
  | 'not_found'
  | 'proxied'
  | 'cannot_check'
  | 'mixed'
  | 'unknown'
  | 'not_applicable';

export interface PublicComparison {
  provider: ExplainedProvider;
  fqdn: string;
  wanted: ExpectedRecord;
  verdict: PublicVerdict;
  /** What differs when verdict is differs. */
  differences: Array<'type' | 'content'>;
  /** What public DNS answered, in short form, e.g. "A 203.0.113.24". */
  answered: string[];
  /** Each resolver's verdict, when public resolvers were asked. */
  perResolver: Array<{ resolver: string; verdict: PublicVerdict; answered: string[] }>;
  reason: string;
}

export interface PublicDnsReport {
  hostname: string;
  checkedAt: string;
  transport: Transport;
  /** The resolvers asked; empty when nothing needed asking. */
  resolvers: string[];
  comparisons: PublicComparison[];
  /** The worst comparison verdict at a public provider, or not_applicable. */
  verdict: PublicVerdict;
  reason: string;
}

/** PUBLIC_DNS_TRANSPORT: doh (default) or udp. */
export function publicTransport(env: string | undefined = process.env.PUBLIC_DNS_TRANSPORT): Transport {
  return env?.trim().toLowerCase() === 'udp' ? 'udp' : 'doh';
}

/**
 * Resolvers from PUBLIC_DNS_RESOLVERS (comma separated): https:// URLs for DoH, IP addresses for
 * UDP. "off" disables the check. Entries of the wrong kind are ignored, at most 4 are used.
 */
export function publicResolvers(
  env: string | undefined = process.env.PUBLIC_DNS_RESOLVERS,
  transport: Transport = publicTransport()
): string[] {
  const defaults = transport === 'doh' ? DEFAULT_DOH_RESOLVERS : DEFAULT_UDP_RESOLVERS;
  if (env === undefined || env.trim() === '') return defaults;
  const v = env.trim().toLowerCase();
  if (v === 'off' || v === 'none' || v === 'false') return [];
  const valid = (s: string): boolean => {
    if (transport === 'udp') return net.isIP(s) !== 0;
    try {
      return new URL(s).protocol === 'https:';
    } catch {
      return false;
    }
  };
  return env.split(',').map((s) => s.trim()).filter(valid).slice(0, 4);
}

const norm = (s: string): string => s.trim().toLowerCase().replace(/\.$/, '');
const TYPE_CODES: Record<number, QueryType> = { 1: 'A', 28: 'AAAA', 5: 'CNAME', 16: 'TXT' };

interface DohAnswer { name: string; type: number; TTL: number; data: string }

/** Read at most `max` bytes of a response body; null when it is larger. */
async function readCapped(res: Awaited<ReturnType<typeof fetchWithTimeout>>, max: number): Promise<string | null> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** The answer section when the body has the expected shape, otherwise null. */
function parseDoh(text: string): { Status: number; Answer: DohAnswer[] } | null {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof body !== 'object' || body === null) return null;
  const { Status, Answer } = body as { Status?: unknown; Answer?: unknown };
  if (typeof Status !== 'number') return null;
  if (Answer === undefined) return { Status, Answer: [] };
  if (!Array.isArray(Answer)) return null;
  const ok = Answer.every((a: unknown) => {
    const x = a as Partial<DohAnswer> | null;
    return typeof x === 'object' && x !== null && typeof x.name === 'string' && typeof x.type === 'number'
      && typeof x.TTL === 'number' && typeof x.data === 'string';
  });
  return ok ? { Status, Answer: Answer as DohAnswer[] } : null;
}

/** DNS over HTTPS, JSON format (Cloudflare and Google both serve it). */
export const dohLookup: Lookup = async (server, name, type) => {
  try {
    const url = new URL(server);
    url.searchParams.set('name', name);
    url.searchParams.set('type', type);
    const res = await fetchWithTimeout(url, { headers: { accept: 'application/dns-json' }, redirect: 'error' }, QUERY_TIMEOUT_MS);
    if (!res.ok) return { status: 'error', cname: null, values: [], error: `HTTP ${res.status}` };
    const text = await readCapped(res, MAX_DOH_BODY_BYTES);
    if (text === null) return { status: 'error', cname: null, values: [], error: 'response too large' };
    const body = parseDoh(text);
    if (!body) return { status: 'error', cname: null, values: [], error: 'malformed response' };
    if (body.Status === 3) return { status: 'nxdomain', cname: null, values: [] };
    if (body.Status !== 0) return { status: 'error', cname: null, values: [], error: `DNS status ${body.Status}` };
    const answers = body.Answer;
    const first = answers.find((a) => TYPE_CODES[a.type] === 'CNAME' && norm(a.name) === norm(name));
    const values = answers
      .filter((a) => TYPE_CODES[a.type] === type)
      .map((a) => ({
        data: type === 'TXT' ? a.data.replace(/^"|"$/g, '').replace(/"\s+"/g, '') : type === 'CNAME' ? norm(a.data) : a.data,
        ttl: a.TTL,
      }));
    const cname = first ? norm(first.data) : null;
    return { status: values.length > 0 || cname ? 'ok' : 'nodata', cname, values };
  } catch (err) {
    return { status: 'error', cname: null, values: [], error: (err as Error).name === 'TimeoutError' ? 'timeout' : 'request failed' };
  }
};

/** Plain DNS over UDP through node:dns (opt-in fallback; a local resolver can intercept it). */
export const udpLookup: Lookup = async (server, name, type) => {
  const r = new Resolver({ timeout: QUERY_TIMEOUT_MS, tries: 1 });
  r.setServers([server]);
  try {
    if (type === 'A' || type === 'AAAA') {
      const v = type === 'A' ? await r.resolve4(name, { ttl: true }) : await r.resolve6(name, { ttl: true });
      return { status: 'ok', cname: null, values: v.map((x) => ({ data: x.address, ttl: x.ttl })) };
    }
    if (type === 'CNAME') {
      const v = await r.resolveCname(name);
      return { status: 'ok', cname: v[0] ? norm(v[0]) : null, values: v.map((d) => ({ data: norm(d), ttl: 0 })) };
    }
    const v = await r.resolveTxt(name);
    return { status: 'ok', cname: null, values: v.map((chunks) => ({ data: chunks.join(''), ttl: 0 })) };
  } catch (err) {
    const code = (err as { code?: string }).code ?? '';
    if (code === 'ENOTFOUND' || code === 'NXDOMAIN') return { status: 'nxdomain', cname: null, values: [] };
    if (code === 'ENODATA') return { status: 'nodata', cname: null, values: [] };
    return { status: 'error', cname: null, values: [], error: code || 'lookup failed' };
  }
};

let lookupOverride: Lookup | null = null;
const cache = new Map<string, { at: number; names: Set<string>; report: PublicDnsReport }>();
const inflight = new Map<string, { names: Set<string>; promise: Promise<PublicDnsReport> }>();
/** Bumped when a name's records change, so a lookup that started earlier is not cached. */
const generation = new Map<string, number>();
const genOf = (n: string): number => generation.get(n) ?? 0;

/** Tests replace the lookup; production uses DoH or UDP per PUBLIC_DNS_TRANSPORT. */
export function setLookup(lookup: Lookup | null): void {
  lookupOverride = lookup;
  cache.clear();
  inflight.clear();
  generation.clear();
}

/** Forget cached results that cover this name (called when a sync changes its records). */
export function invalidatePublicDns(name: string): void {
  const n = norm(name);
  generation.set(n, genOf(n) + 1);
  if (generation.size > CACHE_MAX * 4) generation.clear(); // bounded; a reset only skips caching once
  for (const [key, entry] of cache) if (entry.names.has(n)) cache.delete(key);
  for (const [key, entry] of inflight) if (entry.names.has(n)) inflight.delete(key);
}

/** Forget every cached result (a provider's public/internal setting changed). */
export function clearPublicDnsCache(): void {
  cache.clear();
  inflight.clear();
}

for (const type of [EventTypes.DNS_RECORD_CREATED, EventTypes.DNS_RECORD_UPDATED, EventTypes.DNS_RECORD_DELETED]) {
  eventBus.subscribe(type, (data) => invalidatePublicDns(data.record.name));
}

const QUERIES: Partial<Record<string, QueryType[]>> = { A: ['A'], AAAA: ['AAAA'], CNAME: ['CNAME', 'A'], TXT: ['TXT'] };

interface OneVerdict {
  verdict: PublicVerdict;
  differences: Array<'type' | 'content'>;
  answered: string[];
}

function short(answers: Map<QueryType, TypeAnswer>): string[] {
  const out: string[] = [];
  const cname = [...answers.values()].find((a) => a.cname)?.cname;
  if (cname) out.push(`CNAME ${cname}`);
  for (const t of ['A', 'AAAA', 'TXT'] as const) {
    for (const v of answers.get(t)?.values ?? []) out.push(`${t} ${v.data}`);
  }
  return out;
}

/** Judge one resolver's answers against the wanted record, using only the types that matter for it. */
function judge(wanted: ExpectedRecord, answers: Map<QueryType, TypeAnswer>, isApex: boolean): OneVerdict {
  const answered = short(answers);
  const r = (verdict: PublicVerdict, differences: Array<'type' | 'content'> = []): OneVerdict => ({ verdict, differences, answered });
  const content = norm(wanted.content);

  if (wanted.type === 'TXT') {
    const a = answers.get('TXT')!;
    if (a.status === 'error') return r('unknown');
    if (a.values.length === 0) return r('not_found');
    return a.values.some((v) => v.data === wanted.content) ? r('matches') : r('differs', ['content']);
  }
  if (wanted.type === 'A' || wanted.type === 'AAAA') {
    const a = answers.get(wanted.type)!;
    if (a.status === 'error') return r('unknown');
    if (a.status === 'nxdomain' || (a.values.length === 0 && !a.cname)) return r('not_found');
    if (wanted.proxied === true) return r('proxied');
    if (a.values.some((v) => norm(v.data) === content)) return r('matches');
    if (a.values.length === 0 && a.cname) return r('differs', ['type']);
    return r('differs', ['content']);
  }
  if (wanted.type === 'CNAME') {
    const c = answers.get('CNAME')!;
    const a = answers.get('A')!;
    if (c.status === 'error' && a.status === 'error') return r('unknown');
    const target = c.cname ?? c.values[0]?.data ?? a.cname;
    const any = target !== null && target !== undefined ? true : a.values.length > 0;
    if (!any) return c.status === 'error' || a.status === 'error' ? r('unknown') : r('not_found');
    if (wanted.proxied === true) return r('proxied');
    if (target) return norm(target) === content ? r('matches') : r('differs', ['content']);
    // Addresses but no CNAME: flattened at the apex, or replaced by an A record
    return isApex ? r('cannot_check') : r('differs', ['type']);
  }
  return r('cannot_check');
}

const SEVERITY: PublicVerdict[] = ['not_applicable', 'matches', 'proxied', 'cannot_check', 'unknown', 'mixed', 'not_found', 'differs'];
const worst = (vs: PublicVerdict[]): PublicVerdict =>
  vs.reduce<PublicVerdict>((w, v) => (SEVERITY.indexOf(v) > SEVERITY.indexOf(w) ? v : w), 'not_applicable');

function reasonFor(c: Pick<PublicComparison, 'provider' | 'fqdn' | 'wanted' | 'verdict' | 'answered'>): string {
  const where = c.provider.name ?? c.provider.id;
  const wanted = `${c.wanted.type} ${c.wanted.content}`;
  switch (c.verdict) {
    case 'not_applicable':
      return `${where} is internal DNS, so public resolvers are not asked about it.`;
    case 'matches':
      return `Public DNS answers with ${wanted}, as TrafegoDNS wants.`;
    case 'differs':
      return `TrafegoDNS wants ${wanted} at ${where}, but public DNS answers ${c.answered.join(', ') || 'something else'}. The record may have been changed at ${where}, or a change has not spread yet.`;
    case 'not_found':
      return `Public DNS has no answer for ${c.fqdn}, though TrafegoDNS wants ${wanted} at ${where}. The record is missing or not yet spread.`;
    case 'proxied':
      return `The record is proxied, so public DNS answers with ${where}'s own addresses. Only that it answers can be checked.`;
    case 'cannot_check':
      return c.wanted.type === 'CNAME'
        ? `${c.fqdn} is the zone apex, where ${where} answers with addresses instead of the CNAME, so the target cannot be compared.`
        : `${c.wanted.type} records are not compared with public DNS.`;
    case 'mixed':
      return 'Public resolvers give different answers. A change is usually still spreading; check again in a few minutes.';
    case 'unknown':
      return 'No public resolver answered in time, so this could not be checked.';
  }
}

/**
 * Check one hostname. `explanation` is the explain result for it; its publish targets with an
 * expected record are compared, those at public providers against public resolvers.
 */
export async function checkPublicDns(explanation: HostnameExplanation, resolvers: string[]): Promise<PublicDnsReport> {
  const transport = publicTransport();
  // The key covers what is compared: wanted records and each provider's public flag
  const wanted = explanation.targets
    .filter((t) => t.decision === 'publish' && t.expected)
    .map((t) => [t.provider.id, t.provider.public, norm(t.fqdn), t.expected!.type, t.expected!.content, t.expected!.proxied ?? null]);
  const key = JSON.stringify([norm(explanation.hostname), transport, resolvers, wanted]);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.report;
  const running = inflight.get(key);
  if (running) return running.promise;
  const names = new Set([norm(explanation.hostname), ...explanation.targets.map((t) => norm(t.fqdn))]);
  const started = new Map([...names].map((n) => [n, genOf(n)]));
  const promise = run(explanation, resolvers, transport).then((report) => {
    // A record changed while this ran: the answer may be stale, so do not keep it
    if ([...started].some(([n, g]) => genOf(n) !== g)) return report;
    if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
    cache.set(key, { at: Date.now(), names, report });
    return report;
  });
  inflight.set(key, { names, promise });
  try {
    return await promise;
  } finally {
    if (inflight.get(key)?.promise === promise) inflight.delete(key);
  }
}

async function run(explanation: HostnameExplanation, resolvers: string[], transport: Transport): Promise<PublicDnsReport> {
  const lookup = lookupOverride ?? (transport === 'doh' ? dohLookup : udpLookup);
  const wantedTargets = explanation.targets.filter((t) => t.decision === 'publish' && t.expected);
  const publicTargets = wantedTargets.filter((t) => t.provider.public);

  // Ask each resolver only the types needed, once per name and type
  const asked = new Map<string, Promise<TypeAnswer>>();
  const ask = (server: string, name: string, type: QueryType): Promise<TypeAnswer> => {
    const k = `${server}|${name}|${type}`;
    if (!asked.has(k)) asked.set(k, lookup(server, name, type));
    return asked.get(k)!;
  };

  const comparisons: PublicComparison[] = await Promise.all(
    wantedTargets.map(async (t) => {
      const base = { provider: t.provider, fqdn: t.fqdn, wanted: t.expected! };
      if (!t.provider.public) {
        const c = { ...base, verdict: 'not_applicable' as const, differences: [], answered: [], perResolver: [] };
        return { ...c, reason: reasonFor(c) };
      }
      const types = QUERIES[t.expected!.type] ?? [];
      const isApex = t.provider.zone !== null && norm(t.fqdn) === norm(t.provider.zone);
      const perResolver = await Promise.all(
        resolvers.map(async (server) => {
          const answers = new Map<QueryType, TypeAnswer>();
          for (const type of types) answers.set(type, await ask(server, t.fqdn, type));
          const v = types.length === 0 ? { verdict: 'cannot_check' as const, differences: [], answered: [] } : judge(t.expected!, answers, isApex);
          return { resolver: server, ...v };
        })
      );
      const known = perResolver.filter((v) => v.verdict !== 'unknown');
      let verdict: PublicVerdict;
      let differences: Array<'type' | 'content'> = [];
      if (known.length === 0) verdict = 'unknown';
      else if (known.every((v) => v.verdict === known[0]!.verdict)) {
        verdict = known[0]!.verdict;
        differences = known[0]!.differences;
      } else verdict = 'mixed';
      const answered = perResolver.find((v) => v.answered.length > 0)?.answered ?? [];
      const c = {
        ...base,
        verdict,
        differences,
        answered,
        perResolver: perResolver.map(({ resolver, verdict: rv, answered: ra }) => ({ resolver, verdict: rv, answered: ra })),
      };
      return { ...c, reason: reasonFor(c) };
    })
  );

  let verdict: PublicVerdict;
  let reason: string;
  if (publicTargets.length > 0) {
    verdict = worst(comparisons.filter((c) => c.provider.public).map((c) => c.verdict));
    reason = comparisons.find((c) => c.provider.public && c.verdict === verdict)!.reason;
  } else if (wantedTargets.length > 0) {
    verdict = 'not_applicable';
    const where = [...new Set(wantedTargets.map((t) => t.provider.name ?? t.provider.id))].join(', ');
    reason = `TrafegoDNS publishes this name only to internal DNS (${where}), so public resolvers are not asked about it.`;
  } else {
    verdict = 'not_applicable';
    reason = 'TrafegoDNS publishes no record for this name, so public resolvers are not asked about it.';
  }

  return {
    hostname: explanation.hostname,
    checkedAt: new Date().toISOString(),
    transport,
    resolvers: publicTargets.length > 0 ? resolvers : [],
    comparisons,
    verdict,
    reason,
  };
}
