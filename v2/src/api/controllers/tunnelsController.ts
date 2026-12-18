/**
 * Tunnels Controller
 */
import type { Request, Response } from 'express';
import { container, ServiceTokens } from '../../core/ServiceContainer.js';
import { ApiError, asyncHandler, setAuditContext } from '../middleware/index.js';
import {
  createTunnelSchema,
  tunnelIngressRuleSchema,
  updateTunnelConfigSchema,
} from '../validation.js';
import type { TunnelManager } from '../../services/TunnelManager.js';
import type { DNSManager } from '../../services/DNSManager.js';

/**
 * Check if tunnel support is available without throwing
 */
function isTunnelSupportAvailable(): { available: boolean; reason?: string; manager?: TunnelManager } {
  if (!container.isInstantiated(ServiceTokens.TUNNEL_MANAGER)) {
    return { available: false, reason: 'Tunnel management not available' };
  }

  const tunnelManager = container.resolveSync<TunnelManager>(ServiceTokens.TUNNEL_MANAGER);

  if (!tunnelManager.isTunnelSupportAvailable()) {
    return { available: false, reason: 'No tunnel-capable provider configured' };
  }

  return { available: true, manager: tunnelManager };
}

/**
 * Get TunnelManager or throw error
 */
function getTunnelManager(): TunnelManager {
  const result = isTunnelSupportAvailable();

  if (!result.available || !result.manager) {
    throw ApiError.badRequest(result.reason ?? 'Tunnel management not available');
  }

  return result.manager;
}

/**
 * List all tunnels
 * Returns empty list with metadata if tunnel support isn't configured (no error)
 */
export const listTunnels = asyncHandler(async (req: Request, res: Response) => {
  const result = isTunnelSupportAvailable();

  if (!result.available || !result.manager) {
    // Return empty list gracefully instead of throwing error
    res.json({
      success: true,
      data: [],
      meta: {
        tunnelSupportAvailable: false,
        reason: result.reason,
      },
    });
    return;
  }

  const tunnelList = await result.manager.listTunnels();

  // Include ingress rules for each tunnel so the UI can show route counts
  const tunnelsWithRules = await Promise.all(
    tunnelList.map(async (tunnel) => {
      const ingressRules = await result.manager!.getIngressRules(tunnel.id);
      return { ...tunnel, ingressRules };
    })
  );

  res.json({
    success: true,
    data: tunnelsWithRules,
    meta: {
      tunnelSupportAvailable: true,
    },
  });
});

/**
 * Get a single tunnel
 */
export const getTunnel = asyncHandler(async (req: Request, res: Response) => {
  const id = req.params.id as string;
  const tunnelManager = getTunnelManager();

  const tunnel = await tunnelManager.getTunnel(id);

  if (!tunnel) {
    throw ApiError.notFound('Tunnel');
  }

  // Get ingress rules
  const ingressRules = await tunnelManager.getIngressRules(id);

  res.json({
    success: true,
    data: {
      ...tunnel,
      ingressRules,
    },
  });
});

/**
 * Create a new tunnel
 */
export const createTunnel = asyncHandler(async (req: Request, res: Response) => {
  const input = createTunnelSchema.parse(req.body);
  const tunnelManager = getTunnelManager();

  const tunnel = await tunnelManager.createTunnel({
    name: input.name,
    providerOptions: input.secret ? { secret: input.secret } : undefined,
  });

  setAuditContext(req, {
    action: 'create',
    resourceType: 'tunnel',
    resourceId: tunnel.id,
    details: { name: input.name },
  });

  res.status(201).json({
    success: true,
    data: tunnel,
  });
});

/**
 * Delete a tunnel
 */
export const deleteTunnel = asyncHandler(async (req: Request, res: Response) => {
  const id = req.params.id as string;
  const tunnelManager = getTunnelManager();

  const tunnel = await tunnelManager.getTunnel(id);
  if (!tunnel) {
    throw ApiError.notFound('Tunnel');
  }

  await tunnelManager.deleteTunnel(id);

  setAuditContext(req, {
    action: 'delete',
    resourceType: 'tunnel',
    resourceId: id,
    details: { name: tunnel.name },
  });

  res.json({
    success: true,
    message: 'Tunnel deleted',
  });
});

/**
 * List ingress rules for a tunnel
 */
export const listIngressRules = asyncHandler(async (req: Request, res: Response) => {
  const id = req.params.id as string;
  const tunnelManager = getTunnelManager();

  const tunnel = await tunnelManager.getTunnel(id);
  if (!tunnel) {
    throw ApiError.notFound('Tunnel');
  }

  const rules = await tunnelManager.getIngressRules(id);

  res.json({
    success: true,
    data: rules,
  });
});

/**
 * A tunnel route writes a CNAME at the tunnel's provider, so provider rules apply to manual
 * routes too: excludeFrom (or an onlyTo naming other providers) means never.
 */
async function assertTunnelAllowed(hostname: string): Promise<void> {
  if (!container.has(ServiceTokens.DNS_MANAGER)) return;
  const blockedBy = await container.resolveSync<DNSManager>(ServiceTokens.DNS_MANAGER).tunnelRuleBlocking(hostname);
  if (blockedBy) {
    throw new ApiError(
      409,
      `The exclusion rule ${blockedBy} keeps ${hostname} off the tunnel's provider, so it cannot be routed through a tunnel`,
      'BLOCKED_BY_PROVIDER_RULE',
      { pattern: blockedBy }
    );
  }
}

/**
 * Add an ingress rule
 */
export const addIngressRule = asyncHandler(async (req: Request, res: Response) => {
  const id = req.params.id as string;
  const input = tunnelIngressRuleSchema.parse(req.body);
  const tunnelManager = getTunnelManager();

  const tunnel = await tunnelManager.getTunnel(id);
  if (!tunnel) {
    throw ApiError.notFound('Tunnel');
  }
  await assertTunnelAllowed(input.hostname);

  const rule = await tunnelManager.addIngressRule(id, {
    hostname: input.hostname,
    service: input.service,
    path: input.path,
    options: input.originRequest as Record<string, unknown> | undefined,
  });

  setAuditContext(req, {
    action: 'create',
    resourceType: 'tunnelIngressRule',
    resourceId: rule.id,
    details: { tunnelId: id, hostname: input.hostname },
  });

  res.status(201).json({
    success: true,
    data: rule,
  });
});

/**
 * Remove an ingress rule
 */
export const removeIngressRule = asyncHandler(async (req: Request, res: Response) => {
  const id = req.params.id as string;
  const hostname = req.params.hostname as string;
  const tunnelManager = getTunnelManager();

  const tunnel = await tunnelManager.getTunnel(id);
  if (!tunnel) {
    throw ApiError.notFound('Tunnel');
  }

  await tunnelManager.removeIngressRule(id, hostname);

  setAuditContext(req, {
    action: 'delete',
    resourceType: 'tunnelIngressRule',
    details: { tunnelId: id, hostname },
  });

  res.json({
    success: true,
    message: 'Ingress rule removed',
  });
});

/**
 * Update tunnel configuration (all ingress rules)
 */
export const updateTunnelConfig = asyncHandler(async (req: Request, res: Response) => {
  const id = req.params.id as string;
  const input = updateTunnelConfigSchema.parse(req.body);
  const tunnelManager = getTunnelManager();

  const tunnel = await tunnelManager.getTunnel(id);
  if (!tunnel) {
    throw ApiError.notFound('Tunnel');
  }
  for (const rule of input.ingress) {
    if (rule.hostname) await assertTunnelAllowed(rule.hostname);
  }

  await tunnelManager.deployRouteConfig(id, {
    routes: input.ingress.map((rule) => ({
      hostname: rule.hostname,
      service: rule.service,
      path: rule.path,
      options: rule.originRequest as Record<string, unknown> | undefined,
    })),
  });

  setAuditContext(req, {
    action: 'deploy',
    resourceType: 'tunnel',
    resourceId: id,
    details: { ingressCount: input.ingress.length },
  });

  // Get updated ingress rules
  const rules = await tunnelManager.getIngressRules(id);

  res.json({
    success: true,
    data: {
      tunnel,
      ingressRules: rules,
    },
    message: 'Tunnel configuration updated',
  });
});

/**
 * Get tunnel connector token
 */
export const getTunnelToken = asyncHandler(async (req: Request, res: Response) => {
  const id = req.params.id as string;
  const tunnelManager = getTunnelManager();

  const tunnel = await tunnelManager.getTunnel(id);
  if (!tunnel) {
    throw ApiError.notFound('Tunnel');
  }

  const connectorInfo = await tunnelManager.getConnectorInfo(id);

  res.json({
    success: true,
    data: {
      token: connectorInfo.token,
      tunnelId: tunnel.externalTunnelId,
      tunnelName: tunnel.name,
      dockerRunCommand: connectorInfo.instructions.dockerRun,
      dockerComposeSnippet: connectorInfo.instructions.dockerCompose,
    },
  });
});

/**
 * Update an ingress rule
 */
export const updateIngressRule = asyncHandler(async (req: Request, res: Response) => {
  const id = req.params.id as string;
  const hostname = req.params.hostname as string;
  const input = tunnelIngressRuleSchema.parse(req.body);
  const tunnelManager = getTunnelManager();

  const tunnel = await tunnelManager.getTunnel(id);
  if (!tunnel) {
    throw ApiError.notFound('Tunnel');
  }

  await assertTunnelAllowed(input.hostname);

  // Remove old rule and add updated one
  await tunnelManager.removeIngressRule(id, hostname);
  const rule = await tunnelManager.addIngressRule(id, {
    hostname: input.hostname,
    service: input.service,
    path: input.path,
    options: input.originRequest as Record<string, unknown> | undefined,
  });

  setAuditContext(req, {
    action: 'update',
    resourceType: 'tunnelIngressRule',
    resourceId: rule.id,
    details: { tunnelId: id, hostname: input.hostname },
  });

  res.json({
    success: true,
    data: rule,
  });
});

/**
 * Deploy tunnel (alias for update config)
 */
export const deployTunnel = asyncHandler(async (req: Request, res: Response) => {
  const id = req.params.id as string;
  const tunnelManager = getTunnelManager();

  const tunnel = await tunnelManager.getTunnel(id);
  if (!tunnel) {
    throw ApiError.notFound('Tunnel');
  }

  // Get current ingress rules and redeploy
  const rules = await tunnelManager.getIngressRules(id);

  if (rules.length === 0) {
    throw ApiError.badRequest('Tunnel has no ingress rules to deploy');
  }

  await tunnelManager.deployRouteConfig(id, {
    routes: rules.map((rule) => ({
      hostname: rule.hostname,
      service: rule.service,
      path: rule.path,
    })),
  });

  setAuditContext(req, {
    action: 'deploy',
    resourceType: 'tunnel',
    resourceId: id,
  });

  res.json({
    success: true,
    message: 'Tunnel deployed',
  });
});
