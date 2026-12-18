import { describe, expect, it } from 'vitest';
import { routeCount, routeOrigin, routeSentence, splitHostname, statusView, validateRoute } from '../../../web/src/next/tunnelView';

describe('tunnel view', () => {
  it('names statuses', () => {
    expect(statusView('active')).toEqual({ label: 'Working', kind: 'ok' });
    expect(statusView('inactive').kind).toBe('off');
    expect(statusView('degraded').kind).toBe('att');
  });
  it('splits hostnames', () => {
    expect(splitHostname('grafana.example.com')).toEqual({ sub: 'grafana', zone: '.example.com' });
    expect(splitHostname('localhost')).toEqual({ sub: 'localhost', zone: '' });
  });
  it('validates routes', () => {
    expect(validateRoute('', 'http://a')).toMatch(/Enter/);
    expect(validateRoute('a.example.com/x', 'http://a')).toMatch(/hostname/);
    expect(validateRoute('a.example.com', 'grafana:3000')).toMatch(/scheme/);
    expect(validateRoute('a.example.com', 'http://grafana:3000')).toBeNull();
  });
  it('describes routes', () => {
    expect(routeCount(1)).toBe('1 route'); expect(routeCount(0)).toBe('0 routes');
    expect(routeOrigin({ source: 'auto' })).toBe('From container labels');
    expect(routeOrigin({ source: 'api', originRequest: { noTLSVerify: true } })).toBe('Added by hand, skips TLS checks');
    expect(routeSentence({ id: '1', hostname: 'a.example.com', service: 'http://a:80' }, 'home')).toContain('through the home tunnel');
  });
});
