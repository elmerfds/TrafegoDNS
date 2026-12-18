/**
 * Principals that exist only in memory (auth-disabled mode, global API key).
 * They have no row in `users`, so their IDs must never be written to a
 * column with a foreign key to users.id.
 */
export const ANONYMOUS_USER_ID = 'anonymous';
export const GLOBAL_API_KEY_USER_ID = 'global-api-key';

export function isSyntheticUserId(id: string | null | undefined): boolean {
  return id === ANONYMOUS_USER_ID || id === GLOBAL_API_KEY_USER_ID;
}

/** The user ID to store in an FK column: null for synthetic principals. */
export function persistableUserId(id: string | null | undefined): string | null {
  return id && !isSyntheticUserId(id) ? id : null;
}

/**
 * Resource scopes for API keys, alongside the broad read / write / * permissions. A key with
 * only scopes can reach exactly the routes that name those scopes and nothing else (no
 * providers admin, tunnels, records CRUD, users or settings). X:write implies X:read.
 */
export const API_KEY_SCOPES = [
  'hostnames:read',
  'records:read',
  'providers:read',
  'exclusions:read',
  'exclusions:write',
  'preserved:read',
  'preserved:write',
  'overrides:read',
  'overrides:write',
  'webhooks:read',
  'webhooks:write',
  'sync:write',
] as const;
export type ApiKeyScope = (typeof API_KEY_SCOPES)[number];

/** Every value an API key's permissions list may hold. */
export const API_KEY_PERMISSIONS: readonly string[] = ['*', 'read', 'write', ...API_KEY_SCOPES];

/**
 * Maximum permissions each role may hold or delegate to an API key.
 * (OWASP A01: a key can never do more than its owner currently can.)
 */
const READ_SCOPES = API_KEY_SCOPES.filter((s) => s.endsWith(':read'));
export const ROLE_ALLOWED_PERMISSIONS: Record<string, string[]> = {
  admin: ['*', 'read', 'write', ...API_KEY_SCOPES],
  user: ['read', 'write', ...API_KEY_SCOPES],
  readonly: ['read', ...READ_SCOPES],
};

/** Key permissions capped to what the owner's current role allows. */
export function effectiveKeyPermissions(keyPermissions: string[], ownerRole: string): string[] {
  const allowed = ROLE_ALLOWED_PERMISSIONS[ownerRole] ?? [];
  // '*' means "everything the owner can do", so it narrows with the role
  if (keyPermissions.includes('*')) return [...allowed];
  return keyPermissions.filter((p) => allowed.includes(p));
}

/** Whether a permission list grants one required permission (X:write grants X:read; * grants all). */
export function grantsPermission(held: readonly string[], required: string): boolean {
  if (held.includes('*') || held.includes(required)) return true;
  return required.endsWith(':read') && held.includes(`${required.slice(0, -':read'.length)}:write`);
}

/** True for a key that holds only resource scopes (no read, write or *). */
export function isScopedOnly(held: readonly string[]): boolean {
  return !held.some((p) => p === '*' || p === 'read' || p === 'write');
}
