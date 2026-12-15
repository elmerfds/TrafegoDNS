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
import { isValidExclusionPattern } from '../../utils/hostnameExclusion.js';

const DECISIONS = [
  'published', 'excluded', 'skip_label', 'not_managed', 'no_provider', 'tunnel',
  'tunnel_failed', 'hands_off', 'skipped', 'error', 'not_seen',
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
