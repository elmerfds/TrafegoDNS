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
      "decision": "publish",                  // publish | excluded | self_reference | hands_off
      "pattern": "…",                         // only when decision is excluded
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
    "preservedBy": null,                      // preserved-hostname pattern, or null
    "override": { "id": "…", "hostname": "grafana.example.com" }  // or null
  },
  "cleanup": { "enabled": true, "gracePeriodMinutes": 15 },
  "warnings": ["Excluded, but a record still exists at cloudflare. …"]
}
```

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
| `error` | processing failed; `reason` holds the error |
| `not_seen` | not in the last sync (may still have records under `otherRecords`) |

#### Routing

`label_providers` (`dns.providers=`), `label_provider_id` (`dns.provider.id=`),
`label_provider` (`dns.provider=`), `zone` (most specific zone only), `zone_all` (every
matching zone, `DNS_MULTI_PROVIDER_SAME_ZONE=true`), `fallback` (default provider,
`auto-with-fallback`), `default_only`, `none`.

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
| POST | `/excluded-hostnames` | write | `{ pattern, note? }` | 201 `ExclusionRule`; 409 if the pattern is already listed; 400 if invalid |
| PUT | `/excluded-hostnames/:id` | write | `{ pattern?, note? }` (note may be null) | `ExclusionRule` |
| DELETE | `/excluded-hostnames/:id` | write | | the removed `ExclusionRule` |

`unmigratedPatterns` lists entries of the old `excluded_hostnames` setting that were not valid
patterns, so were not moved to the list on upgrade. They are kept until dismissed; add a
corrected entry first if one was meant.

Every write is in the audit log with resource type `excluded_hostname`, and updates record
the before and after values, so a client can undo its own change by restoring them.
