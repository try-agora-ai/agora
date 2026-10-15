// ADR-0011: a failure the caller must handle is a plain object with a `code`, not an exception and not a class
// instance (it crosses Temporal as JSON).
export type Result<T, E extends { code: string }> = { ok: true; value: T } | { ok: false; error: E };

export const ok = <T>(value: T): { ok: true; value: T } => ({ ok: true, value });
export const err = <E extends { code: string }>(error: E): { ok: false; error: E } => ({ ok: false, error });
