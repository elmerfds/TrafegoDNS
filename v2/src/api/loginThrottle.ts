/**
 * Per-account failed-login throttle. The per-IP auth rate limit depends on the
 * client IP, which a client inside the trusted proxy range can spoof via
 * X-Forwarded-For; this limit is keyed on the username, so guessing one
 * account's password stays slow whatever IP the attacker claims.
 */
const WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILURES = 10;
const MAX_TRACKED = 10_000;

interface Entry { failures: number; windowStart: number }
const failures = new Map<string, Entry>();

const keyOf = (username: string) => username.trim().toLowerCase();

/** Seconds until the account may try again, or 0 if not locked */
export function loginLockedFor(username: string, now = Date.now()): number {
  const entry = failures.get(keyOf(username));
  if (!entry) return 0;
  if (now - entry.windowStart >= WINDOW_MS) {
    failures.delete(keyOf(username));
    return 0;
  }
  return entry.failures >= MAX_FAILURES ? Math.ceil((entry.windowStart + WINDOW_MS - now) / 1000) : 0;
}

export function recordLoginFailure(username: string, now = Date.now()): void {
  const key = keyOf(username);
  const entry = failures.get(key);
  if (!entry || now - entry.windowStart >= WINDOW_MS) {
    if (failures.size >= MAX_TRACKED) {
      // Bound memory: drop expired entries, then the oldest if still full
      for (const [k, e] of failures) if (now - e.windowStart >= WINDOW_MS) failures.delete(k);
      if (failures.size >= MAX_TRACKED) failures.delete(failures.keys().next().value!);
    }
    failures.set(key, { failures: 1, windowStart: now });
  } else {
    entry.failures++;
  }
}

export function clearLoginFailures(username: string): void {
  failures.delete(keyOf(username));
}

/** Test helper */
export function resetLoginThrottle(): void {
  failures.clear();
}
