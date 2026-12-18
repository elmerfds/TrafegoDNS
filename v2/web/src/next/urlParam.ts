/** Read one query parameter from the current address, e.g. ?q= set by the search palette. */
export function urlParam(name: string): string {
  return new URLSearchParams(window.location.search).get(name) ?? '';
}
