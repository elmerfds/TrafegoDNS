/**
 * Date wording for the new UI's pure helpers, with no dependencies, so the
 * helpers and their tests run without the web app's packages installed.
 * Local time, English names, fixed formats.
 */
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const pad = (n: number) => String(n).padStart(2, '0');

/** 2026-12-17 */
export function dayKey(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Dec 17 */
export function shortDate(d: Date): string {
  return `${MONTHS[d.getMonth()]!.slice(0, 3)} ${d.getDate()}`;
}

/** Thursday 17 December */
export function longDay(d: Date): string {
  return `${DAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}`;
}

/** Same calendar day, in local time. */
export function sameDay(a: Date, b: Date): boolean {
  return dayKey(a) === dayKey(b);
}

export function isTodayAt(d: Date, now: Date = new Date()): boolean {
  return sameDay(d, now);
}

export function isYesterdayAt(d: Date, now: Date = new Date()): boolean {
  const y = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  return sameDay(d, y);
}
