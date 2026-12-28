/** Users: role wording, what each role can do, and the same checks the server makes. */
import type { UserListItem, UserRole } from '../api/users';

export const ROLES: UserRole[] = ['admin', 'user', 'readonly'];
export const ROLE_NAME: Record<UserRole, string> = { admin: 'Admin', user: 'User', readonly: 'Read-only' };
export const ROLE_BODY: Record<UserRole, string> = {
  admin: 'Everything, including providers, people, settings and the audit log.',
  user: 'Runs DNS day to day: hostnames, rules, tunnels and webhooks. Can look at providers and settings.',
  readonly: 'Sees what a user sees and changes nothing. Good for dashboards.',
};

/** What each role can do, taken from the server's route permissions. */
export const AREAS: Array<{ area: string; can: Record<UserRole, string> }> = [
  { area: 'Hostnames, records and rules', can: { admin: 'Change', user: 'Change', readonly: 'Look' } },
  { area: 'Providers', can: { admin: 'Add, change and remove', user: 'Look, test and discover records', readonly: 'Look' } },
  { area: 'Tunnels', can: { admin: 'Change, including tokens', user: 'Create, deploy and remove; no tokens', readonly: 'Look' } },
  { area: 'Webhooks', can: { admin: 'Change', user: 'Change', readonly: 'Look' } },
  { area: 'Settings', can: { admin: 'Change', user: 'Look', readonly: 'Look' } },
  { area: 'People and the audit log', can: { admin: 'Change', user: 'Nothing', readonly: 'Nothing' } },
];

export type RoleFilter = 'all' | UserRole;

export function countByRole(users: UserListItem[]): Record<RoleFilter, number> {
  const c: Record<RoleFilter, number> = { all: users.length, admin: 0, user: 0, readonly: 0 };
  for (const u of users) c[u.role]++;
  return c;
}

/** Same rules as the server (securePasswordSchema). */
export function passwordProblem(pw: string): string | null {
  if (pw.length < 12) return 'Use at least 12 characters.';
  if (pw.length > 128) return 'Use at most 128 characters.';
  if (!/[A-Z]/.test(pw)) return 'Add an uppercase letter.';
  if (!/[a-z]/.test(pw)) return 'Add a lowercase letter.';
  if (!/[0-9]/.test(pw)) return 'Add a number.';
  if (!/[^A-Za-z0-9]/.test(pw)) return 'Add a symbol, such as ! or #.';
  return null;
}

export function usernameProblem(name: string): string | null {
  if (name.length < 3) return 'Use at least 3 characters.';
  if (name.length > 50) return 'Use at most 50 characters.';
  if (!/^[a-zA-Z0-9_-]+$/.test(name)) return 'Use only letters, numbers, dashes and underscores.';
  return null;
}

export function emailProblem(email: string): string | null {
  if (email.length > 254) return 'That email address is too long.';
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? null : 'Enter an email address like name@example.com.';
}

export interface Guard { canChangeRole: boolean; canDelete: boolean; roleWhy: string | null; deleteWhy: string | null }

/** Mirrors the server: you cannot delete yourself, and the last admin cannot be demoted or deleted. */
export function guards(user: UserListItem, users: UserListItem[], currentId: string | undefined): Guard {
  const self = user.id === currentId;
  const lastAdmin = user.role === 'admin' && users.filter((u) => u.role === 'admin').length <= 1;
  return {
    canChangeRole: !self && !lastAdmin,
    canDelete: !self && !lastAdmin,
    roleWhy: self ? 'You can’t change your own role. Ask another admin.' : lastAdmin ? 'This is the only admin. Make someone else an admin first.' : null,
    deleteWhy: self ? 'You can’t delete your own account. Ask another admin.' : lastAdmin ? 'This is the only admin. Make someone else an admin first.' : null,
  };
}

export function initial(name: string): string {
  return (name[0] ?? '?').toUpperCase();
}
