/**
 * Per-hostname decision trace.
 *
 * During each sync DNSManager records, for every hostname it saw, what it decided and why:
 * which providers it routed to, which it published to, and why any were skipped. The trace
 * is replaced wholesale at the end of every sync, so it always describes the latest sync.
 * The explain and list endpoints read it (plus the database) to answer
 * "why is this name (not) published?" without re-running a sync.
 */
import type { DNSRecordType } from '../types/index.js';

/**
 * What happened to the hostname as a whole. Stable API values: add, never rename.
 *  published      at least one provider got (or kept) a record this sync
 *  excluded       matched an excluded-hostname pattern; never created, updated or deleted
 *  skip_label     the container has the skip label set
 *  not_managed    manage defaults to false and the container has no manage=true label
 *  no_provider    no enabled provider's zone matches the name (and no fallback applies)
 *  tunnel         routed through a Cloudflare tunnel instead of a DNS record
 *  tunnel_failed  tunnel routing failed this sync; existing records are kept as they are
 *  hands_off      every target record was released by a user or created through the API
 *  skipped        every target was skipped for another reason (see targets[].decision)
 *  no_allowed_provider  a provider rule (onlyTo/excludeFrom) leaves no provider; published nowhere
 *  error          processing the hostname threw; see reason
 */
export type HostnameDecision =
  | 'published'
  | 'excluded'
  | 'skip_label'
  | 'not_managed'
  | 'no_provider'
  | 'tunnel'
  | 'tunnel_failed'
  | 'hands_off'
  | 'skipped'
  | 'no_allowed_provider'
  | 'error';

/**
 * What happened at one provider. Stable API values.
 *  publish         TrafegoDNS ensures this record at the provider
 *  excluded        the FQDN for this provider's zone matches an exclusion pattern
 *  self_reference  the record would be a CNAME to itself, so it is skipped
 *  hands_off       the record at this provider was released by a user or created through the API
 *  not_allowed     a provider rule (onlyTo/excludeFrom) forbids this provider for this name
 */
export type TargetDecision = 'publish' | 'excluded' | 'self_reference' | 'hands_off' | 'not_allowed';

/** Outcome of writing a published target, filled in after the provider batch runs. */
export type TargetOutcome = 'created' | 'updated' | 'unchanged' | 'failed' | 'pending';

/**
 * How the providers were chosen.
 *  label_providers    dns.providers=all or a list of names
 *  label_provider_id  dns.provider.id=<id>
 *  label_provider     dns.provider=<name>
 *  zone               zone match, most specific provider only
 *  zone_all           zone match, every matching provider (DNS_MULTI_PROVIDER_SAME_ZONE)
 *  fallback           no zone matched; the default provider took it (auto-with-fallback)
 *  default_only       DNS_ROUTING_MODE=default-only
 *  rule_only_to       an onlyTo provider rule chose the providers (routing labels and zones ignored)
 *  none               no provider was chosen
 */
export type RoutingVia =
  | 'tunnel'
  | 'label_providers'
  | 'label_provider_id'
  | 'label_provider'
  | 'zone'
  | 'zone_all'
  | 'fallback'
  | 'default_only'
  | 'rule_only_to'
  | 'none';

export interface ExpectedRecord {
  type: DNSRecordType;
  content: string;
  ttl?: number;
  proxied?: boolean;
}

export interface TargetTrace {
  providerId: string;
  fqdn: string;
  decision: TargetDecision;
  /** Set when decision is excluded. */
  pattern?: string;
  /** The record TrafegoDNS wants at this provider (after labels, defaults and overrides). */
  expected?: ExpectedRecord;
  /** Only for decision=publish. */
  outcome?: TargetOutcome;
  error?: string;
}

/** Where a hostname was seen. */
export interface HostnameOrigin {
  /** traefik: a Traefik router rule. container: a container label (direct mode). */
  kind: 'traefik' | 'container';
  /** Traefik router name, e.g. grafana@docker. */
  router?: string;
}

export interface HostnameTrace {
  /** Lowercase, as seen by the monitor (may be a short name). */
  hostname: string;
  decision: HostnameDecision;
  /** One plain sentence explaining the decision. */
  reason: string;
  /** Set when decision is excluded. */
  pattern?: string;
  routing: { via: RoutingVia };
  targets: TargetTrace[];
  origins: HostnameOrigin[];
  /** Container labels with the configured prefix (dns.*), if any. */
  labels: Record<string, string>;
  tunnel?: { name: string; service: string };
  /** Set when an onlyTo rule matched: its pattern(s) and the provider ids it allows. */
  onlyTo?: { patterns: string[]; providerIds: string[] };
}

export interface SyncTrace {
  syncedAt: Date;
  hostnames: Map<string, HostnameTrace>;
}

/** Plain-English reason for each hostname decision. */
export function describeDecision(trace: Pick<HostnameTrace, 'decision' | 'pattern' | 'tunnel' | 'onlyTo'>): string {
  switch (trace.decision) {
    case 'published':
      return 'Published to every provider listed under targets with decision "publish".';
    case 'excluded':
      return `Matches the excluded-hostname pattern ${trace.pattern}; TrafegoDNS never creates, updates or deletes its records.`;
    case 'skip_label':
      return 'The container has the skip label set, so TrafegoDNS ignores this name.';
    case 'not_managed':
      return 'Hostnames are unmanaged by default (DNS_DEFAULT_MANAGE=false) and the container has no manage=true label.';
    case 'no_provider':
      return "No enabled provider's zone matches this name, and no fallback provider applies.";
    case 'tunnel':
      return trace.tunnel
        ? `Routed through the Cloudflare tunnel ${trace.tunnel.name} instead of a DNS record.`
        : 'Routed through a Cloudflare tunnel instead of a DNS record.';
    case 'tunnel_failed':
      return 'Tunnel routing failed this sync; existing records are left as they are until it succeeds.';
    case 'hands_off':
      return 'Every record for this name was released by a user or created through the API, so auto-sync leaves it alone.';
    case 'skipped':
      return 'Every provider target was skipped; see the decision on each target.';
    case 'no_allowed_provider':
      if (trace.tunnel) {
        return `Routed through the Cloudflare tunnel ${trace.tunnel.name}, but ${trace.pattern ?? 'a provider rule'} keeps it off the tunnel's provider. TrafegoDNS writes no record for it, and does not fall back to a direct record.`;
      }
      return trace.onlyTo
        ? `Matches ${trace.onlyTo.patterns.join(', ')}, which allows only providers that are not available for this name (disabled, not loaded, or zone does not match). TrafegoDNS writes no record for it.`
        : 'Provider rules forbid every provider this name routes to. TrafegoDNS writes no record for it.';
    case 'error':
      return 'Processing this hostname failed during the last sync.';
  }
}

/** Collapse per-target decisions into the hostname-level decision. */
export function summarizeTargets(targets: TargetTrace[]): HostnameDecision {
  if (targets.some((t) => t.decision === 'publish')) return 'published';
  if (targets.length > 0 && targets.every((t) => t.decision === 'excluded')) return 'excluded';
  if (targets.length > 0 && targets.every((t) => t.decision === 'hands_off')) return 'hands_off';
  if (targets.some((t) => t.decision === 'not_allowed') && targets.every((t) => t.decision === 'not_allowed' || t.decision === 'excluded')) {
    return 'no_allowed_provider';
  }
  return 'skipped';
}
