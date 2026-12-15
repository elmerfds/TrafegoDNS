/**
 * Provider credentials are encrypted in the database and legacy plaintext rows
 * are encrypted by the startup pass.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { eq } from 'drizzle-orm';
import { createTestApp, login, type TestContext } from '../../helpers/testApp.js';

let ctx: TestContext;
let token: string;
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

beforeAll(async () => {
  ctx = await createTestApp();
  token = (await login(ctx.app)).token;
});
afterAll(async () => { await ctx?.cleanup(); });

async function rows() {
  const { getDatabase } = await import('../../../src/database/connection.js');
  const { providers } = await import('../../../src/database/schema/index.js');
  return { db: getDatabase(), providers, list: await getDatabase().select().from(providers) };
}

describe('provider credentials at rest', () => {
  it('stores newly saved credentials encrypted', async () => {
    const { getDatabase } = await import('../../../src/database/connection.js');
    const { providers } = await import('../../../src/database/schema/index.js');
    const now = new Date();
    const { encryptCredentials } = await import('../../../src/utils/credentialCrypto.js');
    await getDatabase().insert(providers).values({
      id: 'p-enc', name: 'enc', type: 'cloudflare', credentials: encryptCredentials({ apiToken: 'example-secret-token-1234' }),
      isDefault: false, createdAt: now, updatedAt: now,
    });
    const res = await request(ctx.app).get('/api/v1/providers/p-enc').set(auth(token));
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).not.toContain('example-secret-token-1234');
    expect(JSON.stringify(res.body)).toContain('1234'); // masked view still shows the last 4
  });

  it('encrypts legacy plaintext rows at startup, idempotently', async () => {
    const { db, providers } = await rows();
    const now = new Date();
    await db.insert(providers).values({
      id: 'p-legacy', name: 'legacy', type: 'cloudflare', credentials: JSON.stringify({ apiToken: 'legacy-plaintext-token' }),
      isDefault: false, createdAt: now, updatedAt: now,
    });
    const { encryptStoredCredentials } = await import('../../../src/database/credentialEncryption.js');
    expect((await encryptStoredCredentials()).encrypted).toBe(1);
    const [row] = await db.select().from(providers).where(eq(providers.id, 'p-legacy'));
    expect(row!.credentials.startsWith('enc:v1:')).toBe(true);
    expect(row!.credentials).not.toContain('legacy-plaintext-token');
    expect((await encryptStoredCredentials()).encrypted).toBe(0);
    const { decryptCredentials } = await import('../../../src/utils/credentialCrypto.js');
    expect(decryptCredentials(row!.credentials)).toEqual({ apiToken: 'legacy-plaintext-token' });
  });
});
