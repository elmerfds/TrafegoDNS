/**
 * Provider credentials at rest: AES-256-GCM with a random 96-bit IV per value.
 *
 * Stored format: "enc:v1:" + base64(iv[12] | tag[16] | ciphertext).
 * The AES key is derived from the configured key material with HKDF-SHA256, so any
 * sufficiently long ENCRYPTION_KEY string works. Plaintext JSON written by earlier
 * versions is still read, and is re-encrypted by encryptStoredCredentials().
 */
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'crypto';
import { getConfig } from '../config/ConfigManager.js';

const PREFIX = 'enc:v1:';
const IV_LENGTH = 12;
const TAG_LENGTH = 16;

export class CredentialDecryptionError extends Error {
  constructor() {
    super(
      'Cannot decrypt provider credentials: the encryption key does not match. ' +
        'Restore DATA_DIR/.encryption-key or the ENCRYPTION_KEY used when they were saved.'
    );
    this.name = 'CredentialDecryptionError';
  }
}

const derivedKeys = new Map<string, Buffer>();
function deriveKey(material: string): Buffer {
  let key = derivedKeys.get(material);
  if (!key) {
    key = Buffer.from(hkdfSync('sha256', material, 'trafegodns', 'provider-credentials:v1', 32));
    derivedKeys.set(material, key);
  }
  return key;
}

export function isEncrypted(stored: string): boolean {
  return stored.startsWith(PREFIX);
}

/** Encrypt a credentials object for storage */
export function encryptCredentials(credentials: Record<string, unknown>): string {
  const key = deriveKey(getConfig().encryptionKeys.primary);
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(credentials), 'utf8'), cipher.final()]);
  return PREFIX + Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64');
}

function decryptWith(material: string, payload: Buffer): string {
  const iv = payload.subarray(0, IV_LENGTH);
  const tag = payload.subarray(IV_LENGTH, IV_LENGTH + TAG_LENGTH);
  const ciphertext = payload.subarray(IV_LENGTH + TAG_LENGTH);
  const decipher = createDecipheriv('aes-256-gcm', deriveKey(material), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

/**
 * Decrypt stored credentials. Also returns whether the value should be rewritten
 * (legacy plaintext, or encrypted with a fallback key).
 */
export function decryptCredentialsWithStatus(stored: string): { credentials: Record<string, string>; needsReencrypt: boolean } {
  if (!isEncrypted(stored)) {
    return { credentials: JSON.parse(stored) as Record<string, string>, needsReencrypt: true };
  }
  const payload = Buffer.from(stored.slice(PREFIX.length), 'base64');
  if (payload.length < IV_LENGTH + TAG_LENGTH) throw new CredentialDecryptionError();
  const { primary, fallbacks } = getConfig().encryptionKeys;
  for (const [i, material] of [primary, ...fallbacks].entries()) {
    try {
      return { credentials: JSON.parse(decryptWith(material, payload)) as Record<string, string>, needsReencrypt: i > 0 };
    } catch {
      // wrong key (auth tag mismatch): try the next one
    }
  }
  throw new CredentialDecryptionError();
}

/** Decrypt stored credentials (accepts legacy plaintext JSON) */
export function decryptCredentials(stored: string): Record<string, string> {
  return decryptCredentialsWithStatus(stored).credentials;
}
