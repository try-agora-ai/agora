// ADR-0168: what an operation of a Tool does, read when its list is read, before any judge: the server's annotations
// and the verb of its name. Pure: the judge for the rest is in `classify-pending-operations.ts`.

/** "Read", a write, or a sensitive write, which never runs without a person's approval at any level (ADR-0168). */
export type OperationRisk = "read" | "write" | "sensitive";

/** Where a classification came from: the server's annotation, the verb of the name, the judge, or an Owner. */
export type ClassificationSource = "annotation" | "verb" | "judge" | "owner";

// Verbs that move money, destroy, reach people outside or change what runs in production: sensitive whatever the
// server's annotations say, as the server may be wrong (P7).
const SENSITIVE = new Set([
  "delete",
  "remove",
  "destroy",
  "drop",
  "purge",
  "erase",
  "archive",
  "send",
  "email",
  "notify",
  "pay",
  "charge",
  "refund",
  "transfer",
  "cancel",
  "revoke",
  "publish",
  "merge",
  "deploy",
  "release",
  "rollback",
  "revert",
  "terminate",
]);
const READ = new Set([
  "get",
  "list",
  "search",
  "read",
  "fetch",
  "find",
  "query",
  "describe",
  "show",
  "count",
  "lookup",
  "view",
  "retrieve",
  "check",
  "download",
  "export",
]);
const WRITE = new Set([
  "create",
  "update",
  "add",
  "set",
  "edit",
  "upsert",
  "insert",
  "write",
  "save",
  "move",
  "rename",
  "assign",
  "unassign",
  "label",
  "comment",
  "reply",
  "upload",
  "patch",
  "put",
  "post",
  "mark",
  "tag",
  "attach",
  "link",
  "start",
  "stop",
  "open",
  "close",
  "invite",
  "schedule",
]);

/** The words of an operation's name, in lowercase: `deleteIssue`, `delete_issue` and `delete-issue` give the same. */
function wordsOf(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 0);
}

/**
 * ADR-0168: the operation's class by rules, which only suggest and never widen alone: a sensitive verb anywhere in its
 * name makes it sensitive; a write verb anywhere makes it a write; "Read" needs the server's word that it only reads
 * and only read verbs in the name, agreeing, so a false hint never turns a write into a read that runs; a read verb
 * the server does not confirm is a write. `null` when no verb decides, whatever the hints say: the judge does, and until it answers the operation is
 * sensitive.
 */
export function classifyOperation(operation: {
  name: string;
  readOnlyHint: boolean;
}): { access: OperationRisk; source: ClassificationSource } | null {
  const words = wordsOf(operation.name);
  if (words.some((word) => SENSITIVE.has(word))) return { access: "sensitive", source: "verb" };
  // A write verb anywhere wins over a read verb (`get_or_create_issue`): "Read" needs every verb of the name to read.
  if (words.some((word) => WRITE.has(word))) return { access: "write", source: "verb" };
  if (!words.some((word) => READ.has(word))) return null;
  return operation.readOnlyHint ? { access: "read", source: "annotation" } : { access: "write", source: "verb" };
}
