/**
 * Whether a DNS provider is public, authoritative DNS: what public resolvers answer from. Used by
 * the public DNS check so split-horizon setups (internal DNS such as Technitium or Pi-hole next to
 * Cloudflare) are not reported as missing on the internet.
 */
const PUBLIC_BY_TYPE = new Set(['cloudflare', 'digitalocean', 'route53']);

/** The provider's own setting when set, otherwise by type. */
export function providerIsPublic(type: string | null | undefined, override: boolean | null | undefined): boolean {
  if (override === true || override === false) return override;
  return type ? PUBLIC_BY_TYPE.has(type) : false;
}
