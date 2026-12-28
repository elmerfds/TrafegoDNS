/**
 * Read the API routes file and work out who may call each route, from the
 * middleware on the route and on its router. Used to keep the API reference
 * in step with the server.
 */
import { readFileSync } from 'node:fs';

export interface RouteAccess {
  auth: 'none' | 'required';
  permission?: 'read' | 'write' | 'admin';
  scopes?: string[];
  keys?: 'none' | 'full';
}

export function routeAccess(file: string): Map<string, RouteAccess> {
  const src = readFileSync(file, 'utf8');
  const mount = new Map<string, string>([['router', '']]);
  for (const m of src.matchAll(/router\.use\('([^']+)',\s*(\w+)\)/g)) mount.set(m[2], m[1]);
  const routerMw = new Map<string, string[]>();
  for (const m of src.matchAll(/^(\w+)\.use\((\w+(?:\([^)]*\))?)\);/gm)) {
    if (!routerMw.has(m[1])) routerMw.set(m[1], []);
    routerMw.get(m[1])!.push(m[2]);
  }
  const out = new Map<string, RouteAccess>();
  // One route per line; an inline handler (e.g. /auth/config) has no middleware before it
  for (const m of src.matchAll(/^(\w+)\.(get|post|put|patch|delete)\('([^']+)',\s*(.+)$/gm)) {
    const [, r, method, path, rest] = m;
    if (!mount.has(r)) continue;
    const parts = rest.replace(/\);$/, '').split(/,\s*(?![^()]*\))/).map((s) => s.trim());
    const mws = [...(routerMw.get(r) ?? []), ...parts.slice(0, -1)];
    const prefix = mount.get(r)!;
    const full = `/api/v1${prefix}${path === '/' && prefix ? '' : path}`;
    const a: RouteAccess = { auth: mws.includes('authenticate') ? 'required' : 'none' };
    for (const mw of mws) {
      const rp = mw.match(/^requirePermission\((.*)\)$/);
      if (rp) {
        const ps = [...rp[1].matchAll(/'([^']+)'/g)].map((x) => x[1]);
        a.permission = ps.includes('write') ? 'write' : 'read';
        const extra = ps.filter((p) => p !== 'read' && p !== 'write');
        if (extra.length) a.scopes = extra;
      }
      if (mw === "requireRole('admin')") a.permission = 'admin';
      if (mw === 'requireInteractiveSession') a.keys = 'none';
      if (mw === 'denyScopedKeys') a.keys = 'full';
    }
    out.set(`${method.toUpperCase()} ${full}`, a);
  }
  return out;
}
