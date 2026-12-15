/**
 * API Routes
 * Main router that combines all route groups
 */
import { Router } from 'express';
import {
  authenticate,
  optionalAuthenticate,
  requireRole,
  requireInteractiveSession,
  requirePermission,
  denyScopedKeys,
  standardRateLimit,
  authRateLimit,
  auditMiddleware,
} from '../middleware/index.js';
import { getConfig } from '../../config/ConfigManager.js';

// Controllers
import {
  healthCheck,
  readinessCheck,
  livenessCheck,
  getApplicationLogs,
} from '../controllers/healthController.js';

import {
  login,
  logout,
  getCurrentUser,
  updateProfile,
  createApiKeyHandler,
  listApiKeys,
  revokeApiKey,
  listSessions,
  revokeSessionHandler,
  revokeAllSessions,
} from '../controllers/authController.js';

import {
  listRecords,
  getRecord,
  createRecord,
  multiCreateRecord,
  updateRecord,
  deleteRecord,
  bulkDeleteRecords,
  syncRecords,
  toggleManaged,
  exportRecords,
  importRecords,
  extendGracePeriod,
} from '../controllers/dnsController.js';

import {
  listProviderTypes,
  getProviderType,
  listProviders,
  getProvider,
  createProviderHandler,
  updateProvider,
  deleteProvider,
  testProvider,
  testProviderCredentials,
  discoverRecords,
} from '../controllers/providersController.js';

import {
  listTunnels,
  getTunnel,
  createTunnel,
  deleteTunnel,
  listIngressRules,
  addIngressRule,
  removeIngressRule,
  updateIngressRule,
  updateTunnelConfig,
  deployTunnel,
  getTunnelToken,
} from '../controllers/tunnelsController.js';

import {
  listWebhooks,
  getWebhook,
  createWebhook,
  updateWebhook,
  deleteWebhook,
  testWebhook,
  getWebhookDeliveries,
} from '../controllers/webhooksController.js';

import {
  listUsers,
  getUser,
  createUser,
  updateUser,
  deleteUser,
} from '../controllers/usersController.js';

import {
  listSettings,
  getSetting,
  updateSetting,
  updateBulkSettings,
  deleteSetting,
  getSettingsSchema,
  getSettingsByCategory,
  resetSetting,
} from '../controllers/settingsController.js';

import {
  listAuditLogs,
  getAuditLog,
  getAuditStats,
} from '../controllers/auditController.js';

import {
  listSecurityLogs,
  getSecurityLog,
  getSecurityStats,
} from '../controllers/securityController.js';

import {
  listPreservedHostnames,
  getPreservedHostname,
  createPreservedHostname,
  updatePreservedHostname,
  deletePreservedHostname,
  bulkDeletePreservedHostnames,
} from '../controllers/preservedHostnamesController.js';

import {
  listOverrides,
  getOverride,
  createOverride,
  updateOverride,
  deleteOverride,
  bulkDeleteOverrides,
  createOverrideFromRecord,
} from '../controllers/overridesController.js';

import { listHostnames, explainHostnameHandler, publicDnsHandler, refreshHostnames } from '../controllers/hostnamesController.js';
import {
  listExcludedHostnames,
  getExcludedHostname,
  createExcludedHostname,
  updateExcludedHostname,
  deleteExcludedHostname,
  clearUnmigrated,
} from '../controllers/excludedHostnamesController.js';

import {
  listPreferences,
  getPreference,
  updatePreference,
  deletePreference,
} from '../controllers/preferencesController.js';

import {
  oidcLogin,
  oidcCallback,
} from '../controllers/oidcController.js';

const router = Router();

// Apply standard rate limiting to all routes
router.use(standardRateLimit);

// Health check routes (no auth required)
router.get('/health', healthCheck);
router.get('/health/ready', readinessCheck);
router.get('/health/live', livenessCheck);

// Application logs (requires auth)
// Admin only: the buffer holds stack traces, provider errors, usernames and client IPs
router.get('/logs', authenticate, requireRole('admin'), getApplicationLogs);

// Public auth config (no auth required — used by frontend to determine auth mode)
router.get('/auth/config', (_req, res) => {
  const config = getConfig();
  const data: Record<string, unknown> = { mode: config.security.authMode };

  if (config.security.authMode === 'oidc' && config.oidc) {
    data.oidc = {
      loginUrl: '/api/v1/auth/oidc/login',
      allowLocalLogin: config.oidc.allowLocalLogin,
      logoutUrl: config.oidc.logoutUrl ?? null,
    };
  }

  res.json({ success: true, data });
});

// OIDC routes (public, rate-limited)
router.get('/auth/oidc/login', authRateLimit, oidcLogin);
router.get('/auth/oidc/callback', authRateLimit, oidcCallback);

// Auth routes
const authRouter = Router();
authRouter.post('/login', authRateLimit, login);
authRouter.post('/logout', authenticate, logout);
authRouter.get('/me', authenticate, denyScopedKeys, getCurrentUser);
authRouter.put('/profile', authenticate, requireInteractiveSession, auditMiddleware, updateProfile);
authRouter.post('/api-keys', authenticate, requireInteractiveSession, auditMiddleware, createApiKeyHandler);
authRouter.get('/api-keys', authenticate, denyScopedKeys, listApiKeys);
authRouter.delete('/api-keys/:id', authenticate, requireInteractiveSession, auditMiddleware, revokeApiKey);
authRouter.get('/sessions', authenticate, denyScopedKeys, listSessions);
authRouter.delete('/sessions/:id', authenticate, requireInteractiveSession, auditMiddleware, revokeSessionHandler);
authRouter.post('/sessions/revoke-all', authenticate, requireInteractiveSession, auditMiddleware, revokeAllSessions);
router.use('/auth', authRouter);

// DNS Records routes
const dnsRouter = Router();
dnsRouter.use(authenticate);
dnsRouter.use(auditMiddleware);
dnsRouter.get('/records', requirePermission('read', 'records:read'), listRecords);
dnsRouter.get('/records/export', requirePermission('read'), exportRecords);
dnsRouter.get('/records/:id', requirePermission('read', 'records:read'), getRecord);
dnsRouter.post('/records', requirePermission('write'), createRecord);
dnsRouter.post('/records/multi-create', requirePermission('write'), multiCreateRecord);
dnsRouter.post('/records/import', requirePermission('write'), importRecords);
dnsRouter.put('/records/:id', requirePermission('write'), updateRecord);
dnsRouter.delete('/records/:id', requirePermission('write'), deleteRecord);
dnsRouter.post('/records/sync', requirePermission('write', 'sync:write'), syncRecords);
dnsRouter.post('/records/bulk-delete', requirePermission('write'), bulkDeleteRecords);
dnsRouter.patch('/records/:id/managed', requirePermission('write'), toggleManaged);
dnsRouter.patch('/records/:id/extend-grace', requirePermission('write'), extendGracePeriod);
router.use('/dns', dnsRouter);

// Hostnames: what TrafegoDNS decided for each name in the last sync, and why (read-only)
const hostnamesRouter = Router();
hostnamesRouter.use(authenticate);
hostnamesRouter.get('/', requirePermission('read', 'hostnames:read'), listHostnames);
hostnamesRouter.get('/:hostname/explain', requirePermission('read', 'hostnames:read'), explainHostnameHandler);
hostnamesRouter.get('/:hostname/public', requirePermission('read', 'hostnames:read'), publicDnsHandler);
hostnamesRouter.post('/refresh', requirePermission('write', 'sync:write'), refreshHostnames);
router.use('/hostnames', hostnamesRouter);

// Providers routes
const providersRouter = Router();
providersRouter.use(authenticate);
providersRouter.use(auditMiddleware);
// Provider types - must be before /:id routes
providersRouter.get('/types', requirePermission('read'), listProviderTypes);
providersRouter.get('/types/:type', requirePermission('read'), getProviderType);
providersRouter.get('/', requirePermission('read', 'providers:read'), listProviders);
// Test credentials before creating (must be before /:id routes)
providersRouter.post('/test', requireRole('admin'), testProviderCredentials);
// Not providers:read: this returns masked credentials (with their last characters)
providersRouter.get('/:id', requirePermission('read'), getProvider);
providersRouter.post('/', requireRole('admin'), createProviderHandler);
providersRouter.put('/:id', requireRole('admin'), updateProvider);
providersRouter.delete('/:id', requireRole('admin'), deleteProvider);
// write, not read: a test logs in to the provider and returns its error text
providersRouter.post('/:id/test', requirePermission('write'), testProvider);
providersRouter.post('/:id/discover', requirePermission('write'), discoverRecords);
router.use('/providers', providersRouter);

// Tunnels routes
const tunnelsRouter = Router();
tunnelsRouter.use(authenticate);
tunnelsRouter.use(auditMiddleware);
tunnelsRouter.get('/', requirePermission('read'), listTunnels);
tunnelsRouter.get('/:id', requirePermission('read'), getTunnel);
tunnelsRouter.get('/:id/token', requireRole('admin'), getTunnelToken);
tunnelsRouter.post('/', requirePermission('write'), createTunnel);
tunnelsRouter.delete('/:id', requirePermission('write'), deleteTunnel);
tunnelsRouter.get('/:id/ingress', requirePermission('read'), listIngressRules);
// Admin only: an ingress rule publishes an arbitrary origin (any LAN host, even a
// Docker socket reachable from cloudflared) to the internet
tunnelsRouter.post('/:id/ingress', requireRole('admin'), addIngressRule);
tunnelsRouter.put('/:id/ingress/:hostname', requireRole('admin'), updateIngressRule);
tunnelsRouter.delete('/:id/ingress/:hostname', requirePermission('write'), removeIngressRule);
tunnelsRouter.put('/:id/config', requirePermission('write'), updateTunnelConfig);
tunnelsRouter.post('/:id/deploy', requirePermission('write'), deployTunnel);
router.use('/tunnels', tunnelsRouter);

// Webhooks routes
const webhooksRouter = Router();
webhooksRouter.use(authenticate);
webhooksRouter.use(auditMiddleware);
webhooksRouter.get('/', requirePermission('read', 'webhooks:read'), listWebhooks);
webhooksRouter.get('/:id', requirePermission('read', 'webhooks:read'), getWebhook);
webhooksRouter.post('/', requirePermission('write', 'webhooks:write'), createWebhook);
webhooksRouter.put('/:id', requirePermission('write', 'webhooks:write'), updateWebhook);
webhooksRouter.delete('/:id', requirePermission('write', 'webhooks:write'), deleteWebhook);
webhooksRouter.post('/:id/test', requirePermission('write', 'webhooks:write'), testWebhook);
webhooksRouter.get('/:id/deliveries', requirePermission('read', 'webhooks:read'), getWebhookDeliveries);
router.use('/webhooks', webhooksRouter);

// Users routes (admin only)
const usersRouter = Router();
usersRouter.use(authenticate);
usersRouter.use(requireRole('admin'));
usersRouter.use(auditMiddleware);
usersRouter.get('/', listUsers);
usersRouter.get('/:id', getUser);
usersRouter.post('/', createUser);
usersRouter.put('/:id', updateUser);
usersRouter.delete('/:id', deleteUser);
router.use('/users', usersRouter);

// Settings routes
const settingsRouter = Router();
settingsRouter.use(authenticate);
settingsRouter.use(auditMiddleware);
settingsRouter.get('/schema', requirePermission('read'), getSettingsSchema);
settingsRouter.get('/categories', requirePermission('read'), getSettingsByCategory);
settingsRouter.get('/', requirePermission('read'), listSettings);
settingsRouter.get('/:key', requirePermission('read'), getSetting);
settingsRouter.put('/:key', requireRole('admin'), updateSetting);
settingsRouter.put('/', requireRole('admin'), updateBulkSettings);
settingsRouter.post('/:key/reset', requireRole('admin'), resetSetting);
settingsRouter.delete('/:key', requireRole('admin'), deleteSetting);
router.use('/settings', settingsRouter);

// Audit routes (admin only)
const auditRouter = Router();
auditRouter.use(authenticate);
auditRouter.use(requireRole('admin'));
auditRouter.get('/', listAuditLogs);
auditRouter.get('/stats', getAuditStats);
auditRouter.get('/:id', getAuditLog);
router.use('/audit', auditRouter);

// Security logs routes (admin only)
const securityRouter = Router();
securityRouter.use(authenticate);
securityRouter.use(requireRole('admin'));
securityRouter.get('/', listSecurityLogs);
securityRouter.get('/stats', getSecurityStats);
securityRouter.get('/:id', getSecurityLog);
router.use('/security', securityRouter);

// Preserved Hostnames routes
const preservedRouter = Router();
preservedRouter.use(authenticate);
preservedRouter.use(auditMiddleware);
preservedRouter.get('/', requirePermission('read', 'preserved:read'), listPreservedHostnames);
preservedRouter.post('/', requirePermission('write', 'preserved:write'), createPreservedHostname);
preservedRouter.post('/bulk-delete', requirePermission('write', 'preserved:write'), bulkDeletePreservedHostnames);
preservedRouter.get('/:id', requirePermission('read', 'preserved:read'), getPreservedHostname);
preservedRouter.put('/:id', requirePermission('write', 'preserved:write'), updatePreservedHostname);
preservedRouter.delete('/:id', requirePermission('write', 'preserved:write'), deletePreservedHostname);
router.use('/preserved-hostnames', preservedRouter);

// Excluded Hostnames routes (names TrafegoDNS never creates, updates or deletes)
const excludedRouter = Router();
excludedRouter.use(authenticate);
excludedRouter.use(auditMiddleware);
excludedRouter.get('/', requirePermission('read', 'exclusions:read'), listExcludedHostnames);
excludedRouter.post('/', requirePermission('write', 'exclusions:write'), createExcludedHostname);
excludedRouter.delete('/unmigrated', requirePermission('write', 'exclusions:write'), clearUnmigrated);
excludedRouter.get('/:id', requirePermission('read', 'exclusions:read'), getExcludedHostname);
excludedRouter.put('/:id', requirePermission('write', 'exclusions:write'), updateExcludedHostname);
excludedRouter.delete('/:id', requirePermission('write', 'exclusions:write'), deleteExcludedHostname);
router.use('/excluded-hostnames', excludedRouter);

// Hostname Overrides routes (per-hostname settings that persist across syncs)
const overridesRouter = Router();
overridesRouter.use(authenticate);
overridesRouter.use(auditMiddleware);
overridesRouter.get('/', requirePermission('read', 'overrides:read'), listOverrides);
overridesRouter.post('/', requirePermission('write', 'overrides:write'), createOverride);
overridesRouter.post('/bulk-delete', requirePermission('write', 'overrides:write'), bulkDeleteOverrides);
overridesRouter.post('/from-record', requirePermission('write', 'overrides:write'), createOverrideFromRecord);
overridesRouter.get('/:id', requirePermission('read', 'overrides:read'), getOverride);
overridesRouter.put('/:id', requirePermission('write', 'overrides:write'), updateOverride);
overridesRouter.delete('/:id', requirePermission('write', 'overrides:write'), deleteOverride);
router.use('/overrides', overridesRouter);

// User Preferences routes (per-user UI settings like table columns, view options)
const preferencesRouter = Router();
preferencesRouter.use(authenticate);
preferencesRouter.use(denyScopedKeys);
preferencesRouter.get('/', listPreferences);
preferencesRouter.get('/:key', getPreference);
preferencesRouter.put('/:key', updatePreference);
preferencesRouter.delete('/:key', deletePreference);
router.use('/preferences', preferencesRouter);

export { router as apiRouter };
