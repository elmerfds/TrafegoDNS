import { describe, it, expect } from 'vitest';
import { preservedEntryProblem, preservedNameForCreatedRecord, preservedEntryNote } from '../../../src/utils/preservedNames.js';

describe('preservedEntryProblem', () => {
  it('refuses entries that can never match, and says why', () => {
    expect(preservedEntryProblem('*')).toMatch(/bare "\*" matches nothing.*\*\.example\.com/);
    expect(preservedEntryProblem('@')).toMatch(/zone name itself/);
    expect(preservedEntryProblem('www')).toMatch(/"www" is not a full name.*www\.example\.com/);
    expect(preservedEntryProblem('  ')).toMatch(/Enter a hostname/);
    expect(preservedEntryProblem('bad..example.com')).toMatch(/not a valid hostname/);
  });
  it('accepts full names, *.domain patterns, and names a record has exactly (Pi-hole "nas")', () => {
    expect(preservedEntryProblem('App.Example.com.')).toBeNull();
    expect(preservedEntryProblem('*.admin.example.com')).toBeNull();
    expect(preservedEntryProblem('nas', (n) => n === 'nas')).toBeNull();
    expect(preservedEntryProblem('nas', (n) => n === 'other')).toMatch(/not a full name/);
  });
});

describe('preservedNameForCreatedRecord', () => {
  it('keeps the name as the provider stored it, and nothing for a wildcard record', () => {
    expect(preservedNameForCreatedRecord('App.Example.com.')).toBe('app.example.com');
    expect(preservedNameForCreatedRecord('example.com')).toBe('example.com');
    expect(preservedNameForCreatedRecord('nas')).toBe('nas'); // providers that keep relative names
    expect(preservedNameForCreatedRecord('@')).toBe('@');
    expect(preservedNameForCreatedRecord('*.example.com')).toBeNull();
    expect(preservedNameForCreatedRecord('*')).toBeNull();
  });
});

describe('preservedEntryNote', () => {
  const none = () => false;
  it('notes a name outside every configured zone that no record has', () => {
    expect(preservedEntryNote('app.home', ['example.com'], none)).toMatch(/not under any configured zone \(example\.com\)/);
    expect(preservedEntryNote('*.other.org', ['example.com'], none)).toMatch(/not under any configured zone/);
  });
  it('says nothing for names under a zone, record names, or when zones are unknown', () => {
    expect(preservedEntryNote('app.example.com', ['example.com'], none)).toBeNull();
    expect(preservedEntryNote('*.example.com', ['example.com'], none)).toBeNull();
    expect(preservedEntryNote('nas.lan', ['example.com'], (n) => n === 'nas.lan')).toBeNull();
    expect(preservedEntryNote('app.home', [], none)).toBeNull();
  });
});
