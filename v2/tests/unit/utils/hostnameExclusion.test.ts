import { describe, it, expect } from 'vitest';
import {
  findExclusionMatch,
  parseExclusionPatterns,
  isValidExclusionPattern,
  normalizeHostname,
} from '../../../src/utils/hostnameExclusion.js';

const patterns = (raw: string) => parseExclusionPatterns(raw).patterns;

describe('hostname exclusion matcher', () => {
  it('matches exact names', () => {
    const p = patterns('grafana.home.example.com');
    expect(findExclusionMatch('grafana.home.example.com', p)).toBe('grafana.home.example.com');
    expect(findExclusionMatch('other.home.example.com', p)).toBeUndefined();
    expect(findExclusionMatch('xgrafana.home.example.com', p)).toBeUndefined();
  });

  it('matches leading wildcards at any depth', () => {
    const p = patterns('*.home.example.com');
    expect(findExclusionMatch('grafana.home.example.com', p)).toBe('*.home.example.com');
    expect(findExclusionMatch('a.b.c.home.example.com', p)).toBe('*.home.example.com');
  });

  it('does not match the wildcard apex or look-alike suffixes', () => {
    const p = patterns('*.home.example.com');
    expect(findExclusionMatch('home.example.com', p)).toBeUndefined();
    expect(findExclusionMatch('myhome.example.com', p)).toBeUndefined();
    expect(findExclusionMatch('app.example.com', p)).toBeUndefined();
  });

  it('is case-insensitive in both patterns and hostnames', () => {
    const p = patterns('*.Home.Example.COM, Grafana.Example.com');
    expect(findExclusionMatch('NAS.home.example.com', p)).toBe('*.home.example.com');
    expect(findExclusionMatch('GRAFANA.example.COM', p)).toBe('grafana.example.com');
  });

  it('ignores trailing dots on patterns and hostnames', () => {
    const p = patterns('grafana.example.com., *.home.example.com.');
    expect(findExclusionMatch('grafana.example.com', p)).toBeDefined();
    expect(findExclusionMatch('grafana.example.com.', p)).toBeDefined();
    expect(findExclusionMatch('nas.home.example.com.', p)).toBeDefined();
    expect(findExclusionMatch('home.example.com.', p)).toBeUndefined();
  });

  it('matches nothing with an empty list', () => {
    expect(patterns('')).toEqual([]);
    expect(patterns(' , ,\n')).toEqual([]);
    expect(parseExclusionPatterns(undefined).patterns).toEqual([]);
    expect(findExclusionMatch('anything.example.com', [])).toBeUndefined();
  });

  it('parses comma and newline separated lists, trimming and de-duplicating', () => {
    expect(patterns(' a.example.com ,\nB.example.com,a.example.com ')).toEqual(['a.example.com', 'b.example.com']);
  });

  it('rejects malformed patterns instead of matching on them', () => {
    const { patterns: ok, invalid } = parseExclusionPatterns('*, *.*.example.com, foo*.example.com, a..example.com, good.example.com');
    expect(ok).toEqual(['good.example.com']);
    expect(invalid).toEqual(['*', '*.*.example.com', 'foo*.example.com', 'a..example.com']);
    expect(isValidExclusionPattern('*.example.com')).toBe(true);
    expect(isValidExclusionPattern('localhost')).toBe(true);
  });

  it('normalizes hostnames', () => {
    expect(normalizeHostname('  Foo.Example.COM.. ')).toBe('foo.example.com');
  });
});
