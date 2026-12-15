/**
 * Public DNS check: ask public resolvers what they answer for a hostname and line that up
 * against the records TrafegoDNS wants. Answers "what does the internet actually see?".
 *
 * Only names TrafegoDNS knows about are checked (the caller enforces that), so the API is not
 * an open DNS lookup service. Results are cached briefly per name.
 */
import { Resolver } from 'node:dns/promises';
import net from 'node:net';
import type { ExpectedRecord } from './hostnameDecisions.js';
import type { HostnameExplanation, ExplainedProvider } from './HostnameExplainer.js';

export const DEFAULT_PUBLIC_RESOLVERS = ['1.1.1.1', '8.8.8.8'];
const QUERY_TIMEOUT_MS = 3000;
const CACHE_TTL_MS = 30_000;
const CACHE_MAX = 500;

export interface PublicAnswer {
  resolver: string;
  /** answered: the name exists; not_found: NXDOMAIN or no data; error: the resolver failed or timed out. */
  status: 'answered' | 'not_found' | 'error';
  cname: string | null;
  addresses: Array<{ type: 'A' | 'AAAA'; address: string; ttl: number }>;
  txt: string[];
  error?: string;
}

/**
 * matches       public DNS answers with what TrafegoDNS wants
 * differs       public DNS answers with something else
 * not_found     public DNS has no answer for the name
 * proxied       the record is proxied, so the answer is the provider's edge and its content cannot be compared
 * cannot_check  the type is not checked, or the answer is flattened at the zone apex
 * mixed         resolvers disagree (usually a change still spreading)
 * unknown       every resolver failed
 */
export type PublicVerdict = 'matches' | 'differs' | 'not_found' | 'proxied' | 'cannot_check' | 'mixed' | 'unknown';

export interface PublicComparison {
  provider: ExplainedProvider;
  fqdn: string;
  wanted: ExpectedRecord;
  verdict: PublicVerdict;
  /** What differs when verdict is differs. */
  differences: Array<'type' | 'content'>;
  /** What public DNS answered, in short form, e.g. "A 203.0.113.24". */
  answered: string[];
  reason: string;
}

export interface PublicDnsReport {
  hostname: string;
  checkedAt: string;
  resolvers: PublicAnswer[];
  comparisons: PublicComparison[];
  /** The overall verdict: the worst of the comparisons, or a lookup-only result when nothing is published. */
  verdict: PublicVerdict;
  reason: string;
}

export interface ResolverLike {
  setServers(servers: string[]): void;
  resolveCname(name: string): Promise<string[]>;
  resolve4(name: string, options: { ttl: true }): Promise<Array<{ address: string; ttl: number }>>;
  resolve6(name: string, options: { ttl: true }): Promise<Array<{ address: string; ttl: number }>>;
  resolveTxt(name: string): Promise<string[][]>;
}

let resolverFactory: () => ResolverLike = () => new Resolver({ timeout: QUERY_TIMEOUT_MS, tries: 1 });
const cache = new Map<string, { at: number; report: PublicDnsReport }>();

/** Tests replace the resolver; production uses node:dns. */
export function setResolverFactory(factory: (() => ResolverLike) | null): void {
  resolverFactory = factory ?? ((): ResolverLike => new Resolver({ timeout: QUERY_TIMEOUT_MS, tries: 1 }));
  cache.clear();
}

/**
 * Resolvers from PUBLIC_DNS_RESOLVERS (comma separated IP addresses). "off" or "none" disables
 * the check. Anything that is not an IP address is ignored, so a typo cannot point lookups at a
 * hostname that itself needs resolving.
 */
export function publicResolvers(env: string | undefined = process.env.PUBLIC_DNS_RESOLVERS): string[] {
  if (env === undefined || env.trim() === '') return DEFAULT_PUBLIC_RESOLVERS;
  const v = env.trim().toLowerCase();
  if (v === 'off' || v === 'none' || v === 'false') return [];
  return env.split(',').map((s) => s.trim()).filter((s) => net.isIP(s) !== 0).slice(0, 4);
}

const norm = (s: string): string => s.trim().toLowerCase().replace(/\.$/, '');
const NOT_FOUND = new Set(['ENOTFOUND', 'ENODATA', 'NXDOMAIN', 'ENONAME']);

async function soft<T>(p: Promise<T>): Promise<T | 'none'> {
  try {
    return await p;
  } catch (err) {
    const code = (err as { code?: string }).code ?? '';
    if (NOT_FOUND.has(code)) return 'none';
    throw err;
  }
}

async function ask(server: string, name: string): Promise<PublicAnswer> {
  const r = resolverFactory();
  r.setServers([server]);
  const answer: PublicAnswer = { resolver: server, status: 'not_found', cname: null, addresses: [], txt: [] };
  try {
    const [cname, a, aaaa, txt] = await Promise.all([
      soft(r.resolveCname(name)),
      soft(r.resolve4(name, { ttl: true })),
      soft(r.resolve6(name, { ttl: true })),
      soft(r.resolveTxt(name)),
    ]);
    if (cname !== 'none' && cname.length > 0) answer.cname = norm(cname[0]!);
    if (a !== 'none') answer.addresses.push(...a.map((x) => ({ type: 'A' as const, address: x.address, ttl: x.ttl })));
    if (aaaa !== 'none') answer.addresses.push(...aaaa.map((x) => ({ type: 'AAAA' as const, address: x.address, ttl: x.ttl })));
    if (txt !== 'none') answer.txt = txt.map((chunks) => chunks.join(''));
    if (answer.cname || answer.addresses.length > 0 || answer.txt.length > 0) answer.status = 'answered';
  } catch (err) {
    answer.status = 'error';
    answer.error = (err as { code?: string }).code ?? 'lookup failed';
  }
  return answer;
}

function shortAnswer(a: PublicAnswer): string[] {
  const out: string[] = [];
  if (a.cname) out.push(`CNAME ${a.cname}`);
  for (const x of a.addresses) out.push(`${x.type} ${x.address}`);
  return out;
}

interface OneVerdict {
  verdict: PublicVerdict;
  differences: Array<'type' | 'content'>;
}

function judge(wanted: ExpectedRecord, a: PublicAnswer, isApex: boolean): OneVerdict {
  if (a.status === 'error') return { verdict: 'unknown', differences: [] };
  const type = wanted.type;
  const content = norm(wanted.content);
  if (type === 'TXT') {
    if (a.txt.length === 0) return { verdict: 'not_found', differences: [] };
    return a.txt.some((t) => t === wanted.content)
      ? { verdict: 'matches', differences: [] }
      : { verdict: 'differs', differences: ['content'] };
  }
  if (type !== 'A' && type !== 'AAAA' && type !== 'CNAME') return { verdict: 'cannot_check', differences: [] };
  if (a.status === 'not_found') return { verdict: 'not_found', differences: [] };
  if (wanted.proxied === true) return { verdict: 'proxied', differences: [] };
  if (type === 'CNAME') {
    if (a.cname) {
      return a.cname === content ? { verdict: 'matches', differences: [] } : { verdict: 'differs', differences: ['content'] };
    }
    // A CNAME at the zone apex is flattened into addresses by some providers
    if (isApex) return { verdict: 'cannot_check', differences: [] };
    return { verdict: 'differs', differences: ['type'] };
  }
  const same = a.addresses.filter((x) => x.type === type);
  if (same.some((x) => norm(x.address) === content)) return { verdict: 'matches', differences: [] };
  if (same.length === 0 && a.cname) return { verdict: 'differs', differences: ['type'] };
  if (same.length === 0) return { verdict: 'not_found', differences: [] };
  return { verdict: 'differs', differences: ['content'] };
}

const SEVERITY: PublicVerdict[] = ['matches', 'proxied', 'cannot_check', 'unknown', 'mixed', 'not_found', 'differs'];
const worst = (vs: PublicVerdict[]): PublicVerdict =>
  vs.reduce<PublicVerdict>((w, v) => (SEVERITY.indexOf(v) > SEVERITY.indexOf(w) ? v : w), 'matches');

function reasonFor(c: Omit<PublicComparison, 'reason'>): string {
  const where = c.provider.name ?? c.provider.id;
  const wanted = `${c.wanted.type} ${c.wanted.content}`;
  switch (c.verdict) {
    case 'matches':
      return `Public DNS answers with ${wanted}, as TrafegoDNS wants.`;
    case 'differs':
      return `TrafegoDNS wants ${wanted} at ${where}, but public DNS answers ${c.answered.join(', ') || 'something else'}. The record may have been changed at ${where}, or a change has not spread yet.`;
    case 'not_found':
      return `Public DNS has no answer for ${c.fqdn}. That is expected if ${where} is not public DNS; otherwise the record is missing.`;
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
 * expected record are what gets compared.
 */
export async function checkPublicDns(explanation: HostnameExplanation, resolvers: string[]): Promise<PublicDnsReport> {
  const key = `${explanation.hostname}|${resolvers.join(',')}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.report;

  const wantedTargets = explanation.targets.filter((t) => t.decision === 'publish' && t.expected);
  const names = new Set<string>([explanation.hostname, ...wantedTargets.map((t) => t.fqdn)]);
  const answers = new Map<string, PublicAnswer[]>();
  await Promise.all(
    [...names].map(async (n) => {
      answers.set(n, await Promise.all(resolvers.map((s) => ask(s, n))));
    })
  );

  const comparisons: PublicComparison[] = wantedTargets.map((t) => {
    const per = answers.get(t.fqdn) ?? [];
    const isApex = t.provider.zone !== null && norm(t.fqdn) === norm(t.provider.zone);
    const verdicts = per.map((a) => judge(t.expected!, a, isApex));
    const known = verdicts.filter((v) => v.verdict !== 'unknown');
    let verdict: PublicVerdict;
    let differences: Array<'type' | 'content'> = [];
    if (known.length === 0) verdict = 'unknown';
    else if (known.every((v) => v.verdict === known[0]!.verdict)) {
      verdict = known[0]!.verdict;
      differences = known[0]!.differences;
    } else verdict = 'mixed';
    const firstAnswered = per.find((a) => a.status === 'answered');
    const base = {
      provider: t.provider,
      fqdn: t.fqdn,
      wanted: t.expected!,
      verdict,
      differences,
      answered: firstAnswered ? shortAnswer(firstAnswered) : [],
    };
    return { ...base, reason: reasonFor(base) };
  });

  const own = answers.get(explanation.hostname) ?? [];
  let verdict: PublicVerdict;
  let reason: string;
  if (comparisons.length > 0) {
    verdict = worst(comparisons.map((c) => c.verdict));
    reason = comparisons.find((c) => c.verdict === verdict)!.reason;
  } else if (own.length > 0 && own.every((a) => a.status === 'error')) {
    verdict = 'unknown';
    reason = 'No public resolver answered in time, so this could not be checked.';
  } else if (own.some((a) => a.status === 'answered')) {
    verdict = 'cannot_check';
    reason = 'TrafegoDNS publishes no record for this name, but public DNS still answers for it.';
  } else {
    verdict = 'not_found';
    reason = 'TrafegoDNS publishes no record for this name, and public DNS has no answer for it.';
  }

  const report: PublicDnsReport = {
    hostname: explanation.hostname,
    checkedAt: new Date().toISOString(),
    resolvers: own,
    comparisons,
    verdict,
    reason,
  };
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
  cache.set(key, { at: Date.now(), report });
  return report;
}
