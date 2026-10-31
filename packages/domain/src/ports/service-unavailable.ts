/** The services of the Library the API calls over HTTP (ADR-0042, ADR-0043, ADR-0044). */
export type LibraryService = "core" | "connectors" | "credentials";

/**
 * #652: a service of the Library could not be asked: not configured, unreachable, past its deadline, or answering that
 * it is down (502, 503, 504). Thrown by its adapter, it is infrastructure out, not a bug: the API answers that the
 * Library is unavailable, and counts it by service. The message names the cause, never the request.
 */
export class ServiceUnavailableError extends Error {
  override name = "ServiceUnavailableError";
  readonly service: LibraryService;

  constructor(service: LibraryService, message: string) {
    super(message);
    this.service = service;
  }
}
