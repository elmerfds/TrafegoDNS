# Integration API

Endpoints and payloads for tools that integrate with TrafegoDNS, such as an ingress manager that
reads what TrafegoDNS published and writes policy (exclusions, overrides, preserved names).
All paths are under `/api/v1`, authenticated with a session or an `X-API-Key` header, and return
`{ "success": true, "data": ..., "meta"?: ... }`.

Enum values listed here are stable: new values may be added, existing ones are never renamed.

## Hostnames

TrafegoDNS records a decision for every hostname it sees during each sync. These endpoints read
that record (from the most recent sync) together with the records TrafegoDNS has on file.
The two GET endpoints never trigger a sync. Call `POST /hostnames/refresh` first if you need
fresh data. (`POST /dns/records/sync` only re-applies provider defaults to existing records and
does not update these decisions.)

### `GET /hostnames/:hostname/explain`

Permission: `read`. `:hostname` is a DNS name (case and a trailing dot are ignored). A short name
as Traefik reported it, or the FQDN at a provider, both work. Returns 400 for wildcards or
invalid names. A name the last sync did not see returns 200 with `decision: "not_seen"`.

```jsonc
{
  "hostname": "grafana.example.com",
  "lastSyncAt": "2026-12-15T18:00:00.000Z",   // null before the first sync
  "seen": true,                               // seen in the last sync
  "decision": "published",                    // see Decisions
  "reason": "Published to every provider listed under targets with decision \"publish\".",
  "pattern": "*.home.example.com",            // only when decision is excluded
  "routing": { "via": "zone_all" },           // see Routing
  "origins": [{ "kind": "traefik", "router": "grafana@docker" }],  // kind: traefik | container
  "labels": { "dns.proxied": "false" },       // container labels with the dns. prefix
  "tunnel": { "name": "home", "service": "http://traefik:80" },     // only when tunnel-routed
  "targets": [
    {
      "provider": { "id": "…", "name": "cloudflare", "type": "cloudflare", "zone": "example.com", "enabled": true },
      "fqdn": "grafana.example.com",
      "decision": "publish",                  // publish | excluded | self_reference | hands_off | not_allowed
      "pattern": "…",                         // only when decision is excluded or not_allowed
      "expected": { "type": "CNAME", "content": "example.com", "ttl": 1, "proxied": true },  // null if not computed
      "outcome": "unchanged",                 // created | updated | unchanged | failed | pending | null
      "error": "…",                           // only when outcome is failed
      "state": "in_sync",                     // in_sync | drift | missing | not_applicable
      "differences": ["content"],             // only when state is drift: type | content | ttl | proxied
      "record": Record | null                 // the record on file at this provider
    }
  ],
  "otherRecords": [ Record & { "provider": Provider } ],  // on file, but no target accounts for them
  "policy": {
    "excludedBy": "*.home.example.com",       // pattern, or null (evaluated now, seen or not)
    "onlyTo": { "patterns": ["*.home.example.com"], "providers": [Provider] },  // or null
    "excludedFrom": [{ "pattern": "app.example.com", "provider": Provider }],
    "preservedBy": null,                      // preserved-hostname pattern, or null
    "override": { "id": "…", "hostname": "grafana.example.com" }  // or null
  },
  "cleanup": { "enabled": true, "gracePeriodMinutes": 15, "removeForbidden": false },
  "tunnelRemoval": [                          // pending removal of tunnel routes for this name
    { "hostname": "app.example.com", "pattern": "*.example.com", "since": "…", "removeAt": "…" }
  ],
  "removedByRule": [                          // removed because a rule forbade the provider (latest per provider and type)
    { "provider": Provider, "fqdn": "nas.example.com", "type": "A", "pattern": "nas.example.com",
      "removedAt": "…", "message": "Removed from cloudflare at … because of rule nas.example.com." }
  ],
  "warnings": ["Excluded, but a record still exists at cloudflare. …"]
}
```

### `GET /hostnames/:hostname/public`

Permission: `read`. What public DNS answers for the name right now, compared with the records
TrafegoDNS wants (the `publish` targets of `explain`).

- **Public providers only.** Only targets at providers that are public, authoritative DNS are
  compared. By type: `cloudflare`, `digitalocean` and `route53` are public; `technitium`,
  `pihole`, `adguard` and `rfc2136` are internal. Set `publicDns` on a provider
  (`PUT /providers/:id`, `true`, `false`, or `null` for the default) to override. Targets at
  internal providers get `not_applicable`, so a split-horizon name (public at Cloudflare,
  private at Technitium) comes out `matches`.
- **Internal names stay private.** A name with no publish target at a public provider is never
  sent to a public resolver; the answer is `not_applicable` with no lookups made.
- **DNS over HTTPS.** By default TrafegoDNS asks `https://cloudflare-dns.com/dns-query` and
  `https://dns.google/resolve` over HTTPS (JSON format), so a router or Pi-hole that intercepts
  port 53 cannot change the answer. `PUBLIC_DNS_TRANSPORT=udp` switches to plain DNS, with IP
  addresses in `PUBLIC_DNS_RESOLVERS` (default `1.1.1.1,8.8.8.8`). With DoH,
  `PUBLIC_DNS_RESOLVERS` takes `https://` URLs. At most 4 are used.
- Each record type is judged on its own lookup, so a failing TXT lookup cannot hide a good A
  answer. A DoH answer that is malformed, larger than 64 KB or redirected counts as a failed
  lookup for that resolver.
- Results are cached for 30 seconds per name, wanted records and provider public flags.
  Concurrent requests share one lookup. A sync that creates, updates or deletes a record for
  the name clears its entry, and a lookup already running at that moment is not cached.
  Changing a provider's `publicDns` clears the whole cache.

Only names TrafegoDNS knows are checked: a name with no trace and no record on file returns 404,
so this is not an open lookup service. Returns 400 for wildcards or invalid names, and 503
`PUBLIC_CHECK_DISABLED` when `PUBLIC_DNS_RESOLVERS=off`.

```jsonc
{
  "hostname": "photos.example.com",
  "checkedAt": "2026-12-15T18:00:08.000Z",
  "transport": "doh",                         // doh | udp
  "resolvers": ["https://cloudflare-dns.com/dns-query", "https://dns.google/resolve"],  // [] when none were asked
  "verdict": "differs",                       // the worst verdict among public targets, or not_applicable
  "reason": "TrafegoDNS wants CNAME home.example.com at cloudflare, but public DNS answers A 203.0.113.24. …",
  "comparisons": [
    {
      "provider": Provider,                   // includes "public": true | false
      "fqdn": "photos.example.com",
      "wanted": { "type": "CNAME", "content": "home.example.com", "proxied": false },
      "verdict": "differs",
      "differences": ["type"],                // type | content, only when verdict is differs
      "answered": ["A 203.0.113.24"],
      "perResolver": [{ "resolver": "https://cloudflare-dns.com/dns-query", "verdict": "differs", "answered": ["A 203.0.113.24"] }],
      "reason": "…"                           // a plain sentence for people
    }
  ]
}
```

Verdicts:

| Verdict | Meaning |
|---|---|
| `matches` | Public DNS answers with what TrafegoDNS wants |
| `differs` | Public DNS answers with something else: changed at the provider, or a change not spread yet |
| `not_found` | Public DNS has no answer, though a public provider should have the record |
| `proxied` | The record is proxied, so the answer is the provider's own addresses and only its presence is checked |
| `cannot_check` | A CNAME flattened at the zone apex, or a record type that is not compared (A, AAAA, CNAME and TXT are) |
| `mixed` | The resolvers disagree, usually while a change spreads |
| `unknown` | No resolver answered in time for the types that matter |
| `not_applicable` | Not public DNS: a target at an internal provider, or a name not published to any public provider |

`Record`:

```jsonc
{
  "id": "…", "type": "A", "content": "192.0.2.1", "ttl": 1, "proxied": false,
  "managed": true,
  "source": "traefik",            // traefik | direct | api | managed | discovered
  "ownership": "created",         // created | adopted | released | null
  "lastSyncedAt": "…",            // or null
  "orphan": {                     // null unless the name disappeared
    "orphanedAt": "…",
    "actAt": "…",                 // orphanedAt + grace period; null when cleanup is off
    "action": "delete"            // delete | release (adopted records are handed back, not deleted)
  },
  "removal": {                    // null unless removal is pending because a rule forbids this provider
    "pattern": "nas.example.com", // the rule
    "since": "…",                 // first seen forbidden
    "removeAt": "…",              // since + grace period
    "keptBecause": null           // or why it is kept for now (no record yet at an allowed provider)
  }
}
```

#### Decisions

| decision | meaning |
|---|---|
| `published` | at least one provider got (or kept) a record |
| `excluded` | matched an excluded-hostname pattern; never created, updated or deleted |
| `skip_label` | the container has `dns.skip=true` |
| `not_managed` | `DNS_DEFAULT_MANAGE=false` and no `dns.manage=true` label |
| `no_provider` | no enabled provider's zone matches, and no fallback applies |
| `tunnel` | routed through a Cloudflare tunnel instead of a DNS record |
| `tunnel_failed` | tunnel routing failed this sync; existing records are kept |
| `hands_off` | every target record was released by a user or created through the API |
| `skipped` | every target was skipped; see each target's decision |
| `no_allowed_provider` | provider rules leave no provider (onlyTo target unavailable, every routed provider excluded, or a tunnel-routed name kept off the tunnel's provider); TrafegoDNS writes no record. A record written before the rule is left as it is (or removed after the grace period with `remove_forbidden_records` on), and `reason` and `warnings` say so |
| `error` | processing failed; `reason` holds the error |
| `not_seen` | not in the last sync (may still have records under `otherRecords`) |

#### Routing

`label_providers` (`dns.providers=`), `label_provider_id` (`dns.provider.id=`),
`label_provider` (`dns.provider=`), `zone` (most specific zone only), `zone_all` (every
matching zone, `DNS_MULTI_PROVIDER_SAME_ZONE=true`), `fallback` (default provider,
`auto-with-fallback`), `default_only`, `rule_only_to` (an onlyTo rule chose the providers;
labels and zones ignored), `none`.

### `GET /hostnames`

Permission: `read`. Every hostname from the last sync plus every name with a record on file
that the sync did not account for, each in the explain shape above, sorted by hostname.

Query: `decision` (comma-separated decisions), `search` (substring of the hostname),
`warnings=true` (only names with warnings).

```jsonc
{ "success": true, "data": [Explanation, …], "meta": { "total": 42, "lastSyncAt": "…" } }
```

### `POST /hostnames/refresh`

Permission: `write`. Polls every running monitor (Traefik, and Docker in direct mode) now and
waits until the syncs they trigger have finished, so the next explain or list call reflects the current routers. Returns
503 if no monitor is running.

```jsonc
{ "success": true, "data": { "lastSyncAt": "2026-01-01T00:00:00.000Z", "refreshed": true } }
```

`refreshed` is false when the poll produced no new sync (for example, Traefik could not be
reached); the data is then still from `lastSyncAt`.

## Excluded hostnames

Names TrafegoDNS never creates, updates or deletes, from any source. Matching is
case-insensitive and ignores a trailing dot. A pattern is an exact name (`grafana.example.com`)
or a leading wildcard (`*.home.example.com`: any depth below, not `home.example.com` itself).
Changes apply at the next sync; call `POST /hostnames/refresh` and then the explain endpoint to
confirm one took effect.

Excluding a name freezes a record that already exists: TrafegoDNS stops updating it and never
deletes it. The explain endpoint warns about that case.

`ExclusionRule`:

```jsonc
{
  "id": "…",                      // null for EXCLUDED_HOSTNAMES patterns
  "pattern": "*.home.example.com",
  "onlyTo": ["<provider id>"],    // or null: publish only to these (see Provider rules)
  "excludeFrom": null,            // or provider ids: never publish to these
  "note": "local only",           // or null
  "createdBy": "api-key:gatehouse", // "api-key:<key name>", a username, "migration", or null
  "source": "list",               // list (editable) | env (EXCLUDED_HOSTNAMES, read-only)
  "createdAt": "…", "updatedAt": "…"  // null for env
}
```

| method | path | permission | body | result |
|---|---|---|---|---|
| GET | `/excluded-hostnames` | read | | `ExclusionRule[]`, `meta: { total, invalidEnvPatterns: string[], unmigratedPatterns: string[] }` |
| DELETE | `/excluded-hostnames/unmigrated` | write | | `{ cleared: string[] }`: dismiss `unmigratedPatterns` |
| GET | `/excluded-hostnames/:id` | read | | `ExclusionRule` |
| POST | `/excluded-hostnames` | write | `{ pattern, note?, onlyTo?, excludeFrom? }` | 201 `ExclusionRule`; 409 if the pattern is already listed; 400 if invalid |
| PUT | `/excluded-hostnames/:id` | write | `{ pattern?, note?, onlyTo?, excludeFrom? }` (note and lists may be null) | `ExclusionRule` |
| DELETE | `/excluded-hostnames/:id` | write | | the removed `ExclusionRule` |

`unmigratedPatterns` lists entries of the old `excluded_hostnames` setting that were not valid
patterns, so were not moved to the list on upgrade. They are kept until dismissed; add a
corrected entry first if one was meant.

Every write is in the audit log with resource type `excluded_hostname`, and updates record
the before and after values, so a client can undo its own change by restoring them.

### Provider rules

An entry with `onlyTo` or `excludeFrom` limits providers instead of excluding the name
everywhere. Lists take provider ids or names (resolved to ids when saved; unknown ones are a
400). An entry has at most one of the two; setting one on update clears the other, and `[]` or
`null` clears it.

- **`onlyTo`**: matching names go only to these providers, ignoring routing labels, zone
  routing and fallback. A listed provider is used only if it is enabled and its zone holds the
  name. **Fails closed:** if none is available, the name is published nowhere
  (`decision: "no_allowed_provider"`, with a warning naming the unavailable provider). When
  several onlyTo entries match, only providers in all of them are allowed.
- **`excludeFrom`**: matching names are never published to these providers; routing is
  otherwise normal.

**Tunnels.** A Cloudflare tunnel writes its CNAME at the tunnel's own provider, so both lists
apply to it, matched against the name in that provider's zone (a short name like `nas` is
checked as `nas.<zone>`). A tunnel-routed name the rules keep off the tunnel's provider is
published nowhere (`no_allowed_provider`): it never falls back to a direct A/CNAME, which would
point at the origin instead of the tunnel. With `onlyTo` naming the tunnel's provider, the
tunnel is used as normal.

A record that already exists at a provider a rule forbids is left alone by default: not
updated, not deleted, not marked orphaned. That includes tunnel ingress rules and their CNAMEs.
The explain endpoint warns about it, and its `reason` says the name still resolves there.

**Removing forbidden records (optional).** With the `remove_forbidden_records` setting on
(environment `REMOVE_FORBIDDEN_RECORDS=true`, default off), TrafegoDNS removes such a record
after the cleanup grace period (`cleanup_grace_period`, default 15 minutes), counted from the
sync that first saw it forbidden. Every check below must hold; when one does not, the record is
kept, so a mistake can keep a record but never delete one it should not:

- **Its own records only.** Records TrafegoDNS created from a monitor (source `traefik` or
  `direct`, ownership `created` or unset), and tunnel routes it created from labels. Never
  adopted, released or hand-made records (API, UI, managed hostnames), manual tunnel routes,
  preserved hostnames or globally excluded names.
- **Valid rules only.** A rule whose stored provider list cannot be read still publishes
  nowhere (fail closed) but never causes a removal, and while one matches a name nothing is
  removed for that name. Explain warns about it.
- **Never the last record.** The name must be published, with a successful write in the last
  sync, at another provider the rules allow and that is loaded. Otherwise the record is kept,
  its mark is held, and explain says why (`record.removal.keptBecause`). A tunnel-routed name
  kept off the tunnel's provider is published nowhere else, so its route is kept.
- **Provider loaded.** No timer runs while the record's provider is not loaded. A mark made
  before it was unloaded is dropped and starts again (with a new event) when it is back.
- **Safety cap.** At most `remove_forbidden_max_per_sync` removals per sync (environment
  `REMOVE_FORBIDDEN_MAX_PER_SYNC`; 0, the default, means max(5, 10% of managed records)). When
  more are due, none are removed that sync, and one `system.error` webhook is sent
  (`source: "remove_forbidden_records"`), repeated only when the situation changes.
- **Edits restart the clock.** The mark is tied to the pattern and provider lists of every rule
  matching the name, so editing a rule restarts the grace period (with a new event). Removing
  the rule, or turning the setting off, clears the mark and nothing is deleted.

Tunnel routes: only the ingress entry with TrafegoDNS's hostname, path and service is removed.
The CNAME pointing at that tunnel's id is shared by every route for the name, so it is removed
only when no other entry for the name remains, in TrafegoDNS or in the tunnel's own config
(a manual `/admin` route, an entry added in the Cloudflare dashboard), and kept when the config
cannot be read.

Events: the first sync that marks a record sends `dns.record.orphaned` with
`reason: "forbidden_by_rule"`, `pattern` and `removeAt`; the removal sends `dns.record.deleted`
with the same reason and pattern (tunnel routes: `source.kind: "tunnel"`, the CNAME as record).
Removals are in the audit log. Explain shows a pending record removal as `record.removal`
(`pattern`, `since`, `removeAt`, `keptBecause`), a pending tunnel route removal under
`tunnelRemoval`, and a done one under `removedByRule` with a plain `message`.
`cleanup.removeForbidden` says whether the setting is on.

The setting is global; rules have no per-rule switch.

Manual tunnel routes (`POST /tunnels/:id/ingress`, `PUT /tunnels/:id/ingress/:hostname`,
`PUT /tunnels/:id/config`) follow the same rules: a route the rules keep off the tunnel's
provider is refused with 409 (`code: "BLOCKED_BY_PROVIDER_RULE"`, `details.pattern` naming the
rule).

Rule changes wait for a sync or force re-sync in progress to finish, so a rule never takes
effect halfway through one. A write can therefore take as long as the running sync (usually
seconds; longer if a provider is slow to answer); use a client timeout of a minute or more.

Example: keep `*.home.example.com` on local DNS only:

```http
POST /api/v1/excluded-hostnames
{ "pattern": "*.home.example.com", "onlyTo": ["dns29"], "note": "LAN only" }
```

## Preserved hostnames

`/preserved-hostnames` holds names orphan cleanup never deletes. Entries are compared in full
with record names: a full name (`app.example.com`), a pattern (`*.example.com` covers **every**
name under example.com, not one wildcard record), or the exact name a provider stores (Pi-hole
and AdGuard can keep relative names such as `nas`).

`POST` returns 400, with a message that says why, for entries that could never match: a bare
`*`, `@`, or a name without a dot, unless a record has exactly that name. It accepts but returns
a `warning` for a name that is outside every provider's zone and that no record has (for
example `app.home` with zone example.com). No warning is given while a provider has no fixed
zone.

Creating a record with `preserved: true` (`POST /dns/records`, `POST /dns/records/multi-create`)
stores the name exactly as the provider stored it (the full name; `@` becomes the zone name for
providers that store full names), never the name as typed. For a wildcard record nothing is
stored and the response `message` says so: a record made by hand is never changed or removed by
TrafegoDNS, and `*.zone` would protect the whole zone.

On start, once providers are loaded, TrafegoDNS cleans up entries without a dot stored before
this rule:
- an entry that a record has exactly (`nas` at Pi-hole) is left: it works;
- a bare `*` is deleted;
- otherwise, when `<entry>.<zone>` (the zone itself for `@`) is a record name in exactly one
  configured zone, the entry is rewritten to it, or deleted when that name is already preserved;
- anything else is left, and explain warns about it on the name it was probably meant for.
Zones come from every provider on file, enabled or disabled. A provider without a fixed zone
(Pi-hole or AdGuard without a domain) that has a record starting with the entry makes it
ambiguous. If an enabled provider failed to load, only a bare `*` is removed that start and the
rest waits for the next one. Names are only built from configured zones, never matched by
prefix, and a `*.zone` pattern is never added. Each change is in the audit log.

## API key scopes

Besides `*`, `read` and `write`, an API key can hold resource scopes. A key with only scopes
reaches exactly the endpoints below and nothing else: no provider admin, tunnels, record
create/update/delete, users, settings, audit or logs, preferences, key and session lists, or `/auth/me`.
`X:write` includes `X:read`. Keys are still capped by the owner's current role: a readonly
owner can grant only `:read` scopes, and demoting the owner disables write scopes at once.
Keys cannot create keys.

| scope | endpoints |
|---|---|
| `hostnames:read` | `GET /hostnames`, `GET /hostnames/:hostname/explain`, `GET /hostnames/:hostname/public` |
| `records:read` | `GET /dns/records`, `GET /dns/records/:id` |
| `providers:read` | `GET /providers` (id, name, type, enabled, zone, publicDns; no credentials or connection URLs) |
| `exclusions:read` / `exclusions:write` | `/excluded-hostnames` |
| `preserved:read` / `preserved:write` | `/preserved-hostnames` |
| `overrides:read` / `overrides:write` | `/overrides` |
| `webhooks:read` / `webhooks:write` | `/webhooks` |
| `sync:write` | `POST /dns/records/sync`, `POST /hostnames/refresh` |

A key for an ingress manager that writes policy and reads results:

```http
POST /api/v1/auth/api-keys          (signed-in session, not an API key)
{ "name": "gatehouse",
  "permissions": ["hostnames:read", "providers:read", "exclusions:write", "preserved:write",
                  "overrides:write", "webhooks:write", "sync:write"] }
```

Unknown permission strings are rejected with 400.

## Webhooks

Manage webhooks at `/webhooks` (scope `webhooks:write`). Each delivery is a `POST` with:

```jsonc
{ "id": "<delivery uuid>", "event": "hostname.excluded", "timestamp": "2026-12-15T18:00:00.000Z", "data": { … } }
```

Headers: `X-Webhook-ID`, `X-Webhook-Event`, and when the webhook has a secret:

- `X-Webhook-Timestamp`: Unix seconds at send time.
- `X-Webhook-Signature-V2`: `t=<timestamp>,sha256=<hex HMAC-SHA256 of "<timestamp>.<raw body>">`.
  Verify it and reject deliveries whose timestamp is outside your tolerance (for example 5
  minutes) to stop replays.
- `X-Webhook-Signature` (`sha256=<hex>`) and `X-Webhook-Signature-256` (`<hex>`): HMAC of the
  body alone, kept for older receivers.

Deliveries are retried up to 3 times. A Traefik reload can touch many names at once, so
debounce on your side or rely on `system.sync.completed`.

### Record events

`dns.record.created`, `dns.record.updated`, `dns.record.deleted`, `dns.record.orphaned`:

```jsonc
{
  "record": { "id": "…", "type": "CNAME", "name": "grafana.example.com", "content": "example.com" },  // id absent on updated
  "providerId": "…",
  "reason": "created",            // created | drift | config_changed (updated) | hostname_gone (orphaned) | orphan_cleanup (deleted)
                                   // | forbidden_by_rule (orphaned: removal pending; deleted: removed)
  "pattern": "nas.example.com",    // forbidden_by_rule only: the rule
  "removeAt": "…",                 // forbidden_by_rule on orphaned only
  "source": { "kind": "traefik", "router": "grafana@docker" },  // kind: traefik | container, or the
                                   // record's stored source (traefik, direct, api…) for orphaned/deleted
                                   // (tunnel for a tunnel route removed by forbidden_by_rule)
  "gracePeriodMinutes": 15         // orphaned only
}
```

`updated` fires when a sync rewrites a record. `reason` is `drift` when the record at the
provider was changed outside TrafegoDNS and has been put back, and `config_changed` when labels,
settings or an override changed what TrafegoDNS wants.

A key with `webhooks:write` can subscribe to every event, so its webhooks receive events for
every hostname and provider, not only the ones its other scopes cover.

### `system.sync.completed`

Once per provider per sync in which records were created or updated, or the set of failed
writes changed (not on polls where nothing changed, and not repeated while the same record keeps
failing):

```jsonc
{ "providerId": "…", "recordsProcessed": 40, "recordsCreated": 1, "recordsUpdated": 0, "recordsDeleted": 0,
  "errors": ["grafana.example.com (CNAME): <provider error>"] }
```

### Hostname events

Emitted from the decision trace (see Hostnames). Nothing is sent for the first sync after
TrafegoDNS starts, so a restart does not replay every name.

`hostname.decision_changed`: a name's decision differs from the previous sync. A name that
appears has `previous: "not_seen"`; one that disappears has `decision: "not_seen"`.

```jsonc
{
  "hostname": "nas.home.example.com",
  "previous": "published",
  "decision": "excluded",          // any decision from the Decisions table, or not_seen
  "reason": "Matches the excluded-hostname pattern *.home.example.com; …",
  "pattern": "*.home.example.com", // when excluded
  "targets": [{ "providerId": "…", "fqdn": "nas.home.example.com", "decision": "publish" }]
}
```

`hostname.excluded`: the same payload (with `pattern` always set), sent when a name newly
becomes excluded.
