import { describe, it, expect } from 'vitest';
import { auditEntry, diffRows, filterLog, groupByDay, parseLogLine, securityEntry, shortAgent } from '../../../web/src/next/activityView';
import type { AuditLog } from '../../../web/src/api/health';
import type { SecurityLogEntry } from '../../../web/src/api/security';

const log = (o: Partial<AuditLog>): AuditLog => ({ id: '1', action: 'create', resourceType: 'dnsRecord', ipAddress: '192.0.2.1', createdAt: '2026-12-17T10:00:00Z', ...o });

describe('auditEntry', () => {
  it('names the actor and the thing', () => {
    const e = auditEntry(log({ userId: 'u', user: { id: 'u', username: 'admin' }, details: { name: 'a.example.com' } }));
    expect(e.say).toBe('admin created record a.example.com');
    expect(e.auto).toBe(false);
    expect(e.href).toBe('/next/records');
  });
  it('system work is TrafegoDNS', () => {
    const e = auditEntry(log({ action: 'delete', ipAddress: 'system', userAgent: 'TrafegoDNS/auto-discovery', details: { hostname: 'old.example.com' } }));
    expect(e.say).toBe('TrafegoDNS deleted record old.example.com');
    expect(e.auto).toBe(true);
    expect(e.from).toBe('Scheduled work inside TrafegoDNS');
  });
  it('API keys', () => expect(auditEntry(log({ apiKeyId: 'k', action: 'sync', resourceType: 'sync' })).say).toBe('An API key ran a sync'));
});

describe('diffRows', () => {
  it('reads before and after', () => {
    expect(diffRows({ before: { ttl: 300, same: 1 }, after: { ttl: 120, same: 1 } })).toEqual([{ field: 'Ttl', before: '300', after: '120' }]);
  });
  it('reads from and to', () => {
    expect(diffRows({ changes: { proxied: { from: false, to: true } } })).toEqual([{ field: 'Proxied', before: 'false', after: 'true' }]);
  });
  it('is empty when nothing was recorded', () => expect(diffRows({ name: 'x' })).toEqual([]));
});

describe('securityEntry', () => {
  const s = (o: Partial<SecurityLogEntry>): SecurityLogEntry => ({ id: 's', eventType: 'login_success', userId: 'u', sessionId: null, ipAddress: '192.0.2.2', userAgent: null, authMethod: null, success: true, failureReason: null, details: {}, createdAt: '2026-12-17T10:00:00Z', user: { id: 'u', username: 'priya' }, ...o });
  it('sentences', () => {
    expect(securityEntry(s({})).say).toBe('priya signed in with a password');
    expect(securityEntry(s({ eventType: 'oidc_success' })).say).toBe('priya signed in with SSO');
    const f = securityEntry(s({ eventType: 'login_failure', success: false, user: null, userId: null, failureReason: 'bad password' }));
    expect(f.say).toBe('Someone failed to sign in');
    expect(f.kind).toBe('att');
  });
});

describe('groupByDay', () => {
  it('groups newest first', () => {
    const a = auditEntry(log({ id: 'a', createdAt: '2026-12-17T10:00:00Z' }));
    const b = auditEntry(log({ id: 'b', createdAt: '2026-12-17T09:00:00Z' }));
    const c = auditEntry(log({ id: 'c', createdAt: '2020-01-02T09:00:00Z' }));
    const g = groupByDay([a, b, c]);
    expect(g).toHaveLength(2);
    expect(g[0]!.items).toHaveLength(2);
  });
});

describe('application log', () => {
  it('parses pino lines', () => {
    const l = parseLogLine(JSON.stringify({ level: 50, time: 1765965600000, msg: 'boom', service: 'dns', host: 'a', err: { message: 'x', type: 'Error' } }));
    expect(l.level).toBe('error');
    expect(l.service).toBe('dns');
    expect(l.context).toEqual({ host: 'a' });
    expect(l.error?.message).toBe('x');
  });
  it('keeps plain text', () => expect(parseLogLine('hello').message).toBe('hello'));
  it('filters by level and text', () => {
    const lines = [parseLogLine(JSON.stringify({ level: 30, msg: 'synced a' })), parseLogLine(JSON.stringify({ level: 50, msg: 'failed b' }))];
    expect(filterLog(lines, 'error', '')).toHaveLength(1);
    expect(filterLog(lines, 'all', 'SYNCED')).toHaveLength(1);
  });
});

describe('shortAgent', () => {
  it('summarises', () => {
    expect(shortAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Gecko/20100101 Firefox/120.0')).toBe('Firefox on macOS');
    expect(shortAgent(null)).toBe('');
  });
});
