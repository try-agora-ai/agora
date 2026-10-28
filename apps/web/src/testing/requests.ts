/** fakeApiFetch records every request as METHOD followed by its path and query string. */
export function writes(requests: readonly string[]): string[] {
  return requests.filter((request) => !request.startsWith("GET "));
}

/** Query strings are part of the resource: reading one page does not mean another page was read. */
export function wasRead(requests: readonly string[], resource: string): boolean {
  return requests.includes(`GET ${resource}`);
}
