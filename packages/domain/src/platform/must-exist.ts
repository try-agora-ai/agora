/**
 * A row the caller's own transaction proves is there, which the driver still types as optional: a broken invariant
 * throws here, instead of each caller keeping a branch no state of the product reaches.
 */
export function mustExist<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("A row its transaction guarantees was not found");
  return value;
}
