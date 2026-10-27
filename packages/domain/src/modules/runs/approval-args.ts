import { createHash } from "node:crypto";

/**
 * #386: the arguments of a write as one text, the same whatever the order of their keys: the event's `jsonb` keeps its
 * own order, and the hash of the approval's row is checked against what the event gives back.
 */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value)
      .filter(([, each]) => each !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, each]) => `${JSON.stringify(key)}:${canonical(each)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** SHA-256 of the arguments in their canonical form, in hex: what the approval's row keeps of them. */
export const hashOfArgs = (args: Record<string, unknown>): string =>
  createHash("sha256").update(canonical(args)).digest("hex");
