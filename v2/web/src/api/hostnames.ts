/**
 * Hostnames API: what TrafegoDNS decided for each name, why, and what public DNS answers.
 * Types mirror src/services/HostnameExplainer.ts and src/services/PublicDnsCheck.ts.
 */
import { apiClient } from './client';

export type HostnameDecision =
  | 'published' | 'excluded' | 'skip_label' | 'not_managed' | 'no_provider' | 'tunnel'
  | 'tunnel_failed' | 'hands_off' | 'skipped' | 'no_allowed_provider' | 'error' | 'not_seen';

export type TargetState = 'in_sync' | 'drift' | 'missing' | 'not_applicable';
export type TargetDecision = 'publish' | 'excluded' | 'self_reference' | 'hands_off' | 'not_allowed';
export type TargetOutcome = 'created' | 'updated' | 'unchanged' | 'failed' | 'pending';

export interface ExplainedProvider {
  id: string;
  name: string | null;
  type: string | null;
  zone: string | null;
  enabled: boolean;
  public: boolean;
}

export interface ExpectedRecord {
  type: string;
  content: string;
  ttl?: number;
  proxied?: boolean;
}

export interface ExplainedRecord {
  id: string;
  type: string;
  content: string;
  ttl: number;
  proxied: boolean | null;
  managed: boolean;
  source: string;
  ownership: string | null;
  lastSyncedAt: string | null;
  orphan: { orphanedAt: string; actAt: string | null; action: 'delete' | 'release' } | null;
  removal: { pattern: string; since: string; removeAt: string; keptBecause: string | null } | null;
}

export interface ExplainedTarget {
  provider: ExplainedProvider;
  fqdn: string;
  decision: TargetDecision;
  pattern?: string;
  expected: ExpectedRecord | null;
  outcome: TargetOutcome | null;
  error?: string;
  state: TargetState;
  differences?: Array<'type' | 'content' | 'ttl' | 'proxied'>;
  record: ExplainedRecord | null;
}

export interface HostnameExplanation {
  hostname: string;
  lastSyncAt: string | null;
  seen: boolean;
  decision: HostnameDecision;
  reason: string;
  pattern?: string;
  routing: { via: string };
  origins: Array<{ kind: 'traefik' | 'container'; router?: string }>;
  labels: Record<string, string>;
  tunnel?: { name: string; service: string };
  targets: ExplainedTarget[];
  otherRecords: Array<ExplainedRecord & { provider: ExplainedProvider }>;
  policy: {
    excludedBy: string | null;
    onlyTo: { patterns: string[]; providers: ExplainedProvider[] } | null;
    excludedFrom: Array<{ pattern: string; provider: ExplainedProvider }>;
    preservedBy: string | null;
    override: { id: string; hostname: string } | null;
  };
  cleanup: { enabled: boolean; gracePeriodMinutes: number; removeForbidden: boolean };
  tunnelRemoval: Array<{ hostname: string; pattern: string; since: string; removeAt: string }>;
  removedByRule: Array<{ provider: ExplainedProvider; fqdn: string; type: string; pattern: string; removedAt: string; message: string }>;
  warnings: string[];
}

export type PublicVerdict =
  | 'matches' | 'differs' | 'not_found' | 'proxied' | 'cannot_check' | 'mixed' | 'unknown' | 'not_applicable';

export interface PublicComparison {
  provider: ExplainedProvider;
  fqdn: string;
  wanted: ExpectedRecord;
  verdict: PublicVerdict;
  differences: Array<'type' | 'content'>;
  answered: string[];
  perResolver: Array<{ resolver: string; verdict: PublicVerdict; answered: string[] }>;
  reason: string;
}

export interface PublicDnsReport {
  hostname: string;
  checkedAt: string;
  transport: 'doh' | 'udp';
  resolvers: string[];
  comparisons: PublicComparison[];
  verdict: PublicVerdict;
  reason: string;
}

export const hostnamesApi = {
  list: () => apiClient.get<HostnameExplanation[]>('/hostnames'),
  explain: (hostname: string) =>
    apiClient.get<HostnameExplanation>(`/hostnames/${encodeURIComponent(hostname)}/explain`),
  publicDns: (hostname: string) =>
    apiClient.get<PublicDnsReport>(`/hostnames/${encodeURIComponent(hostname)}/public`),
  /** Polls Traefik or Docker now and waits for the sync that follows. */
  refresh: () => apiClient.post<{ lastSyncAt: string | null; refreshed: boolean }>('/hostnames/refresh'),
};
