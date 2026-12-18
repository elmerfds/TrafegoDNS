/** Pure helpers for the Webhooks screen: event wording, delivery states, sentences. */
import type { Webhook, WebhookDelivery, WebhookEventType } from '../api/webhooks';

export type Kind = 'ok' | 'att' | 'bad' | 'tun' | 'off';

/** Every event a webhook can subscribe to: the label in the picker and the phrase in "tells it when". */
export const EVENTS: ReadonlyArray<{ value: WebhookEventType; label: string; when: string }> = [
  { value: 'dns.record.created', label: 'A record is created', when: 'a record is created' },
  { value: 'dns.record.updated', label: 'A record changes', when: 'a record changes' },
  { value: 'dns.record.deleted', label: 'A record is removed', when: 'a record is removed' },
  { value: 'dns.record.orphaned', label: 'A name’s router goes away', when: 'a name’s router goes away' },
  { value: 'tunnel.created', label: 'A tunnel is created', when: 'a tunnel is created' },
  { value: 'tunnel.deployed', label: 'Tunnel routes are pushed', when: 'tunnel routes are pushed' },
  { value: 'system.sync.completed', label: 'A sync finishes', when: 'a sync finishes' },
  { value: 'system.error', label: 'Something fails', when: 'something fails' },
  { value: 'hostname.decision_changed', label: 'A name’s decision changes', when: 'a name’s decision changes' },
  { value: 'hostname.excluded', label: 'A name is excluded', when: 'a name is excluded' },
];

const WHEN = new Map<string, string>(EVENTS.map((e) => [e.value, e.when]));

/** Phrase for one event name, e.g. "a record is created"; unknown events fall back to the raw name. */
export function eventPhrase(event: string): string {
  if (event === 'test') return 'you sent a test';
  return WHEN.get(event) ?? event;
}

/** "A record is created, a record changes or something fails." */
export function whenSentence(events: readonly string[]): string {
  if (events.length === 0) return 'Nothing yet. Pick at least one event.';
  const parts = events.map(eventPhrase);
  const text = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} or ${parts[parts.length - 1]}` : parts[0]!;
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
}

export interface DeliveryView {
  id: string;
  kind: Kind;
  result: string;
  say: string;
  explain: string;
  code: string;
  tries: string;
  body: string;
  at: Date;
  event: string;
}

function tryWord(n: number): string {
  return n === 1 ? '1 try' : `${n} tries`;
}

/** Work out what happened to one delivery from the fields the API stores. */
export function describeDelivery(d: WebhookDelivery, hookName: string, now: Date = new Date()): DeliveryView {
  const at = new Date(d.createdAt);
  const phrase = eventPhrase(d.event);
  const say = d.event === 'test' ? `Sent a test message to ${hookName}` : `Told ${hookName} that ${phrase}`;
  const code = d.statusCode != null ? String(d.statusCode) : 'No answer';
  const body = JSON.stringify(d.payload, null, 2);
  const retryAt = d.nextRetryAt ? new Date(d.nextRetryAt) : null;
  let kind: Kind;
  let result: string;
  let explain: string;
  if (d.deliveredAt) {
    kind = 'ok';
    result = 'Answered';
    explain = `${hookName} answered with ${code}${d.attempts > 1 ? ` after ${tryWord(d.attempts)}` : ''}.`;
  } else if (retryAt && retryAt.getTime() > 0) {
    kind = 'att';
    result = 'Retrying';
    const reason = d.response ? ` It said: ${d.response.slice(0, 200)}` : '';
    explain = `${hookName} did not accept this message${d.statusCode != null ? ` (answer ${d.statusCode})` : ''}.${reason} TrafegoDNS tries again ${retryAt.getTime() <= now.getTime() ? 'shortly' : 'soon'}.`;
  } else if (d.attempts === 0) {
    kind = 'att';
    result = 'Sending';
    explain = 'The message is being sent now.';
  } else {
    kind = 'bad';
    result = `Failed after ${tryWord(d.attempts)}`;
    const reason = d.response ? ` It said: ${d.response.slice(0, 200)}` : '';
    explain = `${hookName} did not accept this message${d.statusCode != null ? ` (answer ${d.statusCode})` : ''}.${reason} TrafegoDNS stopped trying, so this message was not delivered.`;
  }
  return { id: d.id, kind, result, say, explain, code, tries: tryWord(d.attempts), body, at, event: d.event };
}

/** Last message summary for the list. */
export function lastMessage(views: readonly DeliveryView[], hook: Pick<Webhook, 'enabled'>): { kind: Kind; text: string } {
  const latest = views[0];
  if (!hook.enabled) return { kind: 'off', text: 'Off' };
  if (!latest) return { kind: 'off', text: 'Nothing sent yet' };
  if (latest.kind === 'att') return { kind: 'att', text: latest.result };
  if (latest.kind === 'bad') return { kind: 'bad', text: 'Failed' };
  return { kind: 'ok', text: 'Answered' };
}

/** One-line summary above the message list. */
export function summarize(views: readonly DeliveryView[], total: number | null): string {
  if (views.length === 0) return 'No messages yet.';
  const failed = views.filter((v) => v.kind === 'bad').length;
  const retrying = views.filter((v) => v.kind === 'att').length;
  const shown = total != null && total > views.length ? `Latest ${views.length} of ${total} messages` : `${views.length} ${views.length === 1 ? 'message' : 'messages'}`;
  const bits = [failed ? `${failed} failed` : '', retrying ? `${retrying} still being sent or retried` : ''].filter(Boolean);
  return bits.length ? `${shown}. ${bits.join(', ')}.` : `${shown}, all answered.`;
}

/** Validate the add/edit form. Returns messages keyed by field. */
export function validateWebhook(f: { name: string; url: string; events: readonly string[] }): Partial<Record<'name' | 'url' | 'events', string>> {
  const e: Partial<Record<'name' | 'url' | 'events', string>> = {};
  if (!f.name.trim()) e.name = 'Give the webhook a name so you can tell it apart.';
  const u = f.url.trim();
  if (!u) e.url = 'Enter the address to send messages to.';
  else {
    try {
      const p = new URL(u);
      if (p.protocol !== 'http:' && p.protocol !== 'https:') e.url = 'The address must start with http:// or https://.';
    } catch {
      e.url = 'That doesn’t look like an address. Try https://example.com/hook.';
    }
  }
  if (f.events.length === 0) e.events = 'Pick at least one event, or the webhook never fires.';
  return e;
}
