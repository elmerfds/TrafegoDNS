import { describe, it, expect } from 'vitest';
import { safeReturnTo } from '../../../src/api/controllers/oidcController';

describe('safeReturnTo', () => {
  it('accepts paths on this site', () => {
    for (const p of ['/', '/next', '/next/login', '/dns?zone=example.com#top']) expect(safeReturnTo(p)).toBe(p);
  });

  it('refuses anything that could leave the site or is not a path', () => {
    for (const p of [
      undefined, null, 42, ['/next'], '', 'next', '//evil.example', '/\\evil.example', '/\\/evil.example',
      'https://evil.example/', 'javascript:alert(1)', '/next\nSet-Cookie: x=1', '/a\tb', `/${'a'.repeat(600)}`,
    ]) expect(safeReturnTo(p)).toBeNull();
  });
});
