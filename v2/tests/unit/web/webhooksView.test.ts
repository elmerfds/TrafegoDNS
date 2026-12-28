import { describe, it, expect } from 'vitest';
import { describeDelivery, lastMessage, summarize, validateWebhook, whenSentence } from '../../../web/src/next/webhooksView';
import type { WebhookDelivery } from '../../../web/src/api/webhooks';

const base: WebhookDelivery = { id: 'd1', webhookId: 'w', event: 'dns.record.created', payload: { event: 'dns.record.created' }, attempts: 1, createdAt: '2026-12-17T10:00:00Z' };

describe('whenSentence', () => {
  it('joins events in plain words', () => {
    expect(whenSentence(['dns.record.created'])).toBe('A record is created.');
    expect(whenSentence(['dns.record.created', 'dns.record.updated', 'system.error'])).toBe('A record is created, a record changes or something fails.');
  });
  it('handles none', () => expect(whenSentence([])).toMatch(/Pick at least one/));
});

describe('describeDelivery', () => {
  it('answered', () => {
    const v = describeDelivery({ ...base, deliveredAt: '2026-12-17T10:00:01Z', statusCode: 200 }, 'ntfy');
    expect(v.kind).toBe('ok');
    expect(v.say).toBe('Told ntfy that a record is created');
    expect(v.code).toBe('200');
  });
  it('retrying', () => {
    const v = describeDelivery({ ...base, statusCode: 502, nextRetryAt: '2026-12-17T10:00:10Z' }, 'ntfy', new Date('2026-12-17T10:00:00Z'));
    expect(v.kind).toBe('att');
    expect(v.result).toBe('Retrying');
  });
  it('failed for good', () => {
    const v = describeDelivery({ ...base, attempts: 3, statusCode: 502, response: 'bad gateway' }, 'ntfy');
    expect(v.kind).toBe('bad');
    expect(v.result).toBe('Failed after 3 tries');
    expect(v.explain).toContain('bad gateway');
  });
  it('test messages', () => {
    expect(describeDelivery({ ...base, event: 'test', deliveredAt: '2026-12-17T10:00:01Z' }, 'ntfy').say).toBe('Sent a test message to ntfy');
  });
});

describe('summaries', () => {
  it('last message follows state', () => {
    expect(lastMessage([], { enabled: false }).kind).toBe('off');
    expect(lastMessage([], { enabled: true }).text).toBe('Nothing sent yet');
    const bad = describeDelivery({ ...base, attempts: 3 }, 'x');
    expect(lastMessage([bad], { enabled: true }).kind).toBe('bad');
  });
  it('summarize counts', () => {
    const ok = describeDelivery({ ...base, deliveredAt: '2026-12-17T10:00:01Z' }, 'x');
    const bad = describeDelivery({ ...base, attempts: 3 }, 'x');
    expect(summarize([ok, ok], 2)).toBe('2 messages, all answered.');
    expect(summarize([ok, bad], 90)).toBe('Latest 2 of 90 messages. 1 failed.');
  });
});

describe('validateWebhook', () => {
  it('accepts good input', () => expect(validateWebhook({ name: 'a', url: 'https://example.com/h', events: ['system.error'] })).toEqual({}));
  it('flags problems', () => {
    const e = validateWebhook({ name: ' ', url: 'ftp://example.com', events: [] });
    expect(Object.keys(e).sort()).toEqual(['events', 'name', 'url']);
    expect(validateWebhook({ name: 'a', url: 'nope', events: ['x'] }).url).toBeTruthy();
  });
});
