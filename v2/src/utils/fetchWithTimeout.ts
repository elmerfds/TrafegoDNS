/**
 * fetch with a default timeout, so a hung provider cannot stall the sync loop
 * (Node's own defaults allow ~300s before giving up).
 */
export const DEFAULT_PROVIDER_TIMEOUT_MS = 30_000;

export function fetchWithTimeout(
  input: string | URL,
  init: RequestInit = {},
  timeoutMs: number = DEFAULT_PROVIDER_TIMEOUT_MS
): Promise<Response> {
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
  return fetch(input, { ...init, signal });
}
