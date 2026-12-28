import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, existsSync, statSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetConfig } from '../../../src/config/ConfigManager.js';
import {
  encryptCredentials,
  decryptCredentials,
  decryptCredentialsWithStatus,
  isEncrypted,
  CredentialDecryptionError,
} from '../../../src/utils/credentialCrypto.js';

const KEY_A = 'a'.repeat(32) + '-test-key-material-A';
const KEY_B = 'b'.repeat(32) + '-test-key-material-B';
let dataDir: string;

function useKey(key: string | undefined) {
  if (key === undefined) delete process.env.ENCRYPTION_KEY;
  else process.env.ENCRYPTION_KEY = key;
  resetConfig();
}

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'trafego-crypto-'));
  Object.assign(process.env, { NODE_ENV: 'test', LOG_LEVEL: 'error', DATA_DIR: dataDir, JWT_SECRET: 'x'.repeat(64) });
  useKey(KEY_A);
});
afterEach(() => {
  rmSync(dataDir, { recursive: true, force: true });
  useKey(undefined);
});

const creds = { apiToken: 'example-token-value', zone: 'example.com' };

describe('credential encryption', () => {
  it('round-trips and never stores the secret in clear', () => {
    const stored = encryptCredentials(creds);
    expect(isEncrypted(stored)).toBe(true);
    expect(stored).not.toContain('example-token-value');
    expect(decryptCredentials(stored)).toEqual(creds);
  });

  it('uses a fresh IV for every value', () => {
    expect(encryptCredentials(creds)).not.toBe(encryptCredentials(creds));
  });

  it('reads legacy plaintext JSON and flags it for re-encryption', () => {
    const r = decryptCredentialsWithStatus(JSON.stringify(creds));
    expect(r).toEqual({ credentials: creds, needsReencrypt: true });
  });

  it('fails closed with the wrong key', () => {
    const stored = encryptCredentials(creds);
    useKey(KEY_B);
    expect(() => decryptCredentials(stored)).toThrow(CredentialDecryptionError);
  });

  it('detects tampering', () => {
    const stored = encryptCredentials(creds);
    const raw = Buffer.from(stored.slice('enc:v1:'.length), 'base64');
    raw[raw.length - 1] ^= 1;
    expect(() => decryptCredentials('enc:v1:' + raw.toString('base64'))).toThrow(CredentialDecryptionError);
  });

  it('without ENCRYPTION_KEY, persists a 0600 key file and reuses it across restarts', () => {
    useKey(undefined);
    const stored = encryptCredentials(creds);
    const keyFile = join(dataDir, '.encryption-key');
    expect(existsSync(keyFile)).toBe(true);
    expect(statSync(keyFile).mode & 0o777).toBe(0o600);
    const before = readFileSync(keyFile, 'utf-8');
    resetConfig(); // simulated restart
    expect(decryptCredentials(stored)).toEqual(creds);
    expect(readFileSync(keyFile, 'utf-8')).toBe(before);
  });

  it('after ENCRYPTION_KEY is set, still reads rows from the key file and flags them for re-encryption', () => {
    useKey(undefined);
    const stored = encryptCredentials(creds);
    useKey(KEY_B);
    expect(decryptCredentialsWithStatus(stored)).toEqual({ credentials: creds, needsReencrypt: true });
    const rewritten = encryptCredentials(creds);
    expect(decryptCredentialsWithStatus(rewritten).needsReencrypt).toBe(false);
  });
});
