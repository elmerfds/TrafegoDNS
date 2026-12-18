/** Pure helpers for the account screen: key permissions, password checks, wording. */

export type Role = 'admin' | 'user' | 'readonly';

export interface PermOption { value: string; title: string; desc: string }

/** What each role may put on an API key (mirrors the server's ROLE_ALLOWED_PERMISSIONS). */
export const ROLE_PERMISSIONS: Record<Role, PermOption[]> = {
  admin: [
    { value: '*', title: 'Full access', desc: 'Everything you can do, including settings and users.' },
    { value: 'read', title: 'Look at everything', desc: 'Names, records, providers and settings.' },
    { value: 'write', title: 'Change records and rules', desc: 'Create, change and remove records, rules and webhooks.' },
  ],
  user: [
    { value: 'read', title: 'Look at everything', desc: 'Names, records, providers and settings.' },
    { value: 'write', title: 'Change records and rules', desc: 'Create, change and remove records, rules and webhooks.' },
  ],
  readonly: [
    { value: 'read', title: 'Look at everything', desc: 'Names, records, providers and settings.' },
  ],
};

/** Narrow scopes (mirror the server's API_KEY_SCOPES). A key with only scopes reaches nothing else. */
export const API_KEY_SCOPES: Array<PermOption & { write: boolean }> = [
  { value: 'hostnames:read', title: 'Read hostnames', desc: 'See each name and why it is published where it is.', write: false },
  { value: 'records:read', title: 'Read DNS records', desc: 'List and look up records.', write: false },
  { value: 'providers:read', title: 'List providers', desc: 'Names and zones only, never credentials.', write: false },
  { value: 'exclusions:read', title: 'Read exclusions', desc: 'See excluded names.', write: false },
  { value: 'exclusions:write', title: 'Manage exclusions', desc: 'Add, change and remove excluded names.', write: true },
  { value: 'preserved:read', title: 'Read preserved names', desc: 'See names protected from cleanup.', write: false },
  { value: 'preserved:write', title: 'Manage preserved names', desc: 'Add, change and remove preserved names.', write: true },
  { value: 'overrides:read', title: 'Read overrides', desc: 'See per-hostname overrides.', write: false },
  { value: 'overrides:write', title: 'Manage overrides', desc: 'Create, change and remove overrides.', write: true },
  { value: 'webhooks:read', title: 'Read webhooks', desc: 'See webhooks and their deliveries.', write: false },
  { value: 'webhooks:write', title: 'Manage webhooks', desc: 'Create, change, test and delete webhooks.', write: true },
  { value: 'sync:write', title: 'Start a sync', desc: 'Nothing else.', write: true },
];

export function permissionsFor(role: string | undefined): PermOption[] {
  return ROLE_PERMISSIONS[(role as Role) ?? 'readonly'] ?? ROLE_PERMISSIONS.readonly;
}

export function scopesFor(role: string | undefined) {
  return API_KEY_SCOPES.filter((s) => !s.write || role === 'admin' || role === 'user');
}

/** Full access stands alone; picking anything else drops it; never end up with nothing ticked. */
export function togglePerm(current: string[], perm: string): string[] {
  if (perm === '*') return current.includes('*') ? ['read'] : ['*'];
  let next = current.filter((p) => p !== '*');
  next = next.includes(perm) ? next.filter((p) => p !== perm) : [...next, perm];
  return next.length === 0 ? ['read'] : next;
}

/** The API has returned permissions as a JSON string in some versions. */
export function parsePermissions(p: unknown): string[] {
  if (Array.isArray(p)) return p.map(String);
  if (typeof p === 'string') {
    try { const v: unknown = JSON.parse(p); return Array.isArray(v) ? v.map(String) : []; } catch { return []; }
  }
  return [];
}

export function describePermissions(perms: string[]): string {
  const all = [...ROLE_PERMISSIONS.admin, ...API_KEY_SCOPES];
  return perms.map((p) => all.find((o) => o.value === p)?.title ?? p).join(', ') || 'Nothing';
}

export function expiryDate(days: string, now = new Date()): string | undefined {
  if (days === 'never') return undefined;
  const d = new Date(now);
  d.setDate(d.getDate() + parseInt(days, 10));
  return d.toISOString();
}

export function isExpired(expiresAt: string | null | undefined, now = new Date()): boolean {
  return !!expiresAt && new Date(expiresAt) < now;
}

export interface PasswordCheck { label: string; ok: boolean }

export function passwordChecks(pw: string, confirm: string): PasswordCheck[] {
  return [
    { label: '12 characters or more', ok: pw.length >= 12 },
    { label: 'Upper and lower case', ok: /[a-z]/.test(pw) && /[A-Z]/.test(pw) },
    { label: 'A number', ok: /\d/.test(pw) },
    { label: 'A symbol', ok: /[^A-Za-z0-9]/.test(pw) },
    { label: 'Both entries match', ok: pw.length > 0 && pw === confirm },
  ];
}

export function roleName(role: string | undefined): string {
  return role === 'admin' ? 'an admin' : role === 'readonly' ? 'a read-only user' : 'a user';
}

export function roleCan(role: string | undefined): string[] {
  if (role === 'admin') return ['Manage all DNS records', 'Configure providers and settings', 'Create and manage users', 'View the activity log', 'Manage webhooks and tunnels'];
  if (role === 'readonly') return ['See hostnames, records and providers', 'See settings', 'Not change anything'];
  return ['See and manage DNS records', 'See providers and settings, without changing them'];
}

export function sessionLabel(s: { deviceInfo?: { browser?: string; os?: string } | null }): string {
  return [s.deviceInfo?.browser, s.deviceInfo?.os].filter(Boolean).join(' on ') || 'Unknown device';
}

/** Avatars are stored inline, so keep them small. Returns an error sentence or null. */
export function avatarProblem(file: { type: string; size: number }): string | null {
  if (!file.type.startsWith('image/')) return 'That file is not an image. Choose a PNG, JPG or GIF.';
  if (file.size > 500 * 1024) return 'That image is over 500 KB. Choose a smaller one.';
  return null;
}
