import { createHash } from "node:crypto";
import type { ToolServerOperation } from "../../ports/tool-server.ts";
import type { ToolAccess } from "./tools.repo.ts";

/** An operation of a Tool as it is kept, for the comparison with what the server offers now. */
export type KeptToolOperation = {
  name: string;
  description: string | null;
  inputSchema: Record<string, unknown>;
  access: ToolAccess;
  readOnlyHint: boolean;
  /** Null for a row from before #1407: computed from the description and the schema kept. */
  fingerprint: string | null;
};

/** #1407: what changed between the operations kept and those the server offers now. */
export type ToolOperationsDiff = {
  /** Offered for the first time. */
  added: ToolServerOperation[];
  /** Offered with another description or schema, and the access it takes. */
  changed: Array<{ before: KeptToolOperation; offered: ToolServerOperation; access: ToolAccess }>;
  /** No longer offered. */
  removed: KeptToolOperation[];
  /** Offered as before, only with another hint: applied, never recorded (the hint never decides, P7). */
  hintChanged: ToolServerOperation[];
};

/** JSON with the keys of every object sorted: the same schema in another order gives the same text. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value)
      .filter(([, each]) => each !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, each]) => `${JSON.stringify(key)}:${canonicalJson(each)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/**
 * #1407: the sha256 of the operation's description and input schema, which is what a change of the operation is: the
 * agent reads both to decide a call. The order of the keys does not count; jsonb does not keep it.
 */
export function operationFingerprint(operation: Pick<ToolServerOperation, "description" | "inputSchema">): string {
  const text = canonicalJson({ description: operation.description, inputSchema: operation.inputSchema });
  return createHash("sha256").update(text).digest("hex");
}

/**
 * #1407 (ADR-0063, amended): compares by name and fingerprint. A changed operation the Owner marked "Read" goes back to
 * "Needs approval" (`write`): what it does may have changed, and nothing reclassifies it automatically yet (#1406). One
 * turned "Off" stays off, and one that needed approval still does.
 */
export function diffToolOperations(kept: KeptToolOperation[], offered: ToolServerOperation[]): ToolOperationsDiff {
  const byName = new Map(kept.map((each) => [each.name, each]));
  const offeredNames = new Set(offered.map((each) => each.name));
  const diff: ToolOperationsDiff = {
    added: [],
    changed: [],
    removed: kept.filter((each) => !offeredNames.has(each.name)),
    hintChanged: [],
  };
  for (const operation of offered) {
    const before = byName.get(operation.name);
    if (!before) {
      diff.added.push(operation);
      continue;
    }
    if ((before.fingerprint ?? operationFingerprint(before)) !== operationFingerprint(operation)) {
      diff.changed.push({ before, offered: operation, access: before.access === "read" ? "write" : before.access });
    } else if (before.readOnlyHint !== operation.readOnlyHint) {
      diff.hintChanged.push(operation);
    }
  }
  return diff;
}

/**
 * #1407: whether every operation of the list has its own name. A server whose list names an operation twice gave a
 * list that is not one: nothing of it is applied, as for a server that did not answer.
 */
export function hasUniqueNames(offered: ToolServerOperation[]): boolean {
  return new Set(offered.map((each) => each.name)).size === offered.length;
}
