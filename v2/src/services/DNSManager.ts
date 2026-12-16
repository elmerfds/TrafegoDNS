/**
 * DNS Manager Service
 * Orchestrates DNS record management across providers
 */
import { providerZones } from './providerZones.js';
import { migrateRelativePreservedNames } from '../database/preservedNamesMigration.js';
import { deleteSafely } from '../providers/base/deleteSafely.js';
import { v4 as uuidv4 } from 'uuid';
import { logger, createChildLogger } from '../core/Logger.js';
import { eventBus, EventTypes } from '../core/EventBus.js';
import { getDatabase, getSqliteDatabase } from '../database/connection.js';
import { dnsRecords, providers, preservedHostnames, hostnameOverrides, tunnels, tunnelIngressRules } from '../database/schema/index.js';
import { eq, and, isNull, lt, or, like, sql } from 'drizzle-orm';
import { DNSProvider, createProvider, type BatchResult } from '../providers/index.js';
import type { ConfigManager } from '../config/ConfigManager.js';
import type { DNSRecord, DNSRecordCreateInput, DNSRecordType, ProviderType, ProviderDefaults, SettingSource } from '../types/index.js';
import type { Logger } from 'pino';
import { getSettingsService } from './SettingsService.js';
import { findExclusionMatch } from '../utils/hostnameExclusion.js';
import { envExclusions, loadExclusionPolicy, withExclusionLock } from './exclusions.js';
import {
  REMOVE_FORBIDDEN_CAP_SETTING,
  REMOVE_FORBIDDEN_SETTING,
  forbiddingForRemoval,
  invalidRulesFor,
  publishedElsewhere,
  removableWhenForbidden,
  removalCap,
  type Forbidding,
} from './forbiddenRemoval.js';
import { providerPolicyFor, ruleForbidding, type ProviderRule } from './providerRules.js';
import type { TunnelManager } from './TunnelManager.js';
import { container, ServiceTokens } from '../core/ServiceContainer.js';
import { decryptCredentials } from '../utils/credentialCrypto.js';
import {
  describeDecision,
  summarizeTargets,
  type HostnameOrigin,
  type HostnameTrace,
  type RoutingVia,
  type SyncTrace,
  type TargetTrace,
} from './hostnameDecisions.js';

/**
 * Resolved defaults for creating a DNS record
 */
interface ResolvedDefaults {
  recordType: DNSRecordType;
  content: string;
  ttl: number;
  proxied: boolean;
  publicIp: string;
  publicIpv6: string;
  sources: {
    recordType: SettingSource;
    content: SettingSource;
    ttl: SettingSource;
    proxied: SettingSource;
  };
}

interface DNSManagerStats {
  created: number;
  updated: number;
  upToDate: number;
  errors: number;
  skipped: number;
  total: number;
}

interface ProcessedHostname {
  hostname: string;
  recordType: DNSRecordType;
  content: string;
  providerId: string;
}

interface ProviderRecordGroup {
  provider: DNSProvider;
  providerId: string;
  records: DNSRecordCreateInput[];
}

/**
 * Cached hostname override
 */
interface CachedHostnameOverride {
  hostname: string;
  proxied?: boolean | null;
  ttl?: number | null;
  recordType?: DNSRecordType | null;
  content?: string | null;
  providerId?: string | null;
}

/**
 * Resolved tunnel configuration for a hostname
 */
interface ResolvedTunnelConfig {
  tunnelName: string;
  service: string;
  path?: string;
  noTLSVerify?: boolean;
  httpHostHeader?: string;
}

export class DNSManager {
  private logger: Logger;
  private config: ConfigManager;
  private providerInstances: Map<string, DNSProvider> = new Map();
  private defaultProviderId: string | null = null;
  private hostnameOverridesCache: Map<string, CachedHostnameOverride> = new Map();
  private stats: DNSManagerStats = {
    created: 0,
    updated: 0,
    upToDate: 0,
    errors: 0,
    skipped: 0,
    total: 0,
  };
  private initialized: boolean = false;
  private previousHostnames: Set<string> = new Set();
  /** Labels used for each active record in the latest sync, keyed `${providerId}:${fqdn}` (for force re-sync) */
  private lastRecordLabels: Map<string, Record<string, string>> = new Map();
  private syncCount: number = 0;
  private lastLoggedHostnameCount: number = 0;
  /** Hostnames already reported at info level as excluded (so each is announced once) */
  private announcedExclusions: Set<string> = new Set();
  /** Last invalid EXCLUDED_HOSTNAMES value warned about (so the warning is not repeated every poll) */
  private lastInvalidExclusionWarning: string = '';
  /** Decision trace of the most recent completed sync (see hostnameDecisions.ts). */
  private lastTrace: SyncTrace | null = null;
  /** Last safety-cap warning sent for forbidden-record removal, so it is not repeated every poll. */
  private forbiddenCapWarning: string | null = null;
  private syncQueue: Promise<unknown> = Promise.resolve();
  /** Last failure list per provider, so system.sync.completed is not repeated for the same failures. */
  private lastSyncErrors: Map<string, string> = new Map();
  /** Where each FQDN published this sync came from, for record event payloads. */
  private originsByFqdn: Map<string, HostnameOrigin[]> = new Map();

  constructor(config: ConfigManager) {
    this.config = config;
    this.logger = createChildLogger({ service: 'DNSManager' });
    this.setupEventSubscriptions();
  }

  /**
   * Initialize the DNS Manager
   */
  async init(): Promise<void> {
    if (this.initialized) {
      this.logger.warn('DNS Manager already initialized');
      return;
    }

    this.logger.debug('Initializing DNS Manager');

    try {
      // Load providers from database
      await this.loadProviders();

      // Preserved entries that are not full names ("*", "www")
      await this.cleanUpPreservedNames();

      // Load hostname overrides
      await this.loadHostnameOverrides();

      // Listen for cache refresh interval changes and apply to all active providers
      getSettingsService().onSettingChange('dns_cache_refresh_interval', (value) => {
        const intervalMs = parseInt(value, 10);
        if (!isNaN(intervalMs) && intervalMs > 0) {
          for (const provider of this.providerInstances.values()) {
            provider.setCacheRefreshInterval(intervalMs);
          }
          this.logger.info({ intervalMs }, 'DNS cache refresh interval updated for all providers');
        }
      });

      this.initialized = true;
      this.logger.info('DNS Manager initialized successfully');
    } catch (error) {
      this.logger.error({ error }, 'Failed to initialize DNS Manager');
      throw error;
    }
  }

  /**
   * Clean up preserved entries that are not full names. Zones come from every provider on file,
   * enabled or not; if an enabled provider failed to load, nothing is rewritten this start.
   */
  async cleanUpPreservedNames(): Promise<void> {
    try {
      const rows = await getDatabase()
        .select({ id: providers.id, type: providers.type, credentials: providers.credentials, enabled: providers.enabled })
        .from(providers);
      const { zones, open } = providerZones(rows);
      const failed = rows.filter((r) => r.enabled && !this.providerInstances.has(r.id)).map((r) => r.id);
      if (failed.length > 0) {
        this.logger.warn({ failed }, 'Preserved hostname clean-up: a provider failed to load, so only "*" entries are removed this start');
      }
      migrateRelativePreservedNames(getSqliteDatabase(), { zones, openProviderIds: open, rewrites: failed.length === 0 });
    } catch (error) {
      this.logger.warn({ error }, 'Preserved hostname clean-up failed; entries left as they are');
    }
  }

  /**
   * Load hostname overrides from database into cache
   */
  private async loadHostnameOverrides(): Promise<void> {
    const db = getDatabase();
    const overrides = await db
      .select()
      .from(hostnameOverrides)
      .where(eq(hostnameOverrides.enabled, true));

    this.hostnameOverridesCache.clear();
    for (const override of overrides) {
      this.hostnameOverridesCache.set(override.hostname.toLowerCase(), {
        hostname: override.hostname,
        proxied: override.proxied,
        ttl: override.ttl,
        recordType: override.recordType as DNSRecordType | null,
        content: override.content,
        providerId: override.providerId,
      });
    }

    this.logger.debug({ count: overrides.length }, 'Loaded hostname overrides');
  }

  /**
   * Refresh hostname overrides cache (call after changes)
   */
  async refreshHostnameOverrides(): Promise<void> {
    await this.loadHostnameOverrides();
  }

  /**
   * Get hostname override from cache
   * Supports exact match and wildcard patterns (*.example.com)
   */
  private getHostnameOverride(hostname: string): CachedHostnameOverride | undefined {
    const lowerHostname = hostname.toLowerCase();

    // Try exact match first
    const exact = this.hostnameOverridesCache.get(lowerHostname);
    if (exact) return exact;

    // Try wildcard matches (*.example.com matches sub.example.com)
    for (const [pattern, override] of this.hostnameOverridesCache) {
      if (pattern.startsWith('*.')) {
        const suffix = pattern.slice(1); // .example.com
        if (lowerHostname.endsWith(suffix) && lowerHostname.length > suffix.length) {
          return override;
        }
      }
    }

    return undefined;
  }

  /**
   * Load providers from database and initialize them
   */
  private async loadProviders(): Promise<void> {
    const db = getDatabase();
    const providerRecords = await db.select().from(providers).where(eq(providers.enabled, true));

    this.logger.debug({ count: providerRecords.length }, 'Loading providers from database');

    for (const record of providerRecords) {
      try {
        // Decrypt credentials
        const credentials = decryptCredentials(record.credentials);

        // Parse settings JSON (includes defaults configuration)
        const settings = record.settings ? JSON.parse(record.settings) : {};

        const cacheRefreshInterval = getSettingsService().get<number>('dns_cache_refresh_interval');

        const provider = createProvider({
          id: record.id,
          name: record.name,
          type: record.type as ProviderType,
          credentials,
          settings,
          cacheRefreshInterval,
        });

        await provider.init();
        this.providerInstances.set(record.id, provider);

        if (record.isDefault) {
          this.defaultProviderId = record.id;
        }

        this.logger.info({ providerId: record.id, name: record.name, type: record.type }, 'Provider loaded');
      } catch (error) {
        this.logger.error({ error, providerId: record.id }, 'Failed to initialize provider');
      }
    }
  }

  /**
   * Get a provider instance by ID
   */
  getProvider(providerId: string): DNSProvider | undefined {
    return this.providerInstances.get(providerId);
  }

  /**
   * Get the default provider
   */
  getDefaultProvider(): DNSProvider | undefined {
    if (!this.defaultProviderId) return undefined;
    return this.providerInstances.get(this.defaultProviderId);
  }

  /**
   * Get all enabled providers
   */
  /** Where a published name came from, for event payloads (first origin; traefik if unknown). */
  private eventSource(name: string): { kind: string; router?: string } {
    const origin = this.originsByFqdn.get(name.toLowerCase())?.[0];
    if (!origin) return { kind: 'traefik' };
    return origin.router ? { kind: origin.kind, router: origin.router } : { kind: origin.kind };
  }

  /** Decision trace of the most recent completed sync, or null before the first sync. */
  getLastSyncTrace(): SyncTrace | null {
    return this.lastTrace;
  }

  getAllProviders(): Map<string, DNSProvider> {
    return this.providerInstances;
  }

  /**
   * Force re-sync all managed records with current provider defaults
   * This re-applies default content/TTL from provider settings to existing records
   */
  async forceResyncRecords(providerId?: string): Promise<{
    total: number;
    updated: number;
    unchanged: number;
    errors: number;
    details: Array<{ hostname: string; field: string; oldValue: string; newValue: string }>;
  }> {
    // Same lock as syncs: rules cannot change while it rewrites records
    return withExclusionLock(() => this.forceResyncRecordsLocked(providerId));
  }

  private async forceResyncRecordsLocked(providerId?: string): Promise<{
    total: number;
    updated: number;
    unchanged: number;
    errors: number;
    details: Array<{ hostname: string; field: string; oldValue: string; newValue: string }>;
  }> {
    const db = getDatabase();
    const result = {
      total: 0,
      updated: 0,
      unchanged: 0,
      errors: 0,
      details: [] as Array<{ hostname: string; field: string; oldValue: string; newValue: string }>,
    };

    this.logger.info({ providerId: providerId ?? 'all' }, 'Starting force re-sync of DNS records');

    // Get all managed records (optionally filtered by provider)
    const conditions = [eq(dnsRecords.managed, true)];
    if (providerId) {
      conditions.push(eq(dnsRecords.providerId, providerId));
    }

    const records = await db
      .select()
      .from(dnsRecords)
      .where(and(...conditions));

    result.total = records.length;
    this.logger.info({ count: records.length }, 'Found managed records to re-sync');

    const { globalPatterns: exclusionPatterns, providerRules } = await this.getExclusionPolicy();

    for (const record of records) {
      try {
        if (findExclusionMatch(record.name, exclusionPatterns) || ruleForbidding(record.name, record.providerId, providerRules)) {
          this.logger.debug({ hostname: record.name }, 'Skipping re-sync: hostname is excluded');
          result.unchanged++;
          continue;
        }

        const provider = this.providerInstances.get(record.providerId);
        if (!provider) {
          this.logger.warn({ providerId: record.providerId, hostname: record.name }, 'Provider not found for record');
          result.errors++;
          continue;
        }

        // Only auto-managed records are re-derived; API-created/claimed records keep
        // their own settings. Re-derive through the same path as a normal sync so
        // labels and hostname overrides keep precedence over defaults.
        const isAuto = record.source === 'traefik' || record.source === 'direct' || record.source === 'managed';
        if (!isAuto) {
          result.unchanged++;
          continue;
        }
        const labels = this.lastRecordLabels.get(`${record.providerId}:${record.name.toLowerCase()}`);
        if (!labels) {
          // Not active in the latest sync (orphaned, tunnel-routed, or no sync yet since
          // startup): the poll/cleanup loop owns it, don't rewrite it here.
          result.unchanged++;
          continue;
        }
        const labelPrefix = this.config.docker.labelPrefix;
        const expected = this.extractDnsConfig(
          record.name,
          { ...labels, [`${labelPrefix}type`]: record.type },
          labelPrefix,
          provider
        );
        if (expected.content === '__SKIP__') {
          result.unchanged++;
          continue;
        }

        const expectedContent = expected.content;
        const expectedTtl = expected.ttl ?? record.ttl;
        // undefined for providers without proxy support -> never treated as a change
        const expectedProxied = expected.proxied;

        // Check if update is needed
        const contentChanged = expectedContent && record.content !== expectedContent;
        const ttlChanged = record.ttl !== expectedTtl;
        const proxiedChanged = expectedProxied !== undefined && record.proxied !== expectedProxied;

        if (!contentChanged && !ttlChanged && !proxiedChanged) {
          result.unchanged++;
          continue;
        }

        // Log what's changing
        if (contentChanged) {
          result.details.push({
            hostname: record.name,
            field: 'content',
            oldValue: record.content,
            newValue: expectedContent,
          });
          this.logger.info(
            { hostname: record.name, oldContent: record.content, newContent: expectedContent },
            'Updating record content'
          );
        }
        if (ttlChanged) {
          result.details.push({
            hostname: record.name,
            field: 'ttl',
            oldValue: String(record.ttl),
            newValue: String(expectedTtl),
          });
        }

        if (proxiedChanged) {
          result.details.push({
            hostname: record.name,
            field: 'proxied',
            oldValue: String(record.proxied),
            newValue: String(expectedProxied),
          });
        }

        // Update at provider; keep the returned id (content-derived ids change with content)
        const updated = record.externalId
          ? await provider.updateRecord(record.externalId, {
              type: record.type as DNSRecordType,
              name: record.name,
              content: expectedContent,
              ttl: expectedTtl,
              ...(expectedProxied !== undefined && { proxied: expectedProxied }),
            })
          : undefined;

        // Update in database
        await db
          .update(dnsRecords)
          .set({
            externalId: updated?.id ?? record.externalId,
            content: expectedContent,
            ttl: expectedTtl,
            proxied: expectedProxied ?? record.proxied,
            lastSyncedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(dnsRecords.id, record.id));

        result.updated++;
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        this.logger.error({ hostname: record.name, error: errorMessage }, 'Failed to re-sync record');
        result.errors++;
      }
    }

    this.logger.info(
      { total: result.total, updated: result.updated, unchanged: result.unchanged, errors: result.errors },
      'Force re-sync completed'
    );

    return result;
  }

  /**
   * Find provider by name (case-insensitive)
   */
  getProviderByName(name: string): { id: string; provider: DNSProvider } | undefined {
    const lowerName = name.toLowerCase();
    for (const [id, provider] of this.providerInstances) {
      if (provider.getProviderName().toLowerCase() === lowerName) {
        return { id, provider };
      }
    }
    return undefined;
  }

  /**
   * Find provider that manages a given hostname based on zone
   * Returns the single best match (most specific zone)
   */
  getProviderForZone(hostname: string): { id: string; provider: DNSProvider } | undefined {
    const matches = this.getProvidersForZone(hostname);
    return matches.length > 0 ? matches[0] : undefined;
  }

  /**
   * Find ALL providers that can manage a given hostname based on zone
   * Returns providers sorted by zone specificity (most specific first)
   */
  getProvidersForZone(hostname: string): Array<{ id: string; provider: DNSProvider }> {
    const lowerHostname = hostname.toLowerCase();
    const matches: Array<{ id: string; provider: DNSProvider; zoneLength: number }> = [];

    for (const [id, provider] of this.providerInstances) {
      const zone = provider.getZoneName()?.toLowerCase();
      if (!zone) continue;

      // Check if hostname ends with the zone or equals the zone
      if (lowerHostname === zone || lowerHostname.endsWith(`.${zone}`)) {
        matches.push({ id, provider, zoneLength: zone.length });
      }
    }

    // Sort by zone length descending (most specific first)
    matches.sort((a, b) => b.zoneLength - a.zoneLength);

    return matches.map(m => ({ id: m.id, provider: m.provider }));
  }

  /**
   * Determine which providers should handle a hostname based on labels
   * Supports:
   *   - dns.provider=<name> (single provider by name)
   *   - dns.provider.id=<uuid> (single provider by ID)
   *   - dns.providers=all (broadcast to all enabled providers)
   *   - dns.providers=cloudflare,technitium (broadcast to specific providers)
   *   - No label: auto-detect by zone, fallback to default
   */
  getProvidersForHostname(
    hostname: string,
    labels: Record<string, string>,
    labelPrefix: string
  ): Array<{ id: string; provider: DNSProvider }> {
    return this.routeHostname(hostname, labels, labelPrefix).targets;
  }

  /**
   * Same as getProvidersForHostname, plus how the providers were chosen (for the decision trace).
   */
  private routeHostname(
    hostname: string,
    labels: Record<string, string>,
    labelPrefix: string
  ): { targets: Array<{ id: string; provider: DNSProvider }>; via: RoutingVia } {
    const results: Array<{ id: string; provider: DNSProvider }> = [];
    const lowerHostname = hostname.toLowerCase();

    // Check for broadcast mode: dns.providers=all or dns.providers=name1,name2
    const broadcastKey = `${labelPrefix}providers`;
    const broadcastValue = labels[broadcastKey];

    if (broadcastValue) {
      if (broadcastValue.toLowerCase() === 'all') {
        // Broadcast to ALL enabled providers
        for (const [id, provider] of this.providerInstances) {
          results.push({ id, provider });
        }
        this.logger.debug({ hostname, mode: 'broadcast-all', count: results.length }, 'Broadcasting to all providers');
        return { targets: results, via: 'label_providers' };
      } else {
        // Broadcast to specific providers (comma-separated names)
        const providerNames = broadcastValue.split(',').map((n) => n.trim().toLowerCase());
        for (const name of providerNames) {
          const found = this.getProviderByName(name);
          if (found) {
            results.push(found);
          } else {
            this.logger.warn({ hostname, providerName: name }, 'Broadcast provider not found');
          }
        }
        if (results.length > 0) {
          this.logger.debug({ hostname, mode: 'broadcast-specific', providers: providerNames }, 'Broadcasting to specific providers');
          return { targets: results, via: 'label_providers' };
        }
      }
    }

    // Check for single provider override by ID
    const providerIdKey = `${labelPrefix}provider.id`;
    const providerIdValue = labels[providerIdKey];
    if (providerIdValue) {
      const provider = this.providerInstances.get(providerIdValue);
      if (provider) {
        this.logger.debug({ hostname, providerId: providerIdValue }, 'Using provider by ID label');
        return { targets: [{ id: providerIdValue, provider }], via: 'label_provider_id' };
      } else {
        this.logger.warn({ hostname, providerId: providerIdValue }, 'Provider ID from label not found');
      }
    }

    // Check for single provider override by name
    const providerKey = `${labelPrefix}provider`;
    const providerName = labels[providerKey];
    if (providerName) {
      const found = this.getProviderByName(providerName);
      if (found) {
        this.logger.debug({ hostname, providerName }, 'Using provider by name label');
        return { targets: [found], via: 'label_provider' };
      } else {
        this.logger.warn({ hostname, providerName }, 'Provider name from label not found');
      }
    }

    // Get routing mode from config
    const routingMode = this.config.app.dnsRoutingMode;

    // If default-only mode, skip zone matching entirely
    if (routingMode === 'default-only') {
      if (this.defaultProviderId) {
        const defaultProvider = this.providerInstances.get(this.defaultProviderId);
        if (defaultProvider) {
          this.logger.debug({ hostname, providerId: this.defaultProviderId, mode: 'default-only' }, 'Using default provider (default-only mode)');
          return { targets: [{ id: this.defaultProviderId, provider: defaultProvider }], via: 'default_only' };
        }
      }
      this.logger.warn({ hostname }, 'No default provider configured (default-only mode)');
      return { targets: [], via: 'none' };
    }

    // Auto-detect by zone (for 'auto' and 'auto-with-fallback' modes)
    const multiProviderSameZone = this.config.app.dnsMultiProviderSameZone;
    const zoneMatches = this.getProvidersForZone(hostname);

    if (zoneMatches.length > 0) {
      if (multiProviderSameZone) {
        // Return ALL matching providers
        this.logger.debug(
          { hostname, count: zoneMatches.length },
          'Auto-routed to multiple providers'
        );
        return { targets: zoneMatches, via: 'zone_all' };
      } else {
        // Return only the best match (most specific zone)
        const bestMatch = zoneMatches[0]!; // Safe: we checked length > 0
        this.logger.debug(
          { hostname, provider: bestMatch.provider.getProviderName() },
          'Auto-routed to provider'
        );
        return { targets: [bestMatch], via: 'zone' };
      }
    }

    // No matching zone - check if we should fallback to default
    // IMPORTANT: Fallback should only apply if hostname can be a valid record in the default provider's zone
    if (routingMode === 'auto-with-fallback' && this.defaultProviderId) {
      const defaultProvider = this.providerInstances.get(this.defaultProviderId);
      if (defaultProvider) {
        const defaultZone = defaultProvider.getZoneName()?.toLowerCase();
        // Only fallback if hostname ends with the default provider's zone
        // This prevents creating invalid cross-zone records
        if (defaultZone && (lowerHostname === defaultZone || lowerHostname.endsWith(`.${defaultZone}`))) {
          this.logger.debug({ hostname, provider: defaultProvider.getProviderName() }, 'Using fallback provider');
          return { targets: [{ id: this.defaultProviderId, provider: defaultProvider }], via: 'fallback' };
        } else {
          this.logger.debug({ hostname }, 'Hostname does not match default provider zone');
        }
      }
    }

    // No matching zone and no fallback - skip this hostname (only log at debug, this is normal)
    this.logger.debug({ hostname }, 'No matching provider zone');
    return { targets: [], via: 'none' };
  }

  /**
   * Setup event subscriptions
   */
  private setupEventSubscriptions(): void {
    // Subscribe to Traefik router updates
    eventBus.subscribe(EventTypes.TRAEFIK_ROUTERS_UPDATED, async (data) => {
      const { hostnames, containerLabels, origins } = data;
      await this.processHostnames(hostnames, containerLabels, origins);
    });
  }

  /**
   * Process a list of hostnames and ensure DNS records exist
   * Supports multi-provider routing based on zones and labels
   */
  async processHostnames(
    hostnames: string[],
    containerLabels: Record<string, Record<string, string>>,
    origins: Record<string, HostnameOrigin[]> = {}
  ): Promise<{ stats: DNSManagerStats; processedHostnames: ProcessedHostname[] }> {
    // One sync at a time, in the order they were requested
    // Rules cannot change between reading them and the last write of a sync
    const run = this.syncQueue.then(() => withExclusionLock(() => this.runSync(hostnames, containerLabels, origins)));
    this.syncQueue = run.catch(() => undefined);
    return run;
  }

  /** Resolves once every sync requested so far has finished. */
  async whenIdle(): Promise<void> {
    await this.syncQueue;
  }

  private async runSync(
    hostnames: string[],
    containerLabels: Record<string, Record<string, string>>,
    origins: Record<string, HostnameOrigin[]>
  ): Promise<{ stats: DNSManagerStats; processedHostnames: ProcessedHostname[] }> {
    this.syncCount++;
    const traces = new Map<string, HostnameTrace>();
    const originsByFqdn = new Map<string, HostnameOrigin[]>();
    // Published targets by provider:fqdn:type, so batch outcomes can be written back
    const publishedTargets = new Map<string, TargetTrace>();

    // Detect if hostnames changed since last sync
    const currentHostnamesSet = new Set(hostnames);
    const hostnamesChanged = this.hasHostnamesChanged(currentHostnamesSet);

    // Only log hostname details when they change or on first sync
    if (hostnamesChanged || this.syncCount === 1) {
      const added = hostnames.filter(h => !this.previousHostnames.has(h));
      const removed = Array.from(this.previousHostnames).filter(h => !currentHostnamesSet.has(h));
      const isInitialSync = this.previousHostnames.size === 0;

      if (added.length > 0 || removed.length > 0) {
        if (isInitialSync) {
          // First sync - just report what was found, not "changes"
          this.logger.info(
            { total: hostnames.length },
            'Initial sync complete'
          );
        } else {
          // Subsequent syncs - report actual changes
          this.logger.info(
            { total: hostnames.length, added: added.length, removed: removed.length },
            'Hostname changes detected'
          );
          if (added.length > 0 && added.length <= 5) {
            this.logger.info({ hostnames: added }, 'New hostnames');
          }
          if (removed.length > 0 && removed.length <= 5) {
            this.logger.info({ hostnames: removed }, 'Removed hostnames');
          }
        }
      }
      this.previousHostnames = currentHostnamesSet;
      this.lastLoggedHostnameCount = hostnames.length;
    }

    // Reset stats
    this.resetStats();

    const processedHostnames: ProcessedHostname[] = [];
    const labelPrefix = this.config.docker.labelPrefix;

    // Group records by provider
    const providerGroups = new Map<string, ProviderRecordGroup>();
    const tunnelManagedHostnames = new Set<string>();
    // Hostnames whose tunnel routing failed this cycle: keep their existing DNS records
    // (neither orphan nor delete them) until routing succeeds or the hostname disappears.
    const tunnelFailedHostnames = new Set<string>();
    const tunnelManager = this.getTunnelManager();
    const recordLabels = new Map<string, Record<string, string>>();

    // Records auto-sync must leave alone: explicitly unclaimed by a user, or created via the API
    const handsOff = new Set(
      (await getDatabase()
        .select({ providerId: dnsRecords.providerId, name: dnsRecords.name, type: dnsRecords.type })
        .from(dnsRecords)
        .where(or(eq(dnsRecords.ownership, 'released'), eq(dnsRecords.source, 'api'))))
        .map((r) => `${r.providerId}:${r.name.toLowerCase()}:${r.type}`)
    );

    const { globalPatterns: exclusionPatterns, providerRules } = await this.getExclusionPolicy();
    const excludedThisSync = new Map<string, string>();

    for (const hostname of hostnames) {
      const trace: HostnameTrace = {
        hostname: hostname.toLowerCase(),
        decision: 'skipped',
        reason: '',
        routing: { via: 'none' },
        targets: [],
        origins: origins[hostname] ?? [],
        labels: pickPrefixed(containerLabels[hostname] ?? {}, labelPrefix),
      };
      traces.set(trace.hostname, trace);
      try {
        this.stats.total++;

        // Excluded hostnames are never published, from any source (checked before labels/tunnels)
        const rawExclusion = this.matchExclusion(hostname, exclusionPatterns);
        if (rawExclusion) {
          excludedThisSync.set(hostname, rawExclusion);
          trace.decision = 'excluded';
          trace.pattern = rawExclusion;
          this.stats.skipped++;
          continue;
        }

        // Get labels for this hostname
        const labels = containerLabels[hostname] ?? {};

        // Check if we should manage this hostname
        if (!this.shouldManageHostname(hostname, labels, labelPrefix)) {
          trace.decision = labels[`${labelPrefix}skip`]?.toLowerCase() === 'true' ? 'skip_label' : 'not_managed';
          this.stats.skipped++;
          continue;
        }

        // onlyTo rules pick the providers themselves and are never widened by a tunnel
        const hostPolicy = providerPolicyFor(hostname, providerRules);
        if (hostPolicy.onlyTo) {
          trace.onlyTo = { patterns: hostPolicy.onlyTo.patterns, providerIds: [...hostPolicy.onlyTo.providerIds] };
        }

        // Check for tunnel configuration before normal DNS processing
        const tunnelConfig = tunnelManager ? this.resolveTunnelConfig(hostname, labels, labelPrefix) : null;
        if (tunnelManager && tunnelConfig) {
          trace.tunnel = { name: tunnelConfig.tunnelName, service: tunnelConfig.service };
          // The tunnel writes a CNAME at its own provider: rules for that provider apply to it,
          // checked on the FQDN so short names match zone patterns. A tunnel-routed name the rules
          // keep off the tunnel's provider is published nowhere: it never falls back to a direct
          // record, which would point at the origin instead of the tunnel.
          const tunnelProviderId = tunnelManager.getProviderId();
          const tunnelFqdn = this.tunnelFqdn(hostname, tunnelProviderId);
          const tunnelForbiddenBy = tunnelProviderId
            ? ruleForbidding(tunnelFqdn, tunnelProviderId, providerRules) ??
              ruleForbidding(hostname, tunnelProviderId, providerRules)
            : undefined;
          if (tunnelForbiddenBy) {
            if (!trace.onlyTo) {
              const fqdnPolicy = providerPolicyFor(tunnelFqdn, providerRules);
              if (fqdnPolicy.onlyTo) {
                trace.onlyTo = { patterns: fqdnPolicy.onlyTo.patterns, providerIds: [...fqdnPolicy.onlyTo.providerIds] };
              }
            }
            trace.decision = 'no_allowed_provider';
            trace.pattern = tunnelForbiddenBy;
            trace.routing = { via: 'tunnel' };
            trace.targets.push({
              providerId: tunnelProviderId!,
              fqdn: tunnelFqdn.toLowerCase(),
              decision: 'not_allowed',
              pattern: tunnelForbiddenBy,
            });
            this.stats.skipped++;
            continue;
          }
          {
            try {
              await tunnelManager.ensureIngressRule(
                tunnelConfig.tunnelName,
                hostname,
                tunnelConfig.service,
                {
                  path: tunnelConfig.path,
                  noTLSVerify: tunnelConfig.noTLSVerify,
                  httpHostHeader: tunnelConfig.httpHostHeader,
                }
              );
              tunnelManagedHostnames.add(hostname.toLowerCase());
              trace.decision = 'tunnel';
              this.logger.debug({ hostname, tunnel: tunnelConfig.tunnelName }, 'Hostname routed through tunnel');
            } catch (error) {
              this.logger.error({ error, hostname, tunnel: tunnelConfig.tunnelName }, 'Failed to ensure tunnel ingress rule');
              this.stats.errors++;
              trace.decision = 'tunnel_failed';
              tunnelFailedHostnames.add(hostname.toLowerCase());
              for (const p of this.providerInstances.values()) {
                tunnelFailedHostnames.add(this.ensureFqdn(hostname, p.getZoneName()).toLowerCase());
              }
            }
            continue; // Skip normal DNS processing
          }
        }

        // Determine which providers should handle this hostname
        const routed = hostPolicy.onlyTo
          ? { targets: this.routeOnlyTo(hostname, hostPolicy.onlyTo.providerIds), via: 'rule_only_to' as const }
          : this.routeHostname(hostname, labels, labelPrefix);
        const targetProviders = routed.targets;
        trace.routing = { via: routed.via };

        if (targetProviders.length === 0) {
          // Fail closed: an onlyTo rule with no available provider publishes nowhere
          trace.decision = hostPolicy.onlyTo ? 'no_allowed_provider' : 'no_provider';
          this.stats.skipped++;
          continue;
        }

        // Process for each target provider
        for (const { id: providerId, provider } of targetProviders) {
          const providerZone = provider.getZoneName();

          // Create fully qualified domain name
          const fqdn = this.ensureFqdn(hostname, providerZone);

          // Short names become FQDNs per provider zone: check the exclusion list again
          const fqdnExclusion = this.matchExclusion(fqdn, exclusionPatterns);
          if (fqdnExclusion) {
            excludedThisSync.set(fqdn, fqdnExclusion);
            trace.targets.push({ providerId, fqdn: fqdn.toLowerCase(), decision: 'excluded', pattern: fqdnExclusion });
            this.stats.skipped++;
            continue;
          }

          const forbiddenBy = ruleForbidding(fqdn, providerId, providerRules);
          if (forbiddenBy) {
            trace.targets.push({ providerId, fqdn: fqdn.toLowerCase(), decision: 'not_allowed', pattern: forbiddenBy });
            this.stats.skipped++;
            continue;
          }

          // Extract DNS config from labels (provider-specific content if needed)
          const recordConfig = this.extractDnsConfig(fqdn, labels, labelPrefix, provider);
          recordLabels.set(`${providerId}:${fqdn.toLowerCase()}`, labels);

          // Skip records marked for skipping (e.g., self-referencing CNAMEs)
          if (recordConfig.content === '__SKIP__') {
            trace.targets.push({ providerId, fqdn: fqdn.toLowerCase(), decision: 'self_reference' });
            this.stats.skipped++;
            continue;
          }

          const expected = {
            type: recordConfig.type,
            content: recordConfig.content,
            ...(recordConfig.ttl !== undefined ? { ttl: recordConfig.ttl } : {}),
            ...(recordConfig.proxied !== undefined ? { proxied: recordConfig.proxied } : {}),
          };

          if (handsOff.has(`${providerId}:${fqdn.toLowerCase()}:${recordConfig.type}`)) {
            this.logger.debug({ fqdn, type: recordConfig.type, providerId }, 'Skipping record released by user or created via API');
            trace.targets.push({ providerId, fqdn: fqdn.toLowerCase(), decision: 'hands_off', expected });
            this.stats.skipped++;
            continue;
          }

          const target: TargetTrace = { providerId, fqdn: fqdn.toLowerCase(), decision: 'publish', expected, outcome: 'pending' };
          originsByFqdn.set(fqdn.toLowerCase(), trace.origins);
          trace.targets.push(target);
          publishedTargets.set(`${providerId}:${fqdn.toLowerCase()}:${recordConfig.type}`, target);

          // Add to provider group
          if (!providerGroups.has(providerId)) {
            providerGroups.set(providerId, {
              provider,
              providerId,
              records: [],
            });
          }
          providerGroups.get(providerId)!.records.push(recordConfig);

          processedHostnames.push({
            hostname: fqdn,
            recordType: recordConfig.type,
            content: recordConfig.content,
            providerId,
          });
        }
        trace.decision = summarizeTargets(trace.targets);
        // A short name excluded only once expanded to an FQDN: name the pattern at hostname level
        if (trace.decision === 'excluded' && !trace.pattern) trace.pattern = trace.targets[0]?.pattern;
      } catch (error) {
        this.stats.errors++;
        trace.decision = 'error';
        trace.reason = error instanceof Error ? error.message : String(error);
        this.logger.error({ error, hostname }, 'Error processing hostname');
      }
    }

    this.originsByFqdn = originsByFqdn;

    // Process each provider's records
    for (const [providerId, group] of providerGroups) {
      if (group.records.length === 0) continue;

      this.logger.debug(
        { providerId, providerName: group.provider.getProviderName(), recordCount: group.records.length },
        'Processing records for provider'
      );

      try {
        const result = await group.provider.batchEnsureRecords(group.records);
        this.updateStatsFromBatchResult(result);
        recordBatchOutcomes(publishedTargets, providerId, result);

        // Track records in database
        await this.trackRecords(result, providerId);

        // Only when something changed, or the set of failures changed: polls run every minute,
        // so a record that keeps failing must not send the same event each time
        const errors = result.errors.map((e) => `${e.record.name} (${e.record.type}): ${e.error}`);
        const errorKey = errors.join('\n');
        const errorsChanged = errorKey !== (this.lastSyncErrors.get(providerId) ?? '');
        this.lastSyncErrors.set(providerId, errorKey);
        if (result.created.length + result.updated.length > 0 || errorsChanged) {
          eventBus.publish(EventTypes.DNS_SYNC_COMPLETED, {
            providerId,
            recordsProcessed: group.records.length,
            recordsCreated: result.created.length,
            recordsUpdated: result.updated.length,
            recordsDeleted: 0,
            errors,
          });
        }
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        const errorStack = error instanceof Error ? error.stack : undefined;
        this.logger.error(
          { providerId, providerName: group.provider.getProviderName(), recordCount: group.records.length },
          `Error processing records for provider: ${errorMessage}`
        );
        if (errorStack) {
          this.logger.debug({ stack: errorStack }, 'Error stack trace');
        }
        this.stats.errors += group.records.length;
        for (const record of group.records) {
          const target = publishedTargets.get(`${providerId}:${record.name.toLowerCase()}:${record.type}`);
          if (target) {
            target.outcome = 'failed';
            target.error = errorMessage;
          }
        }
      }
    }

    for (const trace of traces.values()) {
      if (!trace.reason) trace.reason = describeDecision(trace);
    }
    const previousTrace = this.lastTrace;
    this.lastTrace = { syncedAt: new Date(), hostnames: traces };
    publishDecisionChanges(previousTrace, this.lastTrace);

    this.lastRecordLabels = recordLabels;

    if (excludedThisSync.size > 0) {
      this.logger.debug(
        { count: excludedThisSync.size, excluded: Object.fromEntries(excludedThisSync) },
        'Skipped excluded hostnames'
      );
    }

    // Log stats
    this.logStats();

    // Records a provider rule now forbids: removed after the grace period when the option is on
    await this.handleForbiddenRecords(exclusionPatterns, providerRules);

    // Cleanup orphaned records if enabled (check all providers)
    // Read from SettingsService (database-persisted) rather than ConfigManager (env-only)
    const cleanupEnabled = getSettingsService().get<boolean>('cleanup_orphaned');
    if (cleanupEnabled && (processedHostnames.length > 0 || tunnelManagedHostnames.size > 0)) {
      await this.cleanupOrphanedRecords(processedHostnames, tunnelFailedHostnames, exclusionPatterns, providerRules);

      // Also cleanup orphaned tunnel ingress rules
      // Always run when tunnel manager exists — even with 0 active tunnel hostnames,
      // we need to mark/remove previously auto-managed rules that are now orphaned
      if (tunnelManager) {
        const gracePeriodMinutes = getSettingsService().get<number>('cleanup_grace_period');
        await tunnelManager.cleanupOrphanedIngressRules(
          tunnelManagedHostnames,
          gracePeriodMinutes,
          (name) => {
            // Excluded names, and names a rule keeps off the tunnel's provider, are left alone
            if (findExclusionMatch(name, exclusionPatterns) !== undefined) return true;
            const tunnelProviderId = tunnelManager.getProviderId();
            if (!tunnelProviderId) return false;
            return (
              ruleForbidding(this.tunnelFqdn(name, tunnelProviderId), tunnelProviderId, providerRules) !== undefined ||
              ruleForbidding(name, tunnelProviderId, providerRules) !== undefined
            );
          }
        );
      }
    }

    // Publish event
    eventBus.publish(EventTypes.DNS_RECORDS_UPDATED, {
      stats: this.stats,
      processedHostnames: processedHostnames.map((h) => h.hostname),
    });

    return { stats: this.stats, processedHostnames };
  }

  /**
   * Get TunnelManager from ServiceContainer (lazy resolution)
   * Returns null if TunnelManager is not available or not initialized
   */
  private getTunnelManager(): TunnelManager | null {
    try {
      if (!container.isInstantiated(ServiceTokens.TUNNEL_MANAGER)) {
        return null;
      }
      const tm = container.resolveSync<TunnelManager>(ServiceTokens.TUNNEL_MANAGER);
      return tm.isTunnelSupportAvailable() ? tm : null;
    } catch {
      return null;
    }
  }

  /**
   * Resolve tunnel configuration for a hostname based on settings and labels
   * Returns null if the hostname should use normal DNS processing
   */
  private resolveTunnelConfig(
    hostname: string,
    labels: Record<string, string>,
    labelPrefix: string
  ): ResolvedTunnelConfig | null {
    const settingsService = getSettingsService();
    const tunnelMode = settingsService.get<string>('tunnel_mode');

    // Step 1: If mode is off, always return null (normal DNS)
    if (tunnelMode === 'off') {
      return null;
    }

    const tunnelLabel = labels[`${labelPrefix}tunnel`];
    const tunnelServiceLabel = labels[`${labelPrefix}tunnel.service`];
    const tunnelPathLabel = labels[`${labelPrefix}tunnel.path`];
    const tunnelNoTLSVerifyLabel = labels[`${labelPrefix}tunnel.notlsverify`];
    const tunnelHttpHostHeaderLabel = labels[`${labelPrefix}tunnel.httphostheader`];

    let tunnelName: string | undefined;
    let service: string | undefined;

    if (tunnelMode === 'all') {
      // Step 3: mode=all — all hostnames go through tunnel unless opted out
      if (tunnelLabel?.toLowerCase() === 'false') {
        return null; // Opt-out
      }

      // tunnelName from label (if not "true"/"false") or default setting
      if (tunnelLabel && tunnelLabel.toLowerCase() !== 'true' && tunnelLabel.toLowerCase() !== 'false') {
        tunnelName = tunnelLabel;
      } else {
        tunnelName = settingsService.get<string>('default_tunnel') || undefined;
      }

      // service from label or default setting
      service = tunnelServiceLabel || settingsService.get<string>('default_tunnel_service') || undefined;
    } else if (tunnelMode === 'labeled') {
      // Step 4: mode=labeled — only containers with dns.tunnel label
      if (!tunnelLabel) {
        return null; // No label, normal DNS
      }

      // tunnelName from label (if not "true") or default setting
      if (tunnelLabel.toLowerCase() !== 'true') {
        tunnelName = tunnelLabel;
      } else {
        tunnelName = settingsService.get<string>('default_tunnel') || undefined;
      }

      // service from label or default setting
      service = tunnelServiceLabel || settingsService.get<string>('default_tunnel_service') || undefined;
    }

    // Step 5: If tunnelName or service missing, warn and fall through to normal DNS
    if (!tunnelName || !service) {
      if (tunnelMode === 'labeled' && tunnelLabel) {
        // Only warn if the user explicitly labeled for tunnel but config is incomplete
        this.logger.warn(
          { hostname, tunnelName, service, tunnelMode },
          'Tunnel config incomplete (missing tunnel name or service), falling through to normal DNS'
        );
      }
      return null;
    }

    // Step 6: Return config object
    const config: ResolvedTunnelConfig = { tunnelName, service };
    if (tunnelPathLabel) {
      config.path = tunnelPathLabel;
    }
    if (tunnelNoTLSVerifyLabel?.toLowerCase() === 'true') {
      config.noTLSVerify = true;
    }
    if (tunnelHttpHostHeaderLabel) {
      config.httpHostHeader = tunnelHttpHostHeaderLabel;
    }

    return config;
  }

  /**
   * Current exclusions: patterns excluded everywhere (the list plus EXCLUDED_HOSTNAMES) and
   * per-provider rules (onlyTo / excludeFrom).
   */
  /**
   * The provider rule that forbids routing this name through a tunnel (the tunnel writes its
   * CNAME at its own provider), or undefined when it is allowed. Used for manual ingress rules.
   */
  async tunnelRuleBlocking(hostname: string): Promise<string | undefined> {
    const tunnelProviderId = this.getTunnelManager()?.getProviderId();
    if (!tunnelProviderId) return undefined;
    const { providerRules } = await this.getExclusionPolicy();
    return (
      ruleForbidding(this.tunnelFqdn(hostname, tunnelProviderId), tunnelProviderId, providerRules) ??
      ruleForbidding(hostname, tunnelProviderId, providerRules)
    );
  }

  /** The name a tunnel writes at its provider: short names get that provider's zone. */
  private tunnelFqdn(hostname: string, tunnelProviderId: string | null): string {
    const zone = tunnelProviderId ? this.providerInstances.get(tunnelProviderId)?.getZoneName() : undefined;
    return zone ? this.ensureFqdn(hostname, zone) : hostname;
  }

  private async getExclusionPolicy(): Promise<{ globalPatterns: string[]; providerRules: ProviderRule[] }> {
    const { invalid } = envExclusions();
    const invalidKey = invalid.join(',');
    if (invalid.length > 0 && invalidKey !== this.lastInvalidExclusionWarning) {
      this.logger.warn({ invalid }, 'Ignoring invalid pattern(s) in EXCLUDED_HOSTNAMES');
    }
    this.lastInvalidExclusionWarning = invalidKey;
    return loadExclusionPolicy();
  }

  /**
   * Providers an onlyTo rule allows for this hostname: loaded (so enabled) and whose zone holds
   * the name. Routing labels, zones and fallback are ignored, so nothing can widen the set.
   */
  private routeOnlyTo(hostname: string, allowed: Set<string>): Array<{ id: string; provider: DNSProvider }> {
    const name = hostname.toLowerCase();
    const out: Array<{ id: string; provider: DNSProvider }> = [];
    for (const id of allowed) {
      const provider = this.providerInstances.get(id);
      if (!provider) continue;
      const zone = provider.getZoneName()?.toLowerCase();
      if (!zone) continue;
      if (!name.includes('.') || name === zone || name.endsWith(`.${zone}`)) out.push({ id, provider });
    }
    return out;
  }

  /**
   * Return the pattern excluding this hostname (or undefined). Announces each newly excluded
   * hostname once at info level.
   */
  private matchExclusion(hostname: string, patterns: string[]): string | undefined {
    const pattern = findExclusionMatch(hostname, patterns);
    if (pattern) {
      const key = hostname.toLowerCase();
      if (!this.announcedExclusions.has(key)) {
        this.announcedExclusions.add(key);
        this.logger.info({ hostname, pattern }, 'Hostname excluded: TrafegoDNS will not create, update or delete its records');
      }
    }
    return pattern;
  }

  /**
   * Check if a hostname should be managed
   */
  private shouldManageHostname(
    hostname: string,
    labels: Record<string, string>,
    labelPrefix: string
  ): boolean {
    const manageKey = `${labelPrefix}manage`;
    const skipKey = `${labelPrefix}skip`;

    // Check skip label first (takes precedence)
    if (labels[skipKey]?.toLowerCase() === 'true') {
      this.logger.debug({ hostname }, 'Skipping hostname (skip label)');
      return false;
    }

    // Check manage label
    const manageLabel = labels[manageKey]?.toLowerCase();
    const defaultManage = this.config.dnsDefaults.manage;

    if (!defaultManage && manageLabel !== 'true') {
      this.logger.debug({ hostname }, 'Not managing hostname (manage=false)');
      return false;
    }

    return true;
  }

  /**
   * Resolve default settings for a DNS record
   * Priority: label > provider-type-specific > provider-general > global-setting > env-var > builtin
   */
  private resolveRecordDefaults(
    recordType: DNSRecordType,
    provider?: DNSProvider
  ): ResolvedDefaults {
    const settingsService = getSettingsService();

    // Get provider settings if available
    const providerSettings = provider?.getSettings() as { defaults?: ProviderDefaults } | undefined;
    const providerDefaults = providerSettings?.defaults;
    const typeDefaults = providerDefaults?.byType?.[recordType];

    // Get env var defaults from ConfigManager
    const envDefaults = this.config.getRecordTypeDefaults(recordType);

    // Builtin defaults
    const BUILTIN = {
      recordType: 'CNAME' as DNSRecordType,
      content: '',
      ttl: 1,
      proxied: true,
      publicIp: '',
      publicIpv6: '',
    };

    // Resolve each setting with priority chain
    const result: ResolvedDefaults = {
      recordType: BUILTIN.recordType,
      content: BUILTIN.content,
      ttl: BUILTIN.ttl,
      proxied: BUILTIN.proxied,
      publicIp: BUILTIN.publicIp,
      publicIpv6: BUILTIN.publicIpv6,
      sources: {
        recordType: 'builtin',
        content: 'builtin',
        ttl: 'builtin',
        proxied: 'builtin',
      },
    };

    // Resolve recordType
    // 1. Provider type-specific (N/A for recordType)
    // 2. Provider general
    if (providerDefaults?.recordType !== undefined) {
      result.recordType = providerDefaults.recordType;
      result.sources.recordType = 'provider';
    }
    // 3. Global setting
    else {
      const globalType = settingsService.get('dns_default_type');
      if (globalType) {
        result.recordType = globalType as DNSRecordType;
        result.sources.recordType = 'global';
      }
      // 4. Env var (via ConfigManager dnsDefaults)
      else if (this.config.dnsDefaults.recordType) {
        result.recordType = this.config.dnsDefaults.recordType;
        result.sources.recordType = 'env';
      }
    }

    // Resolve content
    // 1. Provider type-specific
    if (typeDefaults?.content !== undefined && typeDefaults.content !== '') {
      result.content = typeDefaults.content;
      result.sources.content = 'provider-type';
    }
    // 2. Provider general
    else if (providerDefaults?.content !== undefined && providerDefaults.content !== '') {
      result.content = providerDefaults.content;
      result.sources.content = 'provider';
    }
    // 3. Global setting
    else {
      const globalContent = settingsService.get('dns_default_content');
      if (globalContent) {
        result.content = String(globalContent);
        result.sources.content = 'global';
      }
      // 4. Env var (via ConfigManager type defaults)
      else if (envDefaults.content) {
        result.content = envDefaults.content;
        result.sources.content = 'env';
      }
    }

    // Resolve TTL
    // First check if global override is enabled
    const globalTtlOverride = settingsService.get<boolean>('dns_default_ttl_override');
    const isGlobalOverrideEnabled = globalTtlOverride === true;

    // Get provider TTL constraints for clamping
    const providerInfo = provider?.getInfo();
    const ttlMin = providerInfo?.features?.ttlMin ?? 1;
    const ttlMax = providerInfo?.features?.ttlMax ?? 86400;

    // Helper to clamp TTL to provider limits
    const clampTtl = (ttl: number): number => Math.min(Math.max(ttl, ttlMin), ttlMax);

    if (isGlobalOverrideEnabled) {
      // Global override is enabled - use global TTL (clamped to provider limits)
      const globalTtl = settingsService.get('dns_default_ttl');
      if (globalTtl !== undefined) {
        const ttlValue = typeof globalTtl === 'number' ? globalTtl : parseInt(String(globalTtl), 10);
        result.ttl = clampTtl(ttlValue);
        result.sources.ttl = 'global';
      }
    } else {
      // Normal priority chain (provider-specific > provider-general > env > builtin)
      // 1. Provider type-specific
      if (typeDefaults?.ttl !== undefined) {
        result.ttl = clampTtl(typeDefaults.ttl);
        result.sources.ttl = 'provider-type';
      }
      // 2. Provider general
      else if (providerDefaults?.ttl !== undefined) {
        result.ttl = clampTtl(providerDefaults.ttl);
        result.sources.ttl = 'provider';
      }
      // 3. Env var (when global override is disabled, skip global setting)
      else if (envDefaults.ttl !== undefined) {
        result.ttl = clampTtl(envDefaults.ttl);
        result.sources.ttl = 'env';
      }
      // 4. Provider type default (from provider info)
      else if (providerInfo?.features?.ttlMin !== undefined) {
        // Use provider's recommended default (ttlMin for Cloudflare=1=auto, or a sensible value)
        const providerDefault = providerInfo.features.ttlMin === 1 ? 1 : Math.max(300, providerInfo.features.ttlMin);
        result.ttl = providerDefault;
        result.sources.ttl = 'builtin';
      }
    }

    // Resolve proxied
    // 1. Provider type-specific
    if (typeDefaults?.proxied !== undefined) {
      result.proxied = typeDefaults.proxied;
      result.sources.proxied = 'provider-type';
    }
    // 2. Provider general
    else if (providerDefaults?.proxied !== undefined) {
      result.proxied = providerDefaults.proxied;
      result.sources.proxied = 'provider';
    }
    // 3. Global setting
    else {
      const globalProxied = settingsService.get<boolean>('dns_default_proxied');
      if (globalProxied !== undefined) {
        result.proxied = globalProxied;
        result.sources.proxied = 'global';
      }
      // 4. Env var
      else if (envDefaults.proxied !== undefined) {
        result.proxied = envDefaults.proxied;
        result.sources.proxied = 'env';
      }
    }

    // Resolve publicIp (for A records)
    // 1. Provider setting
    if (providerDefaults?.publicIp) {
      result.publicIp = providerDefaults.publicIp;
    }
    // 2. Global / auto-detected
    else {
      result.publicIp = this.config.getPublicIPSync() ?? '';
    }

    // Resolve publicIpv6 (for AAAA records)
    // 1. Provider setting
    if (providerDefaults?.publicIpv6) {
      result.publicIpv6 = providerDefaults.publicIpv6;
    }
    // 2. Global / auto-detected
    else {
      result.publicIpv6 = this.config.getPublicIPv6Sync() ?? '';
    }

    return result;
  }

  /**
   * Extract DNS configuration from container labels
   * Uses the new settings resolution hierarchy for defaults
   */
  private extractDnsConfig(
    fqdn: string,
    labels: Record<string, string>,
    labelPrefix: string,
    provider?: DNSProvider
  ): DNSRecordCreateInput {
    // Get record type from label or resolved defaults
    const typeKey = `${labelPrefix}type`;
    const labelType = labels[typeKey]?.toUpperCase() as DNSRecordType | undefined;

    // Resolve all defaults for this provider/type combination
    // If type specified in label, use that for type-specific resolution
    const tempType = labelType ?? 'CNAME'; // Use CNAME as temp for initial resolution
    const defaults = this.resolveRecordDefaults(tempType, provider);

    // Final record type: label > resolved default
    const type = labelType ?? defaults.recordType;

    // Re-resolve if type changed (to get correct type-specific defaults)
    const finalDefaults = (type !== tempType) ? this.resolveRecordDefaults(type, provider) : defaults;

    // Get content from label or use resolved defaults
    const contentKey = `${labelPrefix}content`;
    let content = labels[contentKey];

    // Apply content defaults based on record type
    if (!content) {
      if (type === 'A') {
        // Use provider-specific or global public IP
        content = finalDefaults.publicIp;
      } else if (type === 'AAAA') {
        // Use provider-specific or global public IPv6
        content = finalDefaults.publicIpv6;
      } else if (type === 'CNAME') {
        // Use resolved default content, or fall back to zone name
        content = finalDefaults.content || provider?.getZoneName() || this.getDefaultProvider()?.getZoneName() || '';

        // Check for self-referencing CNAME (apex domain)
        if (fqdn.toLowerCase() === content.toLowerCase()) {
          this.logger.debug({ hostname: fqdn }, 'Apex domain detected, skipping self-referencing CNAME');
          content = '__SKIP__'; // Special marker to skip this record
        }
      } else {
        // For other types (MX, TXT, SRV, CAA, NS) use resolved default
        content = finalDefaults.content;
      }
    }

    // Check for hostname overrides (persistent per-hostname settings)
    const override = this.getHostnameOverride(fqdn);
    if (override) {
      this.logger.debug({ hostname: fqdn, override }, 'Applying hostname override');
    }

    // Build record config with override support
    // Priority: label > override > default
    const ttlLabel = labels[`${labelPrefix}ttl`];
    const config: DNSRecordCreateInput = {
      type,
      name: fqdn,
      content: override?.content ?? content,
      ttl: ttlLabel !== undefined
        ? parseInt(ttlLabel, 10)
        : (override?.ttl ?? finalDefaults.ttl),
    };

    // Add proxied for supported types (Cloudflare only)
    // Priority: label > override > default
    // Only set proxied if provider supports it (to avoid false update detections)
    const providerSupportsProxied = provider?.getInfo().features.proxied === true;
    if (['A', 'AAAA', 'CNAME'].includes(type) && providerSupportsProxied) {
      const proxiedKey = `${labelPrefix}proxied`;
      const proxiedLabel = labels[proxiedKey];
      if (proxiedLabel !== undefined) {
        // Label has highest priority
        config.proxied = proxiedLabel.toLowerCase() === 'true';
      } else if (override?.proxied !== undefined && override?.proxied !== null) {
        // Override is second priority
        config.proxied = override.proxied;
      } else {
        // Fall back to defaults
        config.proxied = finalDefaults.proxied;
      }
    }

    // Add priority for MX/SRV (use env defaults for these special fields)
    const envDefaults = this.config.getRecordTypeDefaults(type);
    if (type === 'MX' || type === 'SRV') {
      config.priority = parseInt(labels[`${labelPrefix}priority`] ?? String(envDefaults.priority ?? 10), 10);
    }

    // Add SRV-specific fields
    if (type === 'SRV') {
      config.weight = parseInt(labels[`${labelPrefix}weight`] ?? String(envDefaults.weight ?? 1), 10);
      config.port = parseInt(labels[`${labelPrefix}port`] ?? String(envDefaults.port ?? 80), 10);
    }

    // Add CAA-specific fields
    if (type === 'CAA') {
      config.flags = parseInt(labels[`${labelPrefix}flags`] ?? String(envDefaults.flags ?? 0), 10);
      config.tag = labels[`${labelPrefix}tag`] ?? envDefaults.tag ?? 'issue';
    }

    return config;
  }

  /**
   * Track DNS records in database
   */
  private async trackRecords(result: BatchResult, providerId: string): Promise<void> {
    const db = getDatabase();
    const now = new Date();
    const provider = this.providerInstances.get(providerId);

    // Track created records
    for (const record of result.created) {
      // Check if record already exists in database (prevent duplicates)
      const existingByNameType = await db
        .select({ id: dnsRecords.id })
        .from(dnsRecords)
        .where(
          and(
            eq(dnsRecords.providerId, providerId),
            eq(dnsRecords.name, record.name),
            eq(dnsRecords.type, record.type)
          )
        )
        .limit(1);

      if (existingByNameType.length > 0) {
        // Update existing record instead of creating duplicate
        await db
          .update(dnsRecords)
          .set({
            externalId: record.id,
            content: record.content,
            ttl: record.ttl,
            proxied: record.proxied,
            priority: record.priority,
            lastSyncedAt: now,
            orphanedAt: null,
          })
          .where(eq(dnsRecords.id, existingByNameType[0]!.id));
        this.logger.debug(
          { name: record.name, type: record.type },
          'Updated existing database entry (duplicate prevention)'
        );
        continue;
      }

      const recordId = uuidv4();
      await db.insert(dnsRecords).values({
        id: recordId,
        providerId,
        externalId: record.id,
        type: record.type,
        name: record.name,
        content: record.content,
        ttl: record.ttl,
        proxied: record.proxied,
        priority: record.priority,
        weight: record.weight,
        port: record.port,
        flags: record.flags,
        tag: record.tag,
        source: 'traefik',
        managed: true, // Records we create are always managed
        ownership: 'created',
        lastSyncedAt: now,
      });

      // Publish event for notifications and audit
      eventBus.publish(EventTypes.DNS_RECORD_CREATED, {
        record: {
          id: recordId,
          type: record.type,
          name: record.name,
          content: record.content,
        },
        providerId,
        reason: 'created',
        source: this.eventSource(record.name),
      });
    }

    // Upsert updated and unchanged records
    // (unchanged records may exist at provider but not in our database - e.g., fresh v2 install)
    for (const record of result.updated) {
      // What TrafegoDNS last wrote is still in the database (it is updated below): if it already
      // matches the new record, the provider side was changed (drift); otherwise labels,
      // settings or an override changed what TrafegoDNS wants (config_changed)
      const [tracked] = await db
        .select({ content: dnsRecords.content, ttl: dnsRecords.ttl, proxied: dnsRecords.proxied })
        .from(dnsRecords)
        .where(and(eq(dnsRecords.providerId, providerId), sql`lower(${dnsRecords.name}) = ${record.name.toLowerCase()}`, eq(dnsRecords.type, record.type)))
        .limit(1);
      const wantedUnchanged =
        !tracked ||
        (tracked.content === record.content &&
          (record.ttl === undefined || tracked.ttl === record.ttl) &&
          (record.proxied === undefined || (tracked.proxied ?? false) === record.proxied));
      eventBus.publish(EventTypes.DNS_RECORD_UPDATED, {
        record: { type: record.type, name: record.name, content: record.content },
        providerId,
        reason: wantedUnchanged ? 'drift' : 'config_changed',
        source: this.eventSource(record.name),
      });
    }

    for (const record of [...result.updated, ...result.unchanged]) {
      if (record.id) {
        // First try to find by externalId (works for providers with stable IDs like DigitalOcean/Cloudflare).
        // Scoped to this provider: several providers derive ids from name:type:content, so the
        // same record on two providers has the same externalId.
        let existing = await db
          .select({ id: dnsRecords.id, ownership: dnsRecords.ownership, source: dnsRecords.source, managed: dnsRecords.managed })
          .from(dnsRecords)
          .where(and(eq(dnsRecords.providerId, providerId), eq(dnsRecords.externalId, record.id)))
          .limit(1);

        // If not found by externalId, try by providerId + name + type
        // This handles providers like Technitium where externalId is generated client-side
        // and may change if content normalization differs between syncs
        if (existing.length === 0) {
          existing = await db
            .select({ id: dnsRecords.id, ownership: dnsRecords.ownership, source: dnsRecords.source, managed: dnsRecords.managed })
            .from(dnsRecords)
            .where(
              and(
                eq(dnsRecords.providerId, providerId),
                eq(dnsRecords.name, record.name),
                eq(dnsRecords.type, record.type)
              )
            )
            .limit(1);
        }

        const markedAsOurs = provider?.isOwnedByTrafego(record) ?? false;

        if (existing.length > 0) {
          const row = existing[0]!;
          // Rows TrafegoDNS already manages keep their ownership; a row we didn't manage
          // (e.g. found by "discover") is adopted unless it carries our ownership marker.
          const ownership = row.managed ? row.ownership : markedAsOurs ? 'created' : 'adopted';
          await db
            .update(dnsRecords)
            .set({
              externalId: record.id, // Update externalId in case it changed
              content: record.content,
              ttl: record.ttl,
              proxied: record.proxied,
              priority: record.priority,
              lastSyncedAt: now,
              orphanedAt: null, // Clear orphaned status
              source: 'traefik',
              managed: true, // Actively synced from Traefik
              ownership,
            })
            .where(eq(dnsRecords.id, row.id));
        } else {
          // Record exists at the provider but not in our database: claim it so it's kept in
          // sync, but unless it carries our ownership marker it is only adopted (released,
          // not deleted, when its hostname goes away).
          await db.insert(dnsRecords).values({
            id: uuidv4(),
            providerId,
            externalId: record.id,
            type: record.type,
            name: record.name,
            content: record.content,
            ttl: record.ttl,
            proxied: record.proxied,
            priority: record.priority,
            weight: record.weight,
            port: record.port,
            flags: record.flags,
            tag: record.tag,
            comment: record.comment,
            source: 'traefik',
            managed: true,
            ownership: markedAsOurs ? 'created' : 'adopted',
            lastSyncedAt: now,
          });
          this.logger.debug(
            { name: record.name, type: record.type },
            'Claimed existing record at provider'
          );
        }
      }
    }
  }

  /**
   * Cleanup orphaned DNS records across all providers
   */
  private async cleanupOrphanedRecords(
    processedHostnames: ProcessedHostname[],
    protectedHostnames: Set<string> = new Set(),
    exclusionPatterns: string[] = [],
    providerRules: ProviderRule[] = []
  ): Promise<void> {
    const db = getDatabase();
    // Read grace period from SettingsService (database-persisted) so changes survive restarts
    const gracePeriodMinutes = getSettingsService().get<number>('cleanup_grace_period');
    const gracePeriodMs = gracePeriodMinutes * 60 * 1000;
    const now = new Date();
    const cutoffTime = new Date(now.getTime() - gracePeriodMs);

    this.logger.debug('Checking for orphaned DNS records');

    // Load preserved hostnames from database
    const preservedList = await db.select().from(preservedHostnames);
    const preservedPatterns = preservedList.map((p) => p.hostname.toLowerCase());

    // Build a map of active hostnames per provider
    const activeByProvider = new Map<string, Set<string>>();
    for (const { hostname, providerId } of processedHostnames) {
      if (!activeByProvider.has(providerId)) {
        activeByProvider.set(providerId, new Set());
      }
      activeByProvider.get(providerId)!.add(hostname.toLowerCase());
    }

    // Also include providers that have orphaned records but no active hostnames
    // (otherwise orphaned records on idle providers would never be cleaned up)
    const orphanedRecords = await db
      .select({ providerId: dnsRecords.providerId })
      .from(dnsRecords)
      .where(
        and(
          eq(dnsRecords.source, 'traefik'),
          eq(dnsRecords.managed, true),
        )
      )
      .groupBy(dnsRecords.providerId);

    for (const { providerId } of orphanedRecords) {
      if (!activeByProvider.has(providerId)) {
        activeByProvider.set(providerId, new Set());
      }
    }

    let totalOrphaned = 0;
    let totalDeleted = 0;
    let totalReactivated = 0;
    let totalPreserved = 0;

    // Process each provider that has active or tracked records
    for (const [providerId, activeHostnames] of activeByProvider) {
      const provider = this.providerInstances.get(providerId);
      if (!provider) continue;

      // Get all tracked records for this provider
      const trackedRecords = await db
        .select()
        .from(dnsRecords)
        .where(
          and(
            eq(dnsRecords.providerId, providerId),
            eq(dnsRecords.source, 'traefik')
          )
        );

      for (const record of trackedRecords) {
        const normalizedHostname = record.name.toLowerCase();
        const isActive = activeHostnames.has(normalizedHostname);
        const isPreserved = this.isHostnamePreserved(normalizedHostname, preservedPatterns);

        // Excluded hostnames are never touched: not marked orphaned, not deleted, not released
        if (findExclusionMatch(normalizedHostname, exclusionPatterns)) {
          this.logger.debug({ name: record.name, providerId }, 'Skipping orphan check: hostname is excluded');
          continue;
        }

        // A provider rule forbids this provider for this name: leave the existing record alone
        if (ruleForbidding(normalizedHostname, providerId, providerRules)) {
          this.logger.debug({ name: record.name, providerId }, 'Skipping orphan check: a provider rule forbids this provider');
          continue;
        }

        // Skip unmanaged records - they were pre-existing and should never be deleted
        if (!record.managed) {
          this.logger.debug(
            { name: record.name, type: record.type, providerId },
            'Skipping unmanaged record (not created by TrafegoDNS)'
          );
          continue;
        }

        // Tunnel routing failed this cycle: leave the existing record alone
        if (protectedHostnames.has(normalizedHostname)) {
          this.logger.debug({ name: record.name, providerId }, 'Skipping orphan check: tunnel routing failed this cycle');
          continue;
        }

        if (isActive) {
          // Record is active - clear orphaned status if set
          if (record.orphanedAt) {
            await db
              .update(dnsRecords)
              .set({ orphanedAt: null })
              .where(eq(dnsRecords.id, record.id));
            totalReactivated++;
            this.logger.debug({ name: record.name }, 'Record reactivated');
          }
        } else if (isPreserved) {
          // Record is preserved - never delete
          if (record.orphanedAt) {
            await db
              .update(dnsRecords)
              .set({ orphanedAt: null })
              .where(eq(dnsRecords.id, record.id));
          }
          totalPreserved++;
        } else {
          // Record is not active and not preserved
          if (!record.orphanedAt) {
            // Mark as orphaned
            await db
              .update(dnsRecords)
              .set({ orphanedAt: now })
              .where(eq(dnsRecords.id, record.id));
            totalOrphaned++;
            this.logger.debug({ name: record.name }, 'Record marked orphaned');

            eventBus.publish(EventTypes.DNS_RECORD_ORPHANED, {
              record: {
                id: record.id,
                type: record.type,
                name: record.name,
                content: record.content,
              },
              providerId,
              gracePeriodMinutes,
              reason: 'hostname_gone',
              source: { kind: record.source },
            });
          } else if (new Date(record.orphanedAt) < cutoffTime && record.ownership === 'adopted') {
            // Grace period elapsed for a record we adopted (it existed before TrafegoDNS
            // touched it): hand it back instead of deleting it.
            await db
              .update(dnsRecords)
              .set({ managed: false, source: 'discovered', orphanedAt: null, updatedAt: now })
              .where(eq(dnsRecords.id, record.id));
            this.logger.info({ name: record.name, type: record.type }, 'Released adopted record (not deleted: it pre-dated TrafegoDNS)');
          } else if (new Date(record.orphanedAt) < cutoffTime) {
            // Grace period elapsed - delete
            try {
              if (record.externalId) {
                const result = await deleteSafely(provider, record.externalId);
                if (result === 'absent') {
                  this.logger.warn({ name: record.name, type: record.type }, 'Orphaned record was already absent at provider; removing tracking row');
                }
              }
              await db.delete(dnsRecords).where(eq(dnsRecords.id, record.id));
              totalDeleted++;
              this.logger.debug({ name: record.name }, 'Orphaned record deleted');

              eventBus.publish(EventTypes.DNS_RECORD_DELETED, {
                record: {
                  id: record.id,
                  type: record.type,
                  name: record.name,
                  content: record.content,
                },
                providerId,
                reason: 'orphan_cleanup',
                source: { kind: record.source },
              });
            } catch (error) {
              this.logger.error({ error, name: record.name }, 'Failed to delete orphaned record');
            }
          }
        }
      }
    }

    // Only log if there were any changes
    if (totalOrphaned > 0 || totalDeleted > 0 || totalReactivated > 0) {
      const parts: string[] = [];
      if (totalOrphaned > 0) parts.push(`${totalOrphaned} orphaned`);
      if (totalDeleted > 0) parts.push(`${totalDeleted} deleted`);
      if (totalReactivated > 0) parts.push(`${totalReactivated} reactivated`);
      this.logger.info({}, `Cleanup: ${parts.join(', ')}`);
    }
  }

  /**
   * Records at a provider a rule now forbids. Default: left live (explain warns). With
   * remove_forbidden_records on, records TrafegoDNS created from a monitor, and tunnel routes it
   * created from labels, are marked when first forbidden and removed once the cleanup grace
   * period has passed, only when every check in forbiddenRemoval.ts holds. A rule removed or
   * edited, the option turned off, or the provider unloaded in that window clears the mark, so
   * nothing is deleted. Runs inside the sync, so under the exclusion lock.
   */
  private async handleForbiddenRecords(exclusionPatterns: string[], providerRules: ProviderRule[]): Promise<void> {
    const db = getDatabase();
    const settings = getSettingsService();
    const enabled = settings.get<boolean>(REMOVE_FORBIDDEN_SETTING) === true;
    const records = await db.select().from(dnsRecords).where(eq(dnsRecords.managed, true));
    const tunnelManager = this.getTunnelManager();
    const tunnelProviderId = tunnelManager?.getProviderId() ?? null;
    const routes = tunnelProviderId
      ? await db.select().from(tunnelIngressRules).where(eq(tunnelIngressRules.source, 'auto'))
      : [];

    const clearRecord = (id: string) =>
      db.update(dnsRecords).set({ forbiddenAt: null, forbiddenBy: null, forbiddenKey: null }).where(eq(dnsRecords.id, id));
    const clearRoute = (id: string) =>
      db.update(tunnelIngressRules).set({ forbiddenAt: null, forbiddenBy: null, forbiddenKey: null }).where(eq(tunnelIngressRules.id, id));

    if (!enabled) {
      // Option off: forget pending removals
      for (const r of records) if (r.forbiddenAt) await clearRecord(r.id);
      for (const r of routes) if (r.forbiddenAt) await clearRoute(r.id);
      return;
    }

    const gracePeriodMinutes = settings.get<number>('cleanup_grace_period') ?? 15;
    const graceMs = gracePeriodMinutes * 60_000;
    const now = new Date();
    const preservedPatterns = (await db.select().from(preservedHostnames)).map((p) => p.hostname.toLowerCase());
    const loaded = (id: string): boolean => this.providerInstances.has(id);
    const shielded = (name: string): boolean =>
      findExclusionMatch(name, exclusionPatterns) !== undefined || this.isHostnamePreserved(name, preservedPatterns);
    const tunnelIds = new Map((await db.select().from(tunnels)).map((t) => [t.id, t.tunnelId]));

    interface Due {
      kind: 'record' | 'route';
      id: string;
      providerId: string;
      pattern: string;
      event: { record: { id: string; type: string; name: string; content: string }; source: { kind: string } };
      externalId?: string | null;
    }
    const due: Due[] = [];

    // One pass for both kinds: decide, mark, or queue for removal
    const visit = async (c: {
      kind: 'record' | 'route';
      id: string;
      name: string;
      providerId: string;
      forbidding: Forbidding | undefined;
      marked: { at: Date | null; key: string | null };
      event: Due['event'];
      externalId?: string | null;
    }): Promise<void> => {
      const clear = c.kind === 'record' ? clearRecord : clearRoute;
      if (!c.forbidding) {
        if (c.marked.at) {
          await clear(c.id);
          this.logger.info({ name: c.name, providerId: c.providerId }, 'Pending removal cancelled: no valid rule forbids it now');
        }
        return;
      }
      if (!loaded(c.providerId)) {
        // Provider not loaded: no timer runs. A mark is dropped so it re-arms when the provider is back
        if (c.marked.at) await clear(c.id);
        return;
      }
      if (!c.marked.at || c.marked.key !== c.forbidding.key) {
        // First seen forbidden, or the rule was edited: (re)start the grace period
        const removeAt = new Date(now.getTime() + graceMs);
        const set = { forbiddenAt: now, forbiddenBy: c.forbidding.pattern, forbiddenKey: c.forbidding.key };
        if (c.kind === 'record') await db.update(dnsRecords).set(set).where(eq(dnsRecords.id, c.id));
        else await db.update(tunnelIngressRules).set(set).where(eq(tunnelIngressRules.id, c.id));
        this.logger.info({ name: c.name, providerId: c.providerId, pattern: c.forbidding.pattern, removeAt }, 'Forbidden by a provider rule: removal pending');
        eventBus.publish(EventTypes.DNS_RECORD_ORPHANED, {
          ...c.event,
          providerId: c.providerId,
          reason: 'forbidden_by_rule',
          pattern: c.forbidding.pattern,
          gracePeriodMinutes,
          removeAt: removeAt.toISOString(),
        });
        return;
      }
      if (now.getTime() - c.marked.at.getTime() < graceMs) return;
      // Never remove the last record: the name must be live at an allowed, loaded provider
      const fqdn = c.kind === 'route' && tunnelProviderId ? this.tunnelFqdn(c.name, tunnelProviderId) : c.name;
      if (publishedElsewhere(this.lastTrace, fqdn, c.providerId, loaded).length === 0) return;
      due.push({ kind: c.kind, id: c.id, providerId: c.providerId, pattern: c.forbidding.pattern, event: c.event, externalId: c.externalId });
    };

    for (const r of records) {
      const name = r.name.toLowerCase();
      await visit({
        kind: 'record',
        id: r.id,
        name,
        providerId: r.providerId,
        forbidding: removableWhenForbidden(r) && !shielded(name) ? forbiddingForRemoval(name, r.providerId, providerRules) : undefined,
        marked: { at: r.forbiddenAt ? new Date(r.forbiddenAt) : null, key: r.forbiddenKey },
        event: { record: { id: r.id, type: r.type, name: r.name, content: r.content }, source: { kind: r.source } },
        externalId: r.externalId,
      });
    }
    for (const r of tunnelProviderId ? routes : []) {
      const name = r.hostname.toLowerCase();
      const fqdn = this.tunnelFqdn(name, tunnelProviderId!);
      const anyInvalid = invalidRulesFor(fqdn, providerRules).length > 0 || invalidRulesFor(name, providerRules).length > 0;
      await visit({
        kind: 'route',
        id: r.id,
        name,
        providerId: tunnelProviderId!,
        forbidding:
          anyInvalid || shielded(name)
            ? undefined
            : forbiddingForRemoval(fqdn, tunnelProviderId!, providerRules) ?? forbiddingForRemoval(name, tunnelProviderId!, providerRules),
        marked: { at: r.forbiddenAt ? new Date(r.forbiddenAt) : null, key: r.forbiddenKey },
        event: {
          record: { id: r.id, type: 'CNAME', name: r.hostname, content: `${tunnelIds.get(r.tunnelId) ?? ''}.cfargotunnel.com` },
          source: { kind: 'tunnel' },
        },
      });
    }

    if (due.length === 0) {
      this.forbiddenCapWarning = null;
      return;
    }
    const cap = removalCap(settings.get<number>(REMOVE_FORBIDDEN_CAP_SETTING), records.length);
    if (due.length > cap) {
      // Safety cap: remove nothing this sync, and say so once per distinct situation
      const msg = `${due.length} records are due for removal because provider rules forbid them, above the safety cap of ${cap} per sync, so none were removed. Check the rules, or raise remove_forbidden_max_per_sync.`;
      if (this.forbiddenCapWarning !== msg) {
        this.forbiddenCapWarning = msg;
        this.logger.warn({ due: due.length, cap }, msg);
        eventBus.publish(EventTypes.ERROR_OCCURRED, { source: 'remove_forbidden_records', error: msg });
      }
      return;
    }
    this.forbiddenCapWarning = null;

    for (const d of due) {
      try {
        if (d.kind === 'record') {
          const provider = this.providerInstances.get(d.providerId)!;
          if (d.externalId) {
            const result = await deleteSafely(provider, d.externalId);
            if (result === 'absent') {
              this.logger.warn({ name: d.event.record.name }, 'Forbidden record was already absent at provider; removing tracking row');
            }
          }
          await db.delete(dnsRecords).where(eq(dnsRecords.id, d.id));
        } else {
          const removed = await tunnelManager!.removeAutoRoute(d.id);
          if (!removed) continue;
        }
        this.logger.info({ name: d.event.record.name, providerId: d.providerId, pattern: d.pattern }, 'Removed: a provider rule forbids it');
        eventBus.publish(EventTypes.DNS_RECORD_DELETED, {
          ...d.event,
          providerId: d.providerId,
          reason: 'forbidden_by_rule',
          pattern: d.pattern,
        });
      } catch (error) {
        this.logger.error({ error, name: d.event.record.name }, 'Failed to remove a record a provider rule forbids');
      }
    }
  }

  /**
   * Check if a hostname matches any preserved patterns
   * Supports exact matches and wildcard patterns (*.example.com)
   */
  private isHostnamePreserved(hostname: string, preservedPatterns: string[]): boolean {
    for (const pattern of preservedPatterns) {
      // Exact match
      if (pattern === hostname) {
        return true;
      }

      // Wildcard match (*.example.com matches sub.example.com but not example.com)
      if (pattern.startsWith('*.')) {
        const suffix = pattern.slice(1); // .example.com
        if (hostname.endsWith(suffix) && hostname.length > suffix.length) {
          return true;
        }
      }
    }

    return false;
  }

  /**
   * Ensure hostname is fully qualified
   */
  private ensureFqdn(hostname: string, zone: string): string {
    if (hostname.includes('.')) {
      return hostname;
    }
    return `${hostname}.${zone}`;
  }

  /**
   * Update stats from batch result
   */
  private updateStatsFromBatchResult(result: BatchResult): void {
    this.stats.created += result.created.length;
    this.stats.updated += result.updated.length;
    this.stats.upToDate += result.unchanged.length;
    this.stats.errors += result.errors.length;
  }

  /**
   * Reset statistics
   */
  private resetStats(): void {
    this.stats = {
      created: 0,
      updated: 0,
      upToDate: 0,
      errors: 0,
      skipped: 0,
      total: 0,
    };
  }

  /**
   * Log statistics
   */
  private logStats(): void {
    if (this.stats.total === 0) return;

    const hasChanges = this.stats.created > 0 || this.stats.updated > 0 || this.stats.errors > 0;

    if (hasChanges) {
      // Build a concise one-line summary
      const parts: string[] = [];
      if (this.stats.created > 0) parts.push(`+${this.stats.created} created`);
      if (this.stats.updated > 0) parts.push(`~${this.stats.updated} updated`);
      if (this.stats.upToDate > 0) parts.push(`${this.stats.upToDate} in sync`);
      if (this.stats.errors > 0) parts.push(`!${this.stats.errors} errors`);

      if (this.stats.errors > 0) {
        this.logger.warn({ total: this.stats.total }, `Sync: ${parts.join(', ')}`);
      } else {
        this.logger.info({ total: this.stats.total }, `Sync: ${parts.join(', ')}`);
      }
    }
    // Don't log when everything is in sync - that's the expected normal state
  }

  /**
   * Check if the set of hostnames has changed since last sync
   */
  private hasHostnamesChanged(current: Set<string>): boolean {
    if (current.size !== this.previousHostnames.size) return true;
    for (const hostname of current) {
      if (!this.previousHostnames.has(hostname)) return true;
    }
    return false;
  }

  /**
   * Dispose resources
   */
  async dispose(): Promise<void> {
    for (const [id, provider] of this.providerInstances) {
      await provider.dispose();
      this.logger.debug({ providerId: id }, 'Provider disposed');
    }
    this.providerInstances.clear();
    this.initialized = false;
  }
}

/** Labels that start with the configured prefix (dns.*), for the decision trace. */
function pickPrefixed(labels: Record<string, string>, prefix: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(labels)) {
    if (key.startsWith(prefix)) out[key] = value;
  }
  return out;
}

/** Write each record's batch result back onto its published target. */
function recordBatchOutcomes(targets: Map<string, TargetTrace>, providerId: string, result: BatchResult): void {
  const mark = (name: string, type: string, outcome: TargetTrace['outcome'], error?: string): void => {
    const target = targets.get(`${providerId}:${name.toLowerCase()}:${type}`);
    if (!target) return;
    target.outcome = outcome;
    if (error) target.error = error;
  };
  for (const r of result.created) mark(r.name, r.type, 'created');
  for (const r of result.updated) mark(r.name, r.type, 'updated');
  for (const r of result.unchanged) mark(r.name, r.type, 'unchanged');
  for (const e of result.errors) mark(e.record.name, e.record.type, 'failed', e.error);
}

/**
 * Publish hostname.decision_changed for every hostname whose decision differs from the
 * previous sync (including names that appeared or disappeared, as not_seen), and
 * hostname.excluded when a name newly becomes excluded. Nothing on the first sync after
 * start, so a restart does not replay every name.
 */
function publishDecisionChanges(previous: SyncTrace | null, current: SyncTrace): void {
  if (!previous) return;
  const summary = (t: HostnameTrace) => t.targets.map((x) => ({ providerId: x.providerId, fqdn: x.fqdn, decision: x.decision }));
  for (const [name, now] of current.hostnames) {
    const before = previous.hostnames.get(name);
    const previousDecision = before?.decision ?? 'not_seen';
    if (previousDecision === now.decision) continue;
    const payload = {
      hostname: name,
      previous: previousDecision,
      decision: now.decision,
      reason: now.reason,
      ...(now.pattern ? { pattern: now.pattern } : {}),
      targets: summary(now),
    };
    eventBus.publish(EventTypes.HOSTNAME_DECISION_CHANGED, payload);
    if (now.decision === 'excluded' && now.pattern) {
      eventBus.publish(EventTypes.HOSTNAME_EXCLUDED, { ...payload, pattern: now.pattern });
    }
  }
  for (const [name, before] of previous.hostnames) {
    if (current.hostnames.has(name)) continue;
    eventBus.publish(EventTypes.HOSTNAME_DECISION_CHANGED, {
      hostname: name,
      previous: before.decision,
      decision: 'not_seen',
      reason: 'No longer seen by any monitor.',
      targets: [],
    });
  }
}
