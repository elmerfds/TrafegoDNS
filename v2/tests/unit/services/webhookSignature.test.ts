import { describe, it, expect, vi } from 'vitest';
import { createHmac } from 'node:crypto';

const sent: Array<{ headers: Record<string, string>; body: string }> = [];
vi.mock('../../../src/utils/safeHttp.js', () => ({
  safePost: vi.fn(async (_url: string, headers: Record<string, string>, body: string) => {
    sent.push({ headers, body });
    return { status: 200, body: 'ok' };
  }),
}));

const { WebhookService } = await import('../../../src/services/WebhookService.js');

describe('webhook signatures', () => {
  it('signs the body (legacy) and timestamp.body (v2)', async () => {
    const svc = new WebhookService();
    const secret = 'example-webhook-secret-123';
    const payload = { id: 'evt-1', event: 'dns.record.created', timestamp: new Date().toISOString(), data: {} };
    const deliver = (svc as unknown as { attemptDelivery: (w: unknown, p: unknown) => Promise<unknown> }).attemptDelivery.bind(svc);
    await deliver({ id: 'w1', url: 'https://hooks.example.com/x', secret }, payload);

    const { headers, body } = sent[0]!;
    const hmac = (data: string) => createHmac('sha256', secret).update(data).digest('hex');
    expect(headers['X-Webhook-Signature']).toBe(`sha256=${hmac(body)}`);
    const ts = headers['X-Webhook-Timestamp']!;
    expect(Math.abs(Number(ts) - Date.now() / 1000)).toBeLessThan(5);
    expect(headers['X-Webhook-Signature-V2']).toBe(`t=${ts},sha256=${hmac(`${ts}.${body}`)}`);
  });
});
