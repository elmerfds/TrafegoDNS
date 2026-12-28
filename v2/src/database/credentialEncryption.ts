/**
 * One-time (idempotent) pass at startup: encrypt provider credentials still stored
 * as plaintext JSON by earlier versions, and re-encrypt rows that only a fallback
 * key can read (after ENCRYPTION_KEY was set or changed).
 */
import { eq } from 'drizzle-orm';
import { getDatabase } from './connection.js';
import { providers } from './schema/index.js';
import { decryptCredentialsWithStatus, encryptCredentials } from '../utils/credentialCrypto.js';
import { logger } from '../core/Logger.js';

export async function encryptStoredCredentials(): Promise<{ encrypted: number; failed: number }> {
  const db = getDatabase();
  const rows = await db.select({ id: providers.id, credentials: providers.credentials }).from(providers);
  let encrypted = 0;
  let failed = 0;

  for (const row of rows) {
    try {
      const { credentials, needsReencrypt } = decryptCredentialsWithStatus(row.credentials);
      if (!needsReencrypt) continue;
      await db
        .update(providers)
        .set({ credentials: encryptCredentials(credentials), updatedAt: new Date() })
        .where(eq(providers.id, row.id));
      encrypted++;
    } catch (error) {
      failed++;
      logger.error(
        { providerId: row.id, error: error instanceof Error ? error.message : String(error) },
        'Could not read provider credentials; the provider will not load until the right key is restored'
      );
    }
  }

  if (encrypted > 0) logger.info({ count: encrypted }, 'Encrypted provider credentials at rest');
  return { encrypted, failed };
}
