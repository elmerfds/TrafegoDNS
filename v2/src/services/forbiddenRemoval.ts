/**
 * Optional removal of records that a provider rule now forbids.
 *
 * By default (remove_forbidden_records off) a record that already exists at a provider a rule
 * forbids stays live, and explain warns about it. With the setting on, TrafegoDNS removes such a
 * record after the cleanup grace period, but only when it created the record itself from a
 * monitor (Traefik or container labels): never adopted, released, hand-made (API, UI, managed
 * hostnames) or preserved records, and never globally excluded names.
 */
export const REMOVE_FORBIDDEN_SETTING = 'remove_forbidden_records';

const AUTO_SOURCES = new Set(['traefik', 'direct']);

export interface RemovableRecordFields {
  managed: boolean;
  ownership: string | null;
  source: string;
}

/** Whether TrafegoDNS may remove this record when a rule forbids its provider. */
export function removableWhenForbidden(r: RemovableRecordFields): boolean {
  return r.managed && r.ownership !== 'adopted' && r.ownership !== 'released' && AUTO_SOURCES.has(r.source);
}
