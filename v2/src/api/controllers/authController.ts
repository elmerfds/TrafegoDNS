/**
 * Authentication Controller
 */
import type { Request, Response } from 'express';
import { v4 as uuidv4 } from 'uuid';
import bcrypt from 'bcrypt';
import { getDatabase } from '../../database/connection.js';
import { users, apiKeys } from '../../database/schema/index.js';
import { eq } from 'drizzle-orm';
import {
  ApiError,
  asyncHandler,
  generateToken,
  generateApiKey,
  hashApiKey,
  setAuditContext,
  JWT_EXPIRES_IN_SECONDS,
} from '../middleware/index.js';
import { loginSchema, createApiKeySchema, securePasswordSchema, updateProfileSchema } from '../validation.js';
import { getConfig } from '../../config/ConfigManager.js';
import { sessionService, hashToken } from '../../services/SessionService.js';
import { securityLogService } from '../../services/SecurityLogService.js';
import { getClientIp, isRequestSecure } from '../requestUtils.js';
import { loginLockedFor, recordLoginFailure, clearLoginFailures } from '../loginThrottle.js';
import { createChildLogger } from '../../core/Logger.js';
import { ROLE_ALLOWED_PERMISSIONS, persistableUserId } from '../../core/syntheticUsers.js';

const logger = createChildLogger({ service: 'AuthController' });

// Lower cost under tests only (keeps the suite from saturating the host); production uses 12
const BCRYPT_ROUNDS = process.env.NODE_ENV === 'test' ? 4 : 12;

// Compared against when the username does not exist, so a miss costs the same
// bcrypt time as a wrong password (no username enumeration by timing)
const DUMMY_PASSWORD_HASH = bcrypt.hashSync('timing-equaliser-not-a-real-password', BCRYPT_ROUNDS);

/** Session cookie options shared by local and OIDC login */
export function sessionCookieOptions(secure: boolean) {
  return {
    httpOnly: true,
    secure,
    sameSite: 'strict' as const,
    maxAge: JWT_EXPIRES_IN_SECONDS * 1000,
    path: '/api/',
  };
}

/**
 * Login with username/password
 */
export const login = asyncHandler(async (req: Request, res: Response) => {
  // When auth is disabled, return synthetic anonymous credentials
  const config = getConfig();
  if (config.security.authMode === 'none') {
    res.json({
      success: true,
      data: {
        token: 'auth-disabled',
        user: {
          id: 'anonymous',
          username: 'anonymous',
          email: 'anonymous@trafegodns.local',
          role: 'admin',
          avatar: null,
        },
      },
    });
    return;
  }

  // Block local login when OIDC-only mode is active
  if (config.security.authMode === 'oidc' && !config.oidc?.allowLocalLogin) {
    throw ApiError.badRequest('Local login is disabled. Please sign in with SSO.');
  }

  const { username, password } = loginSchema.parse(req.body);
  const clientIp = getClientIp(req);
  const userAgent = req.headers['user-agent'];

  const lockedFor = loginLockedFor(username);
  if (lockedFor > 0) {
    void securityLogService.logEvent({
      eventType: 'login_failure',
      ipAddress: clientIp,
      userAgent,
      authMethod: 'local',
      success: false,
      failureReason: 'account_throttled',
      details: { username },
    });
    res.setHeader('Retry-After', String(lockedFor));
    throw new ApiError(429, 'Too many failed sign-in attempts for this account. Try again later.', 'RATE_LIMITED');
  }

  const db = getDatabase();
  const [user] = await db
    .select()
    .from(users)
    .where(eq(users.username, username))
    .limit(1);

  if (!user) {
    await bcrypt.compare(password, DUMMY_PASSWORD_HASH);
    recordLoginFailure(username);
    void securityLogService.logEvent({
      eventType: 'login_failure',
      ipAddress: clientIp,
      userAgent,
      authMethod: 'local',
      success: false,
      failureReason: 'user_not_found',
      details: { username },
    });
    throw ApiError.unauthorized('Invalid credentials');
  }

  // OIDC users cannot log in with local credentials
  if (!user.passwordHash) {
    void securityLogService.logEvent({
      eventType: 'login_failure',
      userId: user.id,
      ipAddress: clientIp,
      userAgent,
      authMethod: 'local',
      success: false,
      failureReason: 'oidc_user',
    });
    throw ApiError.unauthorized('This account uses SSO. Please sign in with your identity provider.');
  }

  const passwordMatch = await bcrypt.compare(password, user.passwordHash);
  if (!passwordMatch) {
    void securityLogService.logEvent({
      eventType: 'login_failure',
      userId: user.id,
      ipAddress: clientIp,
      userAgent,
      authMethod: 'local',
      success: false,
      failureReason: 'invalid_password',
    });
    recordLoginFailure(username);
    throw ApiError.unauthorized('Invalid credentials');
  }

  clearLoginFailures(username);

  // Update last login
  await db
    .update(users)
    .set({ lastLoginAt: new Date() })
    .where(eq(users.id, user.id));

  // Generate JWT
  const token = generateToken({
    id: user.id,
    username: user.username,
    email: user.email,
    role: user.role,
  });

  // Create session
  await sessionService.createSession({
    userId: user.id,
    token,
    authMethod: 'local',
    ipAddress: clientIp,
    userAgent,
    expiresInSeconds: JWT_EXPIRES_IN_SECONDS,
  });

  // Log security event
  void securityLogService.logEvent({
    eventType: 'login_success',
    userId: user.id,
    ipAddress: clientIp,
    userAgent,
    authMethod: 'local',
    success: true,
  });

  // Set audit context
  setAuditContext(req, {
    action: 'login',
    resourceType: 'user',
    resourceId: user.id,
  });

  // Set cookie — restrict to /api/ path to avoid sending token with static asset requests
  res.cookie('token', token, sessionCookieOptions(isRequestSecure(req)));

  res.json({
    success: true,
    data: {
      token,
      user: {
        id: user.id,
        username: user.username,
        email: user.email,
        role: user.role,
        avatar: user.avatar,
      },
    },
  });
});

/**
 * Logout (clear cookie)
 */
export const logout = asyncHandler(async (req: Request, res: Response) => {
  // Revoke session if we have one
  if (req.sessionId && req.user) {
    await sessionService.revokeSession(req.sessionId, req.user.id);
  }

  // Log security event
  void securityLogService.logEvent({
    eventType: 'logout',
    userId: req.user?.id,
    sessionId: req.sessionId,
    ipAddress: getClientIp(req),
    userAgent: req.headers['user-agent'],
    authMethod: 'local',
    success: true,
  });

  setAuditContext(req, {
    action: 'logout',
    resourceType: 'user',
    resourceId: req.user?.id,
  });

  res.clearCookie('token', { path: '/api/' });
  // Also clear legacy cookies issued with path '/' before the path was restricted
  res.clearCookie('token', { path: '/' });

  res.json({
    success: true,
    message: 'Logged out successfully',
  });
});

/**
 * Get current user
 */
export const getCurrentUser = asyncHandler(async (req: Request, res: Response) => {
  if (!req.user) {
    throw ApiError.unauthorized();
  }

  const db = getDatabase();
  const [user] = await db
    .select({
      id: users.id,
      username: users.username,
      email: users.email,
      role: users.role,
      avatar: users.avatar,
      authProvider: users.authProvider,
      createdAt: users.createdAt,
      lastLoginAt: users.lastLoginAt,
    })
    .from(users)
    .where(eq(users.id, req.user.id))
    .limit(1);

  if (!user) {
    throw ApiError.notFound('User');
  }

  res.json({
    success: true,
    data: user,
  });
});


/**
 * Create API key
 */
export const createApiKeyHandler = asyncHandler(async (req: Request, res: Response) => {
  const input = createApiKeySchema.parse(req.body);
  const db = getDatabase();

  // OWASP A01: Validate requested permissions don't exceed user's role
  const userRole = req.user?.role ?? 'readonly';
  const allowedPerms = ROLE_ALLOWED_PERMISSIONS[userRole] ?? ['read'];
  const invalidPerms = input.permissions.filter(p => !allowedPerms.includes(p));
  if (invalidPerms.length > 0) {
    throw ApiError.forbidden(
      `Your role (${userRole}) cannot grant these permissions: ${invalidPerms.join(', ')}`
    );
  }

  // Keys act on behalf of a real user; synthetic principals (global API key,
  // auth disabled) have no user row to own one.
  const ownerId = persistableUserId(req.user?.id);
  if (!ownerId) {
    throw ApiError.badRequest('API keys must be created by a user account');
  }

  // Generate API key
  const { key, prefix, hash } = generateApiKey();

  const id = uuidv4();
  await db.insert(apiKeys).values({
    id,
    userId: ownerId,
    name: input.name,
    keyHash: hash,
    keyPrefix: prefix,
    permissions: JSON.stringify(input.permissions),
    expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
    createdAt: new Date(),
    updatedAt: new Date(),
  });

  setAuditContext(req, {
    action: 'create',
    resourceType: 'apiKey',
    resourceId: id,
  });

  res.status(201).json({
    success: true,
    data: {
      id,
      name: input.name,
      key, // Only returned once!
      prefix,
      permissions: input.permissions,
      expiresAt: input.expiresAt,
    },
    message: 'API key created. Save the key - it will not be shown again.',
  });
});

/**
 * List API keys for current user
 */
export const listApiKeys = asyncHandler(async (req: Request, res: Response) => {
  const db = getDatabase();

  let query = db
    .select({
      id: apiKeys.id,
      name: apiKeys.name,
      keyPrefix: apiKeys.keyPrefix,
      permissions: apiKeys.permissions,
      expiresAt: apiKeys.expiresAt,
      lastUsedAt: apiKeys.lastUsedAt,
      createdAt: apiKeys.createdAt,
    })
    .from(apiKeys);

  // Admins (including global API key and anonymous/auth-disabled) see all keys.
  // All other authenticated users see only their own keys.
  const isAdmin =
    req.user?.role === 'admin' ||
    req.authMethod === 'global_apikey' ||
    req.authMethod === 'anonymous';
  const keys = isAdmin
    ? await query
    : await query.where(eq(apiKeys.userId, req.user!.id));

  res.json({
    success: true,
    data: keys.map((key) => ({
      ...key,
      permissions: JSON.parse(key.permissions),
    })),
  });
});

/**
 * Revoke API key
 */
export const revokeApiKey = asyncHandler(async (req: Request, res: Response) => {
  const id = req.params.id as string;
  const db = getDatabase();

  // Check key exists and belongs to user (or user is admin)
  const [key] = await db.select().from(apiKeys).where(eq(apiKeys.id, id)).limit(1);

  if (!key) {
    throw ApiError.notFound('API key');
  }

  // Only owner or admin can revoke
  if (key.userId !== req.user?.id && req.user?.role !== 'admin') {
    throw ApiError.forbidden('Cannot revoke this API key');
  }

  await db.delete(apiKeys).where(eq(apiKeys.id, id));

  setAuditContext(req, {
    action: 'delete',
    resourceType: 'apiKey',
    resourceId: id,
  });

  res.json({
    success: true,
    message: 'API key revoked',
  });
});

/**
 * Update current user's own profile (email, password, avatar)
 */
export const updateProfile = asyncHandler(async (req: Request, res: Response) => {
  if (!req.user) {
    throw ApiError.unauthorized();
  }

  const { email, password, currentPassword, avatar } = updateProfileSchema.parse(req.body);
  const db = getDatabase();

  // Check user exists
  const [existing] = await db.select().from(users).where(eq(users.id, req.user.id)).limit(1);
  if (!existing) {
    throw ApiError.notFound('User');
  }

  // Check email conflict if changing
  if (email && email !== existing.email) {
    const [emailConflict] = await db
      .select()
      .from(users)
      .where(eq(users.email, email))
      .limit(1);

    if (emailConflict) {
      throw ApiError.conflict('Email already in use');
    }
  }

  // Build update object
  const updateData: Record<string, unknown> = { updatedAt: new Date() };
  if (email !== undefined) updateData.email = email;
  if (password !== undefined) {
    // Block password changes for OIDC users
    if (existing.authProvider === 'oidc') {
      throw ApiError.badRequest('Password cannot be changed for SSO accounts. Manage your password through your identity provider.');
    }
    // Enforce same complexity as createUser/updateUser (OWASP A07)
    securePasswordSchema.parse(password);
    // Re-authenticate: a stolen session alone must not be enough to take over the account
    if (existing.passwordHash) {
      if (!currentPassword || !(await bcrypt.compare(currentPassword, existing.passwordHash))) {
        throw ApiError.badRequest('Current password is incorrect');
      }
    }
    updateData.passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
  }
  if (avatar !== undefined) {
    // Validate avatar is a data URI or URL, or null to remove
    if (avatar !== null && avatar !== '') {
      const isDataUri = avatar.startsWith('data:image/');
      const isUrl = avatar.startsWith('http://') || avatar.startsWith('https://');
      if (!isDataUri && !isUrl) {
        throw ApiError.badRequest('Avatar must be a data URI or URL');
      }
      // Limit base64 size to ~500KB (after encoding, roughly 670KB string)
      if (isDataUri && avatar.length > 700000) {
        throw ApiError.badRequest('Avatar image too large (max 500KB)');
      }
    }
    updateData.avatar = avatar || null;
  }

  if (Object.keys(updateData).length === 1) {
    throw ApiError.badRequest('No changes to save');
  }

  await db.update(users).set(updateData).where(eq(users.id, req.user.id));

  // Log password change as security event; sign out every other session
  if (password !== undefined) {
    await sessionService.revokeAllUserSessions(req.user.id, req.sessionId);
    void securityLogService.logEvent({
      eventType: 'password_change',
      userId: req.user.id,
      sessionId: req.sessionId,
      ipAddress: getClientIp(req),
      userAgent: req.headers['user-agent'],
      authMethod: 'local',
      success: true,
    });
  }

  setAuditContext(req, {
    action: 'update',
    resourceType: 'user',
    resourceId: req.user.id,
    details: { self: true, avatarChanged: avatar !== undefined },
  });

  const [user] = await db
    .select({
      id: users.id,
      username: users.username,
      email: users.email,
      role: users.role,
      avatar: users.avatar,
      createdAt: users.createdAt,
      lastLoginAt: users.lastLoginAt,
    })
    .from(users)
    .where(eq(users.id, req.user.id))
    .limit(1);

  res.json({
    success: true,
    data: user,
  });
});

/**
 * List active sessions for current user
 */
export const listSessions = asyncHandler(async (req: Request, res: Response) => {
  if (!req.user) {
    throw ApiError.unauthorized();
  }

  // Get current token hash for "isCurrent" flag
  const authHeader = req.headers.authorization;
  const tokenCookie = req.cookies?.token as string | undefined;
  const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : tokenCookie;
  const currentTokenHash = token ? hashToken(token) : undefined;

  const sessions = await sessionService.listUserSessions(req.user.id, currentTokenHash);

  res.json({
    success: true,
    data: sessions,
  });
});

/**
 * Revoke a specific session
 */
export const revokeSessionHandler = asyncHandler(async (req: Request, res: Response) => {
  if (!req.user) {
    throw ApiError.unauthorized();
  }

  const sessionId = req.params.id as string;

  // Prevent revoking current session (use logout instead)
  if (sessionId === req.sessionId) {
    throw ApiError.badRequest('Cannot revoke current session. Use logout instead.');
  }

  const revoked = await sessionService.revokeSession(sessionId, req.user.id);
  if (!revoked) {
    throw ApiError.notFound('Session');
  }

  // Log security event
  void securityLogService.logEvent({
    eventType: 'session_revoked',
    userId: req.user.id,
    sessionId,
    ipAddress: getClientIp(req),
    userAgent: req.headers['user-agent'],
    success: true,
    details: { revokedSessionId: sessionId },
  });

  setAuditContext(req, {
    action: 'delete',
    resourceType: 'session',
    resourceId: sessionId,
  });

  res.json({
    success: true,
    message: 'Session revoked',
  });
});

/**
 * Revoke all sessions except current
 */
export const revokeAllSessions = asyncHandler(async (req: Request, res: Response) => {
  if (!req.user) {
    throw ApiError.unauthorized();
  }

  const count = await sessionService.revokeAllUserSessions(req.user.id, req.sessionId);

  // Log security event
  void securityLogService.logEvent({
    eventType: 'session_revoked',
    userId: req.user.id,
    sessionId: req.sessionId,
    ipAddress: getClientIp(req),
    userAgent: req.headers['user-agent'],
    success: true,
    details: { revokedCount: count, exceptCurrent: true },
  });

  res.json({
    success: true,
    data: { count },
    message: `${count} session(s) revoked`,
  });
});

/**
 * Helper to create initial admin user if none exists
 */
export async function ensureAdminUser(
  username: string = 'admin',
  password: string = 'admin',
  email: string = 'admin@localhost'
): Promise<void> {
  const db = getDatabase();

  const [existingAdmin] = await db
    .select()
    .from(users)
    .where(eq(users.role, 'admin'))
    .limit(1);

  if (existingAdmin) {
    if (existingAdmin.passwordHash && (await bcrypt.compare('admin', existingAdmin.passwordHash))) {
      warnDefaultAdminPassword(existingAdmin.username);
    }
    return;
  }

  const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);

  await db.insert(users).values({
    id: uuidv4(),
    username,
    email,
    passwordHash,
    role: 'admin',
    createdAt: new Date(),
    updatedAt: new Date(),
  });

  if (password === 'admin') {
    warnDefaultAdminPassword(username);
  }
}

function warnDefaultAdminPassword(username: string): void {
  logger.warn(
    { username },
    'DEFAULT ADMIN PASSWORD IN USE — change it in the UI, or set AUTH_DEFAULT_ADMIN_PASSWORD before first startup'
  );
}
