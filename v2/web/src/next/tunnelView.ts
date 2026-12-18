/** Wording and checks for the Tunnels screen. */
import type { IngressRule, Tunnel } from '../api/tunnels';

export type Kind = 'ok' | 'att' | 'bad' | 'off';

export function statusView(status: Tunnel['status']): { label: string; kind: Kind } {
  switch (status) {
    case 'active': return { label: 'Working', kind: 'ok' };
    case 'degraded': return { label: 'Degraded', kind: 'att' };
    case 'deleted': return { label: 'Deleted', kind: 'bad' };
    default: return { label: 'Not running', kind: 'off' };
  }
}

/** "grafana.example.com" becomes the first label and the rest, for the muted zone styling. */
export function splitHostname(hostname: string): { sub: string; zone: string } {
  const i = hostname.indexOf('.');
  return i <= 0 ? { sub: hostname, zone: '' } : { sub: hostname.slice(0, i), zone: hostname.slice(i) };
}

export function isAuto(rule: Pick<IngressRule, 'source'>): boolean {
  return rule.source === 'auto';
}

export function routeOrigin(rule: Pick<IngressRule, 'source' | 'originRequest'>): string {
  const base = isAuto(rule) ? 'From container labels' : 'Added by hand';
  return rule.originRequest?.noTLSVerify ? `${base}, skips TLS checks` : base;
}

export function routeState(rule: Pick<IngressRule, 'orphanedAt'>): { label: string; kind: Kind } {
  return rule.orphanedAt ? { label: 'Container stopped', kind: 'att' } : { label: 'Working', kind: 'ok' };
}

export function routeCount(n: number): string {
  return `${n} ${n === 1 ? 'route' : 'routes'}`;
}

export function validateRoute(hostname: string, service: string): string | null {
  const h = hostname.trim();
  const s = service.trim();
  if (!h || !s) return 'Enter the public name and the service it should reach.';
  if (/\s/.test(h) || h.includes('/')) return 'The public name should be a hostname such as app.example.com, without a path.';
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s) && !/^http_status:\d+$/.test(s)) return 'The service needs a scheme, for example http://grafana:3000.';
  return null;
}

export function routeSentence(rule: IngressRule, tunnelName: string): string {
  const where = `${rule.hostname} reaches ${rule.service}${rule.path ? ` for paths matching ${rule.path}` : ''} through the ${tunnelName} tunnel. No port is open at home.`;
  return rule.orphanedAt
    ? `The container behind this route stopped. The route may be removed on a later sync unless it starts again. ${where}`
    : where;
}

export function deleteTunnelWarning(name: string): string {
  return `${name} will be removed from Cloudflare and every service routed through it becomes unreachable from outside. This can’t be undone.`;
}
