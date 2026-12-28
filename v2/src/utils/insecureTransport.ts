/**
 * Warn (once per provider) when credentials would cross a non-private network in
 * cleartext. Plain HTTP to LAN/loopback hosts is normal in homelabs and stays quiet.
 */
import { isIP } from 'net';
import type { Logger } from 'pino';

function isPrivateHost(hostname: string): boolean {
  const h = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (h === 'localhost' || !h.includes('.') || /\.(local|lan|home|internal|home\.arpa)$/.test(h)) return true;
  if (isIP(h) === 4) {
    const [a, b] = h.split('.').map(Number) as [number, number];
    return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
  }
  if (isIP(h) === 6) return h === '::1' || h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe80');
  return false;
}

export function warnIfCleartextToPublicHost(baseUrl: string, logger: Logger): void {
  try {
    const u = new URL(baseUrl);
    if (u.protocol === 'http:' && !isPrivateHost(u.hostname)) {
      logger.warn({ host: u.hostname }, 'Provider URL uses plain HTTP to a non-private host: credentials are sent unencrypted. Use https://');
    }
  } catch {
    /* invalid URLs are reported by the provider itself */
  }
}
