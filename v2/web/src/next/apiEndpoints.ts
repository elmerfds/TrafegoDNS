/**
 * Endpoint list for the API reference, shared by the current UI and the new one.
 */

export interface Endpoint {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  path: string;
  description: string;
  auth?: 'required' | 'optional' | 'none';
  /** Role needed: read (any signed-in role), write (user or admin), admin. None means any signed-in caller. */
  permission?: 'read' | 'write' | 'admin';
  /** Scoped API key permissions that also open the endpoint, besides read/write. */
  scopes?: string[];
  /** API keys: 'none' = keys can't call it (sign in instead); 'full' = only keys not limited to scopes. */
  keys?: 'none' | 'full';
  body?: Record<string, string>;
  response?: string;
}

export interface EndpointGroup {
  name: string;
  description: string;
  basePath: string;
  endpoints: Endpoint[];
}

export const apiGroups: EndpointGroup[] = [
  {
    name: 'Health',
    description: 'Health check endpoints for monitoring',
    basePath: '/api/v1',
    endpoints: [
      { method: 'GET', path: '/health', description: 'Basic health check', auth: 'none' },
      { method: 'GET', path: '/health/ready', description: 'Readiness probe', auth: 'none' },
      { method: 'GET', path: '/health/live', description: 'Liveness probe', auth: 'none' },
    ],
  },
  {
    name: 'Authentication',
    description: 'User authentication and API key management',
    basePath: '/api/v1/auth',
    endpoints: [
      { method: 'GET', path: '/config', description: 'Get auth mode configuration (local, none, or oidc). Returns OIDC login URL when mode is oidc.', auth: 'none' },
      { method: 'POST', path: '/login', description: 'Login with username/password. Blocked when AUTH_MODE=oidc unless OIDC_ALLOW_LOCAL_LOGIN=true.', auth: 'none', body: { username: 'string', password: 'string' } },
      { method: 'POST', path: '/logout', description: 'Logout current session', auth: 'required' },
      { method: 'GET', path: '/me', description: 'Get current user info', auth: 'required', keys: 'full' },
      { method: 'PUT', path: '/profile', description: 'Update current user profile (email, password, avatar). Password change blocked for OIDC users.', auth: 'required', keys: 'none', body: { email: 'string?', password: 'string?', avatar: 'string?' } },
      { method: 'GET', path: '/api-keys', description: 'List API keys for current user', auth: 'required', keys: 'full' },
      { method: 'POST', path: '/api-keys', description: 'Create new API key', auth: 'required', keys: 'none', body: { name: 'string', permissions: 'string[]', expiresAt: 'string?' } },
      { method: 'DELETE', path: '/api-keys/:id', description: 'Revoke API key', auth: 'required', keys: 'none' },
      { method: 'GET', path: '/sessions', description: 'List active sessions for current user', auth: 'required', keys: 'full' },
      { method: 'DELETE', path: '/sessions/:id', description: 'Revoke a specific session (cannot revoke current)', auth: 'required', keys: 'none' },
      { method: 'POST', path: '/sessions/revoke-all', description: 'Revoke all sessions except current', auth: 'required', keys: 'none' },
      { method: 'GET', path: '/oidc/login', description: 'Initiate OIDC SSO login. Redirects to identity provider.', auth: 'none' },
      { method: 'GET', path: '/oidc/callback', description: 'OIDC callback handler. Exchanges code for tokens and sets JWT cookie.', auth: 'none' },
    ],
  },
  {
    name: 'DNS Records',
    description: 'Manage DNS records across all providers',
    basePath: '/api/v1/dns',
    endpoints: [
      { method: 'GET', path: '/records', description: 'List all DNS records (with filters)', auth: 'required', permission: 'read', scopes: ['records:read'] },
      { method: 'GET', path: '/records/export', description: 'Export records as JSON or CSV', auth: 'required', permission: 'read' },
      { method: 'GET', path: '/records/:id', description: 'Get single DNS record', auth: 'required', permission: 'read', scopes: ['records:read'] },
      { method: 'POST', path: '/records', description: 'Create new DNS record', auth: 'required', permission: 'write', body: { providerId: 'string', type: 'string', name: 'string', content: 'string', ttl: 'number?' } },
      { method: 'POST', path: '/records/multi-create', description: 'Create record across multiple providers with zone conversion', auth: 'required', permission: 'write', body: { baseHostname: 'string', type: 'string', content: 'string', preserved: 'boolean?', providers: '{ providerId, hostname?, ttl?, proxied?, content? }[]' } },
      { method: 'POST', path: '/records/import', description: 'Import records from JSON', auth: 'required', permission: 'write' },
      { method: 'PUT', path: '/records/:id', description: 'Update DNS record', auth: 'required', permission: 'write' },
      { method: 'DELETE', path: '/records/:id', description: 'Delete DNS record', auth: 'required', permission: 'write' },
      { method: 'POST', path: '/records/sync', description: 'Sync records with provider', auth: 'required', permission: 'write', scopes: ['sync:write'] },
      { method: 'POST', path: '/records/bulk-delete', description: 'Delete multiple records', auth: 'required', permission: 'write', body: { ids: 'string[]' } },
      { method: 'PATCH', path: '/records/:id/managed', description: 'Toggle managed status', auth: 'required', permission: 'write' },
      { method: 'PATCH', path: '/records/:id/extend-grace', description: 'Extend orphan grace period', auth: 'required', permission: 'write', body: { minutes: 'number (1-10080)' } },
    ],
  },
  {
    name: 'Providers',
    description: 'DNS provider configuration (Cloudflare, DigitalOcean, Route53, Technitium, AdGuard Home, Pi-hole)',
    basePath: '/api/v1/providers',
    endpoints: [
      { method: 'GET', path: '/types', description: 'List available provider types', auth: 'required', permission: 'read' },
      { method: 'GET', path: '/types/:type', description: 'Get provider type info', auth: 'required', permission: 'read' },
      { method: 'GET', path: '/', description: 'List all providers', auth: 'required', permission: 'read', scopes: ['providers:read'] },
      { method: 'GET', path: '/:id', description: 'Get single provider', auth: 'required', permission: 'read' },
      { method: 'POST', path: '/', description: 'Create new provider', auth: 'required', permission: 'admin' },
      { method: 'POST', path: '/test', description: 'Test credentials before creating', auth: 'required', permission: 'admin' },
      { method: 'PUT', path: '/:id', description: 'Update provider', auth: 'required', permission: 'admin' },
      { method: 'DELETE', path: '/:id', description: 'Delete provider', auth: 'required', permission: 'admin' },
      { method: 'POST', path: '/:id/test', description: 'Test provider connection', auth: 'required', permission: 'write' },
      { method: 'POST', path: '/:id/discover', description: 'Discover and import records', auth: 'required', permission: 'write' },
    ],
  },
  {
    name: 'Tunnels',
    description: 'Cloudflare Tunnel management',
    basePath: '/api/v1/tunnels',
    endpoints: [
      { method: 'GET', path: '/', description: 'List all tunnels', auth: 'required', permission: 'read' },
      { method: 'GET', path: '/:id', description: 'Get single tunnel', auth: 'required', permission: 'read' },
      { method: 'GET', path: '/:id/token', description: 'Get the connector token for running cloudflared', auth: 'required', permission: 'admin' },
      { method: 'POST', path: '/', description: 'Create new tunnel', auth: 'required', permission: 'write' },
      { method: 'DELETE', path: '/:id', description: 'Delete tunnel', auth: 'required', permission: 'write' },
      { method: 'GET', path: '/:id/ingress', description: 'List ingress rules', auth: 'required', permission: 'read' },
      { method: 'POST', path: '/:id/ingress', description: 'Add ingress rule', auth: 'required', permission: 'admin' },
      { method: 'PUT', path: '/:id/ingress/:hostname', description: 'Change an ingress rule', auth: 'required', permission: 'admin' },
      { method: 'DELETE', path: '/:id/ingress/:hostname', description: 'Remove ingress rule', auth: 'required', permission: 'write' },
      { method: 'PUT', path: '/:id/config', description: 'Update tunnel config', auth: 'required', permission: 'write' },
      { method: 'POST', path: '/:id/deploy', description: 'Deploy tunnel', auth: 'required', permission: 'write' },
    ],
  },
  {
    name: 'Webhooks',
    description: 'Webhook configuration for event notifications',
    basePath: '/api/v1/webhooks',
    endpoints: [
      { method: 'GET', path: '/', description: 'List all webhooks', auth: 'required', permission: 'read', scopes: ['webhooks:read'] },
      { method: 'GET', path: '/:id', description: 'Get single webhook', auth: 'required', permission: 'read', scopes: ['webhooks:read'] },
      { method: 'POST', path: '/', description: 'Create new webhook', auth: 'required', permission: 'write', scopes: ['webhooks:write'] },
      { method: 'PUT', path: '/:id', description: 'Update webhook', auth: 'required', permission: 'write', scopes: ['webhooks:write'] },
      { method: 'DELETE', path: '/:id', description: 'Delete webhook', auth: 'required', permission: 'write', scopes: ['webhooks:write'] },
      { method: 'POST', path: '/:id/test', description: 'Test webhook delivery', auth: 'required', permission: 'write', scopes: ['webhooks:write'] },
      { method: 'GET', path: '/:id/deliveries', description: 'Get delivery history', auth: 'required', permission: 'read', scopes: ['webhooks:read'] },
    ],
  },
  {
    name: 'Users',
    description: 'User management (admin only)',
    basePath: '/api/v1/users',
    endpoints: [
      { method: 'GET', path: '/', description: 'List all users', auth: 'required', permission: 'admin' },
      { method: 'GET', path: '/:id', description: 'Get single user', auth: 'required', permission: 'admin' },
      { method: 'POST', path: '/', description: 'Create new user', auth: 'required', permission: 'admin' },
      { method: 'PUT', path: '/:id', description: 'Update user', auth: 'required', permission: 'admin' },
      { method: 'DELETE', path: '/:id', description: 'Delete user', auth: 'required', permission: 'admin' },
    ],
  },
  {
    name: 'Settings',
    description: 'Application settings',
    basePath: '/api/v1/settings',
    endpoints: [
      { method: 'GET', path: '/schema', description: 'Get settings schema', auth: 'required', permission: 'read' },
      { method: 'GET', path: '/categories', description: 'Get settings by category', auth: 'required', permission: 'read' },
      { method: 'GET', path: '/', description: 'List all settings', auth: 'required', permission: 'read' },
      { method: 'GET', path: '/:key', description: 'Get single setting', auth: 'required', permission: 'read' },
      { method: 'PUT', path: '/:key', description: 'Update setting', auth: 'required', permission: 'admin' },
      { method: 'PUT', path: '/', description: 'Bulk update settings', auth: 'required', permission: 'admin' },
      { method: 'POST', path: '/:key/reset', description: 'Reset setting to default', auth: 'required', permission: 'admin' },
      { method: 'DELETE', path: '/:key', description: 'Delete setting', auth: 'required', permission: 'admin' },
    ],
  },
  {
    name: 'Audit Logs',
    description: 'Audit trail for all actions (admin only)',
    basePath: '/api/v1/audit',
    endpoints: [
      { method: 'GET', path: '/', description: 'List audit logs (paginated)', auth: 'required', permission: 'admin' },
      { method: 'GET', path: '/stats', description: 'Get audit statistics', auth: 'required', permission: 'admin' },
      { method: 'GET', path: '/:id', description: 'Get single audit log', auth: 'required', permission: 'admin' },
    ],
  },
  {
    name: 'Security Logs',
    description: 'Authentication and security event logs (admin only)',
    basePath: '/api/v1/security',
    endpoints: [
      { method: 'GET', path: '/', description: 'List security logs (paginated, filterable by eventType, userId, ipAddress, success)', auth: 'required', permission: 'admin' },
      { method: 'GET', path: '/stats', description: 'Get security statistics (login counts, top IPs)', auth: 'required', permission: 'admin' },
      { method: 'GET', path: '/:id', description: 'Get single security log entry', auth: 'required', permission: 'admin' },
    ],
  },
  {
    name: 'Hostnames',
    description: 'Why each hostname is (or is not) published, from the last sync. Response shapes: v2/docs/integration-api.md',
    basePath: '/api/v1/hostnames',
    endpoints: [
      { method: 'GET', path: '/', description: 'Explain every hostname from the last sync, plus names with records on file it did not account for. Filters: decision (comma-separated), search, warnings=true', auth: 'required', permission: 'read', scopes: ['hostnames:read'] },
      { method: 'GET', path: '/:hostname/public', description: 'What public DNS answers for a known hostname, compared with the records TrafegoDNS wants: only targets at public providers (internal ones are not_applicable, and internal-only names are never sent out); verdict (matches, differs, not_found, proxied, cannot_check, mixed, unknown, not_applicable), the differing fields and a plain reason. DNS over HTTPS by default (PUBLIC_DNS_TRANSPORT, PUBLIC_DNS_RESOLVERS); cached 30 seconds', auth: 'required', permission: 'read', scopes: ['hostnames:read'] },
      { method: 'GET', path: '/:hostname/explain', description: 'Explain one hostname: decision and reason, routing, per-provider targets with expected vs on-file record, policy (excluded, preserved, override), orphan and cleanup timing, warnings', auth: 'required', permission: 'read', scopes: ['hostnames:read'] },
      { method: 'POST', path: '/refresh', description: 'Poll Traefik now and wait for the resulting sync, so explain and list are current', auth: 'required', permission: 'write', scopes: ['sync:write'] },
    ],
  },
  {
    name: 'Excluded Hostnames',
    description: 'Names TrafegoDNS never creates, updates or deletes. EXCLUDED_HOSTNAMES patterns are listed too, with source "env" and id null (read-only)',
    basePath: '/api/v1/excluded-hostnames',
    endpoints: [
      { method: 'GET', path: '/', description: 'List exclusions (list entries, then environment patterns)', auth: 'required', permission: 'read', scopes: ['exclusions:read'] },
      { method: 'GET', path: '/:id', description: 'Get one exclusion', auth: 'required', permission: 'read', scopes: ['exclusions:read'] },
      { method: 'POST', path: '/', description: 'Add an exclusion (exact name or *.zone)', auth: 'required', permission: 'write', scopes: ['exclusions:write'], body: { pattern: 'string', note: 'string?', onlyTo: 'string[]? (provider ids or names; fail closed)', excludeFrom: 'string[]?' } },
      { method: 'PUT', path: '/:id', description: 'Change the pattern or note', auth: 'required', permission: 'write', scopes: ['exclusions:write'], body: { pattern: 'string?', note: 'string | null?', onlyTo: 'string[] | null?', excludeFrom: 'string[] | null?' } },
      { method: 'DELETE', path: '/:id', description: 'Remove an exclusion', auth: 'required', permission: 'write', scopes: ['exclusions:write'] },
      { method: 'DELETE', path: '/unmigrated', description: 'Forget environment patterns that were not moved into the list', auth: 'required', permission: 'write', scopes: ['exclusions:write'] },
    ],
  },
  {
    name: 'Preserved Hostnames',
    description: 'Hostnames protected from cleanup',
    basePath: '/api/v1/preserved-hostnames',
    endpoints: [
      { method: 'GET', path: '/', description: 'List preserved hostnames', auth: 'required', permission: 'read', scopes: ['preserved:read'] },
      { method: 'GET', path: '/:id', description: 'Get single preserved hostname', auth: 'required', permission: 'read', scopes: ['preserved:read'] },
      { method: 'POST', path: '/', description: 'Add preserved hostname', auth: 'required', permission: 'write', scopes: ['preserved:write'] },
      { method: 'POST', path: '/bulk-delete', description: 'Bulk delete preserved hostnames', auth: 'required', permission: 'write', scopes: ['preserved:write'], body: { ids: 'string[]' } },
      { method: 'PUT', path: '/:id', description: 'Update preserved hostname', auth: 'required', permission: 'write', scopes: ['preserved:write'] },
      { method: 'DELETE', path: '/:id', description: 'Remove preserved hostname', auth: 'required', permission: 'write', scopes: ['preserved:write'] },
    ],
  },
  {
    name: 'Hostname Overrides',
    description: 'Per-hostname settings that persist across syncs',
    basePath: '/api/v1/overrides',
    endpoints: [
      { method: 'GET', path: '/', description: 'List all overrides', auth: 'required', permission: 'read', scopes: ['overrides:read'] },
      { method: 'GET', path: '/:id', description: 'Get single override', auth: 'required', permission: 'read', scopes: ['overrides:read'] },
      { method: 'POST', path: '/', description: 'Create override', auth: 'required', permission: 'write', scopes: ['overrides:write'] },
      { method: 'POST', path: '/bulk-delete', description: 'Bulk delete overrides', auth: 'required', permission: 'write', scopes: ['overrides:write'], body: { ids: 'string[]' } },
      { method: 'POST', path: '/from-record', description: 'Create override from existing record', auth: 'required', permission: 'write', scopes: ['overrides:write'] },
      { method: 'PUT', path: '/:id', description: 'Update override', auth: 'required', permission: 'write', scopes: ['overrides:write'] },
      { method: 'DELETE', path: '/:id', description: 'Delete override', auth: 'required', permission: 'write', scopes: ['overrides:write'] },
    ],
  },
  {
    name: 'User Preferences',
    description: 'Per-user UI preferences (table columns, view settings)',
    basePath: '/api/v1/preferences',
    endpoints: [
      { method: 'GET', path: '/', description: 'List all preferences for current user', auth: 'required', keys: 'full' },
      { method: 'GET', path: '/:key', description: 'Get specific preference', auth: 'required', keys: 'full' },
      { method: 'PUT', path: '/:key', description: 'Update preference', auth: 'required', keys: 'full' },
      { method: 'DELETE', path: '/:key', description: 'Delete preference (reset to default)', auth: 'required', keys: 'full' },
    ],
  },
  {
    name: 'Application Logs',
    description: 'Access application logs',
    basePath: '/api/v1',
    endpoints: [
      { method: 'GET', path: '/logs', description: 'Get application logs', auth: 'required', permission: 'admin' },
    ],
  },
];
