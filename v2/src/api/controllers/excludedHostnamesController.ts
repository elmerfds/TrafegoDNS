/**
 * Excluded Hostnames Controller
 * The editable exclusions list. Patterns from EXCLUDED_HOSTNAMES are listed too, read-only.
 */
import type { Request, Response } from 'express';
import { randomUUID } from 'crypto';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { getDatabase } from '../../database/connection.js';
import { excludedHostnames, providers, INVALID_PROVIDER_LIST, type ExcludedHostname } from '../../database/schema/index.js';
import { ApiError, asyncHandler, setAuditContext } from '../middleware/index.js';
import { isValidExclusionPattern, normalizeHostname } from '../../utils/hostnameExclusion.js';
import { envExclusions, loadExclusionRules, type ExclusionRule, unmigratedPatterns, clearUnmigratedPatterns, withExclusionLock } from '../../services/exclusions.js';

const pattern = z
  .string()
  .min(1)
  .max(253)
  .refine(isValidExclusionPattern, 'Use an exact name (grafana.example.com) or a leading wildcard (*.home.example.com)')
  .transform(normalizeHostname);

/** Provider ids or names; resolved to ids before saving. null or [] clears the list. */
const providerList = z.array(z.string().min(1).max(100)).max(20).nullable().optional();

const createSchema = z
  .object({
    pattern,
    note: z.string().max(500).optional(),
    onlyTo: providerList,
    excludeFrom: providerList,
  })
  .refine((v) => !(v.onlyTo?.length && v.excludeFrom?.length), 'Set onlyTo or excludeFrom, not both');

const updateSchema = z
  .object({
    pattern: pattern.optional(),
    note: z.string().max(500).nullable().optional(),
    onlyTo: providerList,
    excludeFrom: providerList,
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), 'Nothing to update')
  .refine((v) => !(v.onlyTo?.length && v.excludeFrom?.length), 'Set onlyTo or excludeFrom, not both');

/** Resolve provider ids or names to ids; 400 for unknown ones. Empty or null becomes null. */
async function resolveProviders(field: string, refs: string[] | null | undefined): Promise<string[] | null> {
  if (!refs || refs.length === 0) return null;
  const rows = await getDatabase().select({ id: providers.id, name: providers.name }).from(providers);
  const ids: string[] = [];
  const unknown: string[] = [];
  for (const ref of refs) {
    const hit = rows.find((p) => p.id === ref) ?? rows.find((p) => p.name.toLowerCase() === ref.toLowerCase());
    if (!hit) unknown.push(ref);
    else if (!ids.includes(hit.id)) ids.push(hit.id);
  }
  if (unknown.length > 0) throw ApiError.badRequest(`Unknown provider(s) in ${field}: ${unknown.join(', ')}`);
  return ids;
}

/** An unreadable list shows as onlyTo [] (published nowhere), matching how syncs treat it. */
function readableLists(r: ExcludedHostname): Pick<ExclusionRule, 'onlyTo' | 'excludeFrom'> {
  const bad = (l: string[] | null) => l !== null && l[0] === INVALID_PROVIDER_LIST[0];
  if (bad(r.onlyTo) || bad(r.excludeFrom)) return { onlyTo: [], excludeFrom: null };
  return { onlyTo: r.onlyTo ?? null, excludeFrom: r.excludeFrom ?? null };
}

function toRule(r: ExcludedHostname): ExclusionRule {
  return {
    id: r.id,
    pattern: r.pattern,
    ...readableLists(r),
    note: r.note,
    createdBy: r.createdBy,
    source: 'list',
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

/** Who made the change: the API key's name, else the username. */
function actor(req: Request): string | null {
  if (req.apiKey) return `api-key:${req.apiKey.name}`;
  return req.user?.username ?? null;
}

async function findRow(id: string): Promise<ExcludedHostname> {
  const [row] = await getDatabase().select().from(excludedHostnames).where(eq(excludedHostnames.id, id)).limit(1);
  if (!row) throw ApiError.notFound('Excluded hostname');
  return row;
}

async function assertPatternFree(p: string, exceptId?: string): Promise<void> {
  const [existing] = await getDatabase()
    .select({ id: excludedHostnames.id })
    .from(excludedHostnames)
    .where(eq(excludedHostnames.pattern, p))
    .limit(1);
  if (existing && existing.id !== exceptId) throw ApiError.conflict(`${p} is already excluded`);
}

/** GET /excluded-hostnames */
export const listExcludedHostnames = asyncHandler(async (_req: Request, res: Response) => {
  const data = await loadExclusionRules();
  const { invalid } = envExclusions();
  res.json({
    success: true,
    data,
    meta: { total: data.length, invalidEnvPatterns: invalid, unmigratedPatterns: await unmigratedPatterns() },
  });
});

/** DELETE /excluded-hostnames/unmigrated: dismiss saved patterns that could not be moved to the list */
export const clearUnmigrated = asyncHandler(async (req: Request, res: Response) => {
  const cleared = await clearUnmigratedPatterns();
  setAuditContext(req, {
    action: 'delete',
    resourceType: 'excluded_hostname',
    details: { unmigratedPatterns: cleared },
  });
  res.json({ success: true, data: { cleared } });
});

/** GET /excluded-hostnames/:id */
export const getExcludedHostname = asyncHandler(async (req: Request, res: Response) => {
  res.json({ success: true, data: toRule(await findRow(String(req.params.id))) });
});

/** POST /excluded-hostnames */
export const createExcludedHostname = asyncHandler(async (req: Request, res: Response) => {
  const input = createSchema.parse(req.body);
  await assertPatternFree(input.pattern);
  const now = new Date();
  const row: ExcludedHostname = {
    id: randomUUID(),
    pattern: input.pattern,
    onlyTo: await resolveProviders('onlyTo', input.onlyTo),
    excludeFrom: await resolveProviders('excludeFrom', input.excludeFrom),
    note: input.note ?? null,
    createdBy: actor(req),
    createdAt: now,
    updatedAt: now,
  };
  await withExclusionLock(() => getDatabase().insert(excludedHostnames).values(row));
  setAuditContext(req, { action: 'create', resourceType: 'excluded_hostname', resourceId: row.id, details: { pattern: row.pattern, onlyTo: row.onlyTo, excludeFrom: row.excludeFrom } });
  res.status(201).json({ success: true, data: toRule(row) });
});

/** PUT /excluded-hostnames/:id */
export const updateExcludedHostname = asyncHandler(async (req: Request, res: Response) => {
  const id = String(req.params.id);
  const input = updateSchema.parse(req.body);
  const before = await findRow(id);
  if (input.pattern !== undefined) await assertPatternFree(input.pattern, id);
  const changes: Partial<ExcludedHostname> = { updatedAt: new Date() };
  if (input.pattern !== undefined) changes.pattern = input.pattern;
  if (input.note !== undefined) changes.note = input.note;
  if (input.onlyTo !== undefined) changes.onlyTo = await resolveProviders('onlyTo', input.onlyTo);
  if (input.excludeFrom !== undefined) changes.excludeFrom = await resolveProviders('excludeFrom', input.excludeFrom);
  // One kind of rule per entry: setting one list clears the other
  if (changes.onlyTo) changes.excludeFrom = null;
  if (changes.excludeFrom) changes.onlyTo = null;
  await withExclusionLock(() => getDatabase().update(excludedHostnames).set(changes).where(eq(excludedHostnames.id, id)));
  const after = { ...before, ...changes };
  setAuditContext(req, {
    action: 'update',
    resourceType: 'excluded_hostname',
    resourceId: id,
    details: {
      before: { pattern: before.pattern, note: before.note, onlyTo: before.onlyTo, excludeFrom: before.excludeFrom },
      after: { pattern: after.pattern, note: after.note, onlyTo: after.onlyTo, excludeFrom: after.excludeFrom },
    },
  });
  res.json({ success: true, data: toRule(after) });
});

/** DELETE /excluded-hostnames/:id */
export const deleteExcludedHostname = asyncHandler(async (req: Request, res: Response) => {
  const id = String(req.params.id);
  const row = await findRow(id);
  await withExclusionLock(() => getDatabase().delete(excludedHostnames).where(eq(excludedHostnames.id, id)));
  setAuditContext(req, { action: 'delete', resourceType: 'excluded_hostname', resourceId: id, details: { pattern: row.pattern, note: row.note, onlyTo: row.onlyTo, excludeFrom: row.excludeFrom } });
  res.json({ success: true, data: toRule(row) });
});
