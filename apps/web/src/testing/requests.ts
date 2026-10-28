/** fakeApiFetch records every request as METHOD followed by its path and query string. */
export function writes(requests: readonly string[]): string[] {
  return requests.filter((request) => !request.startsWith("GET "));
}

/** Any page counts as reading the resource; checks for a particular page must assert its full request. */
export function wasRead(requests: readonly string[], resource: string): boolean {
  return requests.some((request) => request.split("?", 1)[0] === `GET ${resource}`);
}
