/**
 * Database schema definitions using Drizzle ORM
 */
import { sqliteTable, text, integer, real, blob, customType } from 'drizzle-orm/sqlite-core';
import { sql } from 'drizzle-orm';

// Common timestamp columns
const timestamps = {
  createdAt: integer('created_at', { mode: 'timestamp' })
    .notNull()
    .default(sql`(unixepoch())`),
  updatedAt: integer('updated_at', { mode: 'timestamp' })
    .notNull()
    .default(sql`(unixepoch())`),
};

/**
 * DNS Providers table
 * Stores provider configurations with encrypted credentials
 */
export const providers = sqliteTable('providers', {
  id: text('id').primaryKey(),
  name: text('name').notNull().unique(),
  type: text('type', { enum: ['cloudflare', 'digitalocean', 'route53', 'technitium', 'adguard', 'pihole', 'rfc2136'] }).notNull(),
  isDefault: integer('is_default', { mode: 'boolean' }).notNull().default(false),
  credentials: text('credentials').notNull(), // Encrypted JSON
  settings: text('settings').notNull().default('{}'), // JSON
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  // Whether this provider is public, authoritative DNS (checked against public resolvers).
  // null: decided by type (cloudflare, digitalocean, route53 public; the rest internal).
  publicDns: integer('public_dns', { mode: 'boolean' }),
  ...timestamps,
});

/**
 * DNS Records table
 * Tracks all managed DNS records
 */
export const dnsRecords = sqliteTable('dns_records', {
  id: text('id').primaryKey(),
  providerId: text('provider_id').notNull().references(() => providers.id, { onDelete: 'cascade' }),
  externalId: text('external_id'), // Provider's record ID
  type: text('type', { enum: ['A', 'AAAA', 'CNAME', 'MX', 'TXT', 'SRV', 'CAA', 'NS'] }).notNull(),
  name: text('name').notNull(),
  content: text('content').notNull(),
  ttl: integer('ttl').notNull().default(1),
  proxied: integer('proxied', { mode: 'boolean' }),
  priority: integer('priority'),
  weight: integer('weight'),
  port: integer('port'),
  flags: integer('flags'),
  tag: text('tag'),
  comment: text('comment'),
  source: text('source', { enum: ['traefik', 'direct', 'api', 'managed', 'discovered'] }).notNull().default('traefik'),
  managed: integer('managed', { mode: 'boolean' }).notNull().default(true), // Whether TrafegoDNS owns this record
  // How TrafegoDNS came to manage this record (null = legacy row, treated as 'created'):
  //  created  - TrafegoDNS created it (or it carries the ownership marker): updated and deleted when orphaned
  //  adopted  - pre-existing record at an active hostname: kept in sync, released (not deleted) when orphaned
  //  released - explicitly unclaimed by a user: never re-claimed or modified by auto-sync
  ownership: text('ownership', { enum: ['created', 'adopted', 'released'] }),
  orphanedAt: integer('orphaned_at', { mode: 'timestamp' }),
  // Set while a provider rule forbids this record's provider and remove_forbidden_records is on:
  // when it was first seen as forbidden, and the rule pattern that forbids it
  forbiddenAt: integer('forbidden_at', { mode: 'timestamp' }),
  forbiddenBy: text('forbidden_by'),
  forbiddenKey: text('forbidden_key'), // changes when the rule is edited, restarting the grace period
  lastSyncedAt: integer('last_synced_at', { mode: 'timestamp' }),
  ...timestamps,
});

/**
 * Cloudflare Tunnels table
 */
export const tunnels = sqliteTable('tunnels', {
  id: text('id').primaryKey(),
  providerId: text('provider_id').notNull().references(() => providers.id, { onDelete: 'cascade' }),
  tunnelId: text('tunnel_id').notNull(), // Cloudflare tunnel ID
  name: text('name').notNull(),
  secret: text('secret'), // Encrypted tunnel secret
  token: text('token'), // Cloudflare tunnel token for cloudflared connector
  status: text('status', { enum: ['active', 'inactive', 'degraded', 'deleted'] }).notNull().default('inactive'),
  connectorId: text('connector_id'),
  ...timestamps,
});

/**
 * Tunnel Ingress Rules table
 */
export const tunnelIngressRules = sqliteTable('tunnel_ingress_rules', {
  id: text('id').primaryKey(),
  tunnelId: text('tunnel_id').notNull().references(() => tunnels.id, { onDelete: 'cascade' }),
  hostname: text('hostname').notNull(),
  service: text('service').notNull(),
  path: text('path'),
  originRequest: text('origin_request'), // JSON
  order: integer('order').notNull().default(0),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  source: text('source', { enum: ['auto', 'api'] }).notNull().default('api'),
  orphanedAt: integer('orphaned_at', { mode: 'timestamp' }),
  // Pending removal because a provider rule forbids the tunnel's provider (remove_forbidden_records on)
  forbiddenAt: integer('forbidden_at', { mode: 'timestamp' }),
  forbiddenBy: text('forbidden_by'),
  forbiddenKey: text('forbidden_key'),
  ...timestamps,
});

/**
 * Webhooks table
 */
export const webhooks = sqliteTable('webhooks', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  url: text('url').notNull(),
  secret: text('secret'), // Encrypted
  events: text('events').notNull(), // JSON array
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  ...timestamps,
});

/**
 * Webhook Deliveries table
 * Tracks delivery attempts and status
 */
export const webhookDeliveries = sqliteTable('webhook_deliveries', {
  id: text('id').primaryKey(),
  webhookId: text('webhook_id').notNull().references(() => webhooks.id, { onDelete: 'cascade' }),
  event: text('event').notNull(),
  payload: text('payload').notNull(), // JSON
  statusCode: integer('status_code'),
  response: text('response'),
  attempts: integer('attempts').notNull().default(0),
  nextRetryAt: integer('next_retry_at', { mode: 'timestamp' }),
  deliveredAt: integer('delivered_at', { mode: 'timestamp' }),
  ...timestamps,
});

/**
 * Users table
 */
export const users = sqliteTable('users', {
  id: text('id').primaryKey(),
  username: text('username').notNull().unique(),
  email: text('email').notNull().unique(),
  passwordHash: text('password_hash'), // Nullable for OIDC users
  role: text('role', { enum: ['admin', 'user', 'readonly'] }).notNull().default('user'),
  avatar: text('avatar'), // Base64 data URI or URL
  authProvider: text('auth_provider', { enum: ['local', 'oidc'] }).notNull().default('local'),
  oidcSubject: text('oidc_subject'), // OIDC 'sub' claim
  oidcIssuer: text('oidc_issuer'), // Issuer URL for multi-provider
  lastLoginAt: integer('last_login_at', { mode: 'timestamp' }),
  ...timestamps,
});

/**
 * API Keys table
 */
export const apiKeys = sqliteTable('api_keys', {
  id: text('id').primaryKey(),
  userId: text('user_id').references(() => users.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  keyHash: text('key_hash').notNull(),
  keyPrefix: text('key_prefix').notNull(),
  permissions: text('permissions').notNull().default('["read"]'), // JSON array
  expiresAt: integer('expires_at', { mode: 'timestamp' }),
  lastUsedAt: integer('last_used_at', { mode: 'timestamp' }),
  ...timestamps,
});

/**
 * Audit Logs table
 */
export const auditLogs = sqliteTable('audit_logs', {
  id: text('id').primaryKey(),
  userId: text('user_id').references(() => users.id, { onDelete: 'set null' }),
  action: text('action', { enum: ['create', 'update', 'delete', 'bulk_delete', 'multi_create', 'login', 'logout', 'sync', 'deploy', 'orphan', 'import', 'export'] }).notNull(),
  resourceType: text('resource_type').notNull(),
  resourceId: text('resource_id'),
  details: text('details').notNull().default('{}'), // JSON
  ipAddress: text('ip_address'),
  userAgent: text('user_agent'),
  ...timestamps,
});

/**
 * Settings table (key-value store)
 */
export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  description: text('description'),
  ...timestamps,
});

/**
 * Container Labels Cache table
 * Caches Docker container labels for quick lookups
 */
export const containerLabels = sqliteTable('container_labels', {
  containerId: text('container_id').primaryKey(),
  containerName: text('container_name').notNull(),
  labels: text('labels').notNull().default('{}'), // JSON
  state: text('state', { enum: ['running', 'stopped', 'paused'] }).notNull().default('running'),
  ...timestamps,
});

/**
 * Managed Hostnames table
 * Hostnames that should always be managed regardless of container state
 */
export const managedHostnames = sqliteTable('managed_hostnames', {
  id: text('id').primaryKey(),
  hostname: text('hostname').notNull().unique(),
  providerId: text('provider_id').notNull().references(() => providers.id, { onDelete: 'cascade' }),
  recordType: text('record_type', { enum: ['A', 'AAAA', 'CNAME', 'MX', 'TXT', 'SRV', 'CAA', 'NS'] }).notNull(),
  content: text('content').notNull(),
  ttl: integer('ttl').notNull().default(1),
  proxied: integer('proxied', { mode: 'boolean' }),
  priority: integer('priority'),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  ...timestamps,
});

/**
 * Preserved Hostnames table
 * Hostnames that should never be deleted during cleanup
 */
export const preservedHostnames = sqliteTable('preserved_hostnames', {
  id: text('id').primaryKey(),
  hostname: text('hostname').notNull().unique(),
  reason: text('reason'),
  ...timestamps,
});

/**
 * Hostname Overrides table
 * Per-hostname settings that override global/provider defaults during sync
 * Useful for: manually edited records, specific apps that need proxied=false, etc.
 */
export const hostnameOverrides = sqliteTable('hostname_overrides', {
  id: text('id').primaryKey(),
  hostname: text('hostname').notNull().unique(), // Exact hostname or pattern (*.example.com)
  proxied: integer('proxied', { mode: 'boolean' }), // Nullable - only override if set
  ttl: integer('ttl'), // Nullable
  recordType: text('record_type', { enum: ['A', 'AAAA', 'CNAME', 'MX', 'TXT', 'SRV', 'CAA', 'NS'] }), // Nullable
  content: text('content'), // Nullable
  providerId: text('provider_id').references(() => providers.id, { onDelete: 'cascade' }), // Nullable - override provider routing
  reason: text('reason'), // Why this override exists (e.g., "Plex needs direct IP")
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  ...timestamps,
});

/** Marker for a provider list column that does not hold a JSON array of strings. */
export const INVALID_PROVIDER_LIST: readonly string[] = Object.freeze(['\u0000invalid']);

/**
 * JSON array of provider ids. A malformed value (hand-edited database) reads as
 * INVALID_PROVIDER_LIST instead of throwing, so one bad row cannot stop every sync;
 * callers treat it as "publish nowhere".
 */
const providerIdList = customType<{ data: string[]; driverData: string }>({
  dataType: () => 'text',
  toDriver: (value) => JSON.stringify(value),
  fromDriver: (value) => {
    try {
      const parsed: unknown = JSON.parse(value);
      if (Array.isArray(parsed) && parsed.every((v) => typeof v === 'string')) return parsed as string[];
    } catch {
      // fall through
    }
    return [...INVALID_PROVIDER_LIST];
  },
});

/**
 * Excluded Hostnames table
 * Patterns TrafegoDNS never creates, updates or deletes records for (exact names or *.zone).
 * EXCLUDED_HOSTNAMES in the environment adds read-only patterns on top of these rows.
 * A row with onlyTo or excludeFrom limits providers instead of excluding the name everywhere.
 */
export const excludedHostnames = sqliteTable('excluded_hostnames', {
  id: text('id').primaryKey(),
  pattern: text('pattern').notNull().unique(), // normalized: lowercase, no trailing dot
  note: text('note'),
  // Per-provider rules (provider ids). Neither set: excluded everywhere. Only one may be set.
  onlyTo: providerIdList('only_to'), // publish only to these (fail closed)
  excludeFrom: providerIdList('exclude_from'), // never publish to these
  createdBy: text('created_by'), // username or API key name that added it
  ...timestamps,
});

// Export types inferred from schema
export type Provider = typeof providers.$inferSelect;
export type NewProvider = typeof providers.$inferInsert;

export type DNSRecord = typeof dnsRecords.$inferSelect;
export type ExcludedHostname = typeof excludedHostnames.$inferSelect;
export type NewDNSRecord = typeof dnsRecords.$inferInsert;

export type Tunnel = typeof tunnels.$inferSelect;
export type NewTunnel = typeof tunnels.$inferInsert;

export type TunnelIngressRule = typeof tunnelIngressRules.$inferSelect;
export type NewTunnelIngressRule = typeof tunnelIngressRules.$inferInsert;

export type Webhook = typeof webhooks.$inferSelect;
export type NewWebhook = typeof webhooks.$inferInsert;

export type WebhookDelivery = typeof webhookDeliveries.$inferSelect;
export type NewWebhookDelivery = typeof webhookDeliveries.$inferInsert;

export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;

export type ApiKey = typeof apiKeys.$inferSelect;
export type NewApiKey = typeof apiKeys.$inferInsert;

export type AuditLog = typeof auditLogs.$inferSelect;
export type NewAuditLog = typeof auditLogs.$inferInsert;

export type Setting = typeof settings.$inferSelect;
export type NewSetting = typeof settings.$inferInsert;

export type ContainerLabel = typeof containerLabels.$inferSelect;
export type NewContainerLabel = typeof containerLabels.$inferInsert;

export type ManagedHostname = typeof managedHostnames.$inferSelect;
export type NewManagedHostname = typeof managedHostnames.$inferInsert;

export type PreservedHostname = typeof preservedHostnames.$inferSelect;
export type NewPreservedHostname = typeof preservedHostnames.$inferInsert;

export type HostnameOverride = typeof hostnameOverrides.$inferSelect;
export type NewHostnameOverride = typeof hostnameOverrides.$inferInsert;

/**
 * User Preferences table
 * Stores per-user UI preferences like table column visibility, sort order, etc.
 */
export const userPreferences = sqliteTable('user_preferences', {
  id: text('id').primaryKey(),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  preferenceKey: text('preference_key').notNull(), // e.g., 'dns_records_view', 'providers_view'
  value: text('value').notNull(), // JSON stringified preference object
  ...timestamps,
});

export type UserPreference = typeof userPreferences.$inferSelect;
export type NewUserPreference = typeof userPreferences.$inferInsert;

/**
 * Sessions table
 * Tracks active user sessions tied to JWT tokens
 */
export const sessions = sqliteTable('sessions', {
  id: text('id').primaryKey(),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  tokenHash: text('token_hash').notNull().unique(),
  authMethod: text('auth_method', { enum: ['local', 'oidc'] }).notNull(),
  ipAddress: text('ip_address').notNull(),
  userAgent: text('user_agent'),
  deviceInfo: text('device_info'), // JSON: { browser, os, device }
  expiresAt: integer('expires_at', { mode: 'timestamp' }).notNull(),
  revokedAt: integer('revoked_at', { mode: 'timestamp' }),
  lastActivityAt: integer('last_activity_at', { mode: 'timestamp' }).notNull(),
  ...timestamps,
});

export type Session = typeof sessions.$inferSelect;
export type NewSession = typeof sessions.$inferInsert;

/**
 * Security Logs table
 * Tracks authentication and security events (separate from audit logs)
 */
export const securityLogs = sqliteTable('security_logs', {
  id: text('id').primaryKey(),
  eventType: text('event_type').notNull(),
  userId: text('user_id').references(() => users.id, { onDelete: 'set null' }),
  sessionId: text('session_id'),
  ipAddress: text('ip_address').notNull(),
  userAgent: text('user_agent'),
  authMethod: text('auth_method'),
  success: integer('success', { mode: 'boolean' }).notNull(),
  failureReason: text('failure_reason'),
  details: text('details').notNull().default('{}'),
  ...timestamps,
});

export type SecurityLog = typeof securityLogs.$inferSelect;
export type NewSecurityLog = typeof securityLogs.$inferInsert;
