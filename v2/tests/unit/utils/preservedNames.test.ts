import { describe, it, expect } from 'vitest';
import { preservedEntryProblem, preservedNameForCreatedRecord } from '../../../src/utils/preservedNames.js';

describe('preservedEntryProblem', () => {
  it('refuses entries that can never match, and says why', () => {
    expect(preservedEntryProblem('*')).toMatch(/bare "\*" matches nothing.*\*\.example\.com/);
    expect(preservedEntryProblem('@')).toMatch(/zone name itself/);
    expect(preservedEntryProblem('www')).toMatch(/"www" is not a full name.*www\.example\.com/);
    expect(preservedEntryProblem('  ')).toMatch(/Enter a hostname/);
    expect(preservedEntryProblem('bad..example.com')).toMatch(/not a valid hostname/);
  });
  it('accepts full names and *.domain patterns', () => {
    expect(preservedEntryProblem('App.Example.com.')).toBeNull();
    expect(preservedEntryProblem('*.admin.example.com')).toBeNull();
  });
});

describe('preservedNameForCreatedRecord', () => {
  it('uses the full name, and nothing for a wildcard record', () => {
    expect(preservedNameForCreatedRecord('App.Example.com')).toBe('app.example.com');
    expect(preservedNameForCreatedRecord('example.com')).toBe('example.com');
    expect(preservedNameForCreatedRecord('*.example.com')).toBeNull();
    expect(preservedNameForCreatedRecord('*')).toBeNull();
  });
});
