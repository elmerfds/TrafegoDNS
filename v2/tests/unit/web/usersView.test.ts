import { describe, it, expect } from 'vitest';
import { countByRole, emailProblem, guards, passwordProblem, usernameProblem } from '../../../web/src/next/usersView';
import type { UserListItem } from '../../../web/src/api/users';

const u = (id: string, role: UserListItem['role']): UserListItem => ({ id, username: id, email: `${id}@example.com`, role, createdAt: '2026-01-01T00:00:00Z', lastLoginAt: null });

describe('user checks match the server', () => {
  it('passwords need 12 characters and every class', () => {
    expect(passwordProblem('short')).toMatch(/12/);
    expect(passwordProblem('alllowercase12!')).toMatch(/uppercase/);
    expect(passwordProblem('ALLUPPERCASE12!')).toMatch(/lowercase/);
    expect(passwordProblem('NoNumbersHere!!')).toMatch(/number/);
    expect(passwordProblem('NoSymbols12345')).toMatch(/symbol/);
    expect(passwordProblem('Correct-Horse-9')).toBeNull();
  });
  it('usernames are 3 to 50 of letters, numbers, dash and underscore', () => {
    expect(usernameProblem('ab')).toMatch(/3/);
    expect(usernameProblem('has space')).toMatch(/only/);
    expect(usernameProblem('sam_1-b')).toBeNull();
  });
  it('emails look like emails', () => {
    expect(emailProblem('nope')).not.toBeNull();
    expect(emailProblem('sam@example.com')).toBeNull();
  });
});

describe('guards', () => {
  const users = [u('a', 'admin'), u('b', 'admin'), u('c', 'user')];
  it('blocks changing or deleting yourself', () => {
    const g = guards(users[0]!, users, 'a');
    expect(g).toMatchObject({ canChangeRole: false, canDelete: false });
    expect(g.deleteWhy).toMatch(/your own/);
  });
  it('allows acting on another admin while two exist', () => {
    expect(guards(users[1]!, users, 'a')).toMatchObject({ canChangeRole: true, canDelete: true });
  });
  it('blocks the last admin', () => {
    const only = [u('a', 'admin'), u('c', 'user')];
    const g = guards(only[0]!, only, 'c');
    expect(g).toMatchObject({ canChangeRole: false, canDelete: false });
    expect(g.roleWhy).toMatch(/only admin/);
  });
  it('counts roles', () => {
    expect(countByRole(users)).toEqual({ all: 3, admin: 2, user: 1, readonly: 0 });
  });
});
