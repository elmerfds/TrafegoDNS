/** Pull a readable message out of an API error (axios) or anything else. */
export function errorText(e: unknown, fallback = 'Something went wrong. Try again.'): string {
  const ax = e as { response?: { data?: { error?: { message?: string } | string; message?: string } } };
  const d = ax?.response?.data;
  if (d) {
    if (typeof d.error === 'string') return d.error;
    if (d.error?.message) return d.error.message;
    if (d.message) return d.message;
  }
  return fallback;
}
