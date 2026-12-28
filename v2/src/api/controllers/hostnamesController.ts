/**
 * Hostnames Controller
 * Read-only views of what TrafegoDNS decided for each hostname, and why.
 */
import type { Request, Response } from 'express';
import { z } from 'zod';
import { ApiError, asyncHandler } from '../middleware/index.js';
import { container, ServiceTokens } from '../../core/ServiceContainer.js';
import type { DNSManager } from '../../services/DNSManager.js';
import { explainAllHostnames, explainHostname } from '../../services/HostnameExplainer.js';
import { checkPublicDns, publicResolvers } from '../../services/PublicDnsCheck.js';
import { isValidExclusionPattern } from '../../utils/hostnameExclusion.js';

const DECISIONS = [
  'published', 'excluded', 'skip_label', 'not_managed', 'no_provider', 'tunnel',
  'tunnel_failed', 'hands_off', 'skipped', 'no_allowed_provider', 'error', 'not_seen',
] as const;

const listQuerySchema = z.object({
  decision: z
    .string()
    .optional()
    .transform((v) => (v ? v.split(',').map((d) => d.trim()) : undefined))
    .pipe(z.array(z.enum(DECISIONS)).optional()),
  search: z.string().max(253).optional(),
  warnings: z.enum(['true', 'false']).optional(),
});

function dnsManager(): DNSManager {
  return container.resolveSync<DNSManager>(ServiceTokens.DNS_MANAGER);
}

/**
 * GET /hostnames
 * Every hostname the last sync saw, plus names with records on file it did not account for.
 * Filters: decision (comma-separated), search (substring), warnings=true (only names with warnings).
 */
export const listHostnames = asyncHandler(async (req: Request, res: Response) => {
  const query = listQuerySchema.parse(req.query);
  const manager = dnsManager();
  let items = await explainAllHostnames(manager.getLastSyncTrace(), manager.getAllProviders());

  if (query.decision) items = items.filter((h) => query.decision!.includes(h.decision));
  if (query.search) {
    const needle = query.search.toLowerCase();
    items = items.filter((h) => h.hostname.includes(needle));
  }
  if (query.warnings === 'true') items = items.filter((h) => h.warnings.length > 0);

  res.json({
    success: true,
    data: items,
    meta: { total: items.length, lastSyncAt: manager.getLastSyncTrace()?.syncedAt.toISOString() ?? null },
  });
});

/**
 * GET /hostnames/:hostname/explain
 * Why a hostname is (or is not) published, at which providers, and what policy applies to it.
 */
export const explainHostnameHandler = asyncHandler(async (req: Request, res: Response) => {
  const hostname = String(req.params.hostname ?? '');
  if (hostname.length > 253 || hostname.startsWith('*') || !isValidExclusionPattern(hostname)) {
    throw ApiError.badRequest('hostname must be a valid DNS name');
  }
  const manager = dnsManager();
  const data = await explainHostname(hostname, manager.getLastSyncTrace(), manager.getAllProviders());
  res.json({ success: true, data });
});

/**
 * GET /hostnames/:hostname/public
 * What public DNS answers for a hostname TrafegoDNS knows about, compared with what it wants.
 */
export const publicDnsHandler = asyncHandler(async (req: Request, res: Response) => {
  const hostname = String(req.params.hostname ?? '');
  if (hostname.length > 253 || hostname.startsWith('*') || !isValidExclusionPattern(hostname)) {
    throw ApiError.badRequest('hostname must be a valid DNS name');
  }
  const resolvers = publicResolvers();
  if (resolvers.length === 0) {
    throw new ApiError(503, 'The public DNS check is turned off (PUBLIC_DNS_RESOLVERS=off)', 'PUBLIC_CHECK_DISABLED');
  }
  const manager = dnsManager();
  const explanation = await explainHostname(hostname, manager.getLastSyncTrace(), manager.getAllProviders());
  // Only names TrafegoDNS knows, so this is not an open lookup service
  if (!explanation.seen && explanation.targets.length === 0 && explanation.otherRecords.length === 0) {
    throw new ApiError(404, 'TrafegoDNS does not know this hostname', 'NOT_FOUND');
  }
  const data = await checkPublicDns(explanation, resolvers);
  res.json({ success: true, data });
});

interface Pollable {
  forcePoll(): Promise<void>;
}

/**
 * POST /hostnames/refresh
 * Poll Traefik (or Docker, in direct mode) now and wait for the resulting sync, so the
 * explain and list endpoints reflect the current routers. Returns when that sync is done.
 */
export const refreshHostnames = asyncHandler(async (_req: Request, res: Response) => {
  const manager = dnsManager();
  const before = manager.getLastSyncTrace()?.syncedAt ?? null;
  const tokens = [ServiceTokens.TRAEFIK_MONITOR, ServiceTokens.DIRECT_MONITOR].filter((t) => container.has(t));
  if (tokens.length === 0) {
    throw new ApiError(503, 'No Traefik or Docker monitor is running, so there is nothing to poll', 'NO_MONITOR');
  }
  // Poll every registered monitor; each publishes its own sync
  for (const token of tokens) {
    await container.resolveSync<Pollable>(token).forcePoll();
  }
  await manager.whenIdle();
  const after = manager.getLastSyncTrace()?.syncedAt ?? null;
  res.json({
    success: true,
    data: {
      lastSyncAt: after ? after.toISOString() : null,
      refreshed: after !== null && (before === null || after > before),
    },
  });
});
