/**
 * The TrafegoDNS mark: one source, one hub, three routes out. While a sync runs the
 * routes draw in turn (still when the person prefers reduced motion).
 */
export function Logo({ syncing = false, size = 36, bg = 'var(--side)' }: { syncing?: boolean; size?: number; bg?: string }) {
  return (
    <svg className={syncing ? 'lg sync' : 'lg'} width={size} height={size * 0.53} viewBox="32 78 168 84" aria-hidden="true">
      <path className="trk" d="M45 120 H130 L160 90 H185" />
      <path className="trk" d="M100 120 H185" />
      <path className="trk" d="M130 120 L160 150 H185" />
      <path className="run" d="M45 120 H130 L160 90 H185" style={{ stroke: 'var(--bad)' }} />
      <path className="run b" d="M100 120 H185" style={{ stroke: 'var(--ok)' }} />
      <path className="run c" d="M130 120 L160 150 H185" style={{ stroke: 'var(--tun)' }} />
      <circle cx="45" cy="120" r="12" fill="var(--att)" />
      <circle cx="45" cy="120" r="5" fill={bg} />
      <circle className="end" cx="185" cy="90" r="11" fill="var(--bad)" />
      <circle className="end b" cx="185" cy="120" r="11" fill="var(--ok)" />
      <circle className="end c" cx="185" cy="150" r="11" fill="var(--tun)" />
      <circle cx="100" cy="120" r="19" fill="var(--hub)" />
      <circle cx="100" cy="120" r="9" fill={bg} />
    </svg>
  );
}
