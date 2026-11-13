/**
 * Launch pack: how an approval card shows what will happen, in words a person reads. The arguments are never changed
 * nor summarized: each one is shown whole, under a label made from its name, and the raw JSON stays one click away.
 */

/** The argument names whose text a Tool sends as it is, as a message or a page: shown as the body it will be. */
const BODY_KEYS = ["body", "text", "message", "content", "markdown", "comment", "description"];

/** `create_issue`, `createIssue` and `create-issue` read "Create issue". */
export function humanize(name: string): string {
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_\-.]+/g, " ")
    .trim()
    .toLowerCase();
  return words.length === 0 ? name : words.charAt(0).toUpperCase() + words.slice(1);
}

export type ApprovalPreview = {
  /** The argument shown as the body that will be sent, when one is text. */
  body: { name: string; label: string; text: string } | null;
  /** Every other argument, in the order the agent wrote them. */
  fields: Array<{ name: string; label: string; value: unknown }>;
};

/** The body, when one of the arguments is a message-like text, and the other arguments under readable labels. */
export function previewOf(args: Record<string, unknown>): ApprovalPreview {
  const entries = Object.entries(args);
  const bodyName = BODY_KEYS.find((key) =>
    entries.some(([name, value]) => name.toLowerCase() === key && typeof value === "string" && value.trim() !== ""),
  );
  const bodyEntry = bodyName === undefined ? undefined : entries.find(([name]) => name.toLowerCase() === bodyName);
  return {
    body: bodyEntry ? { name: bodyEntry[0], label: humanize(bodyEntry[0]), text: String(bodyEntry[1]) } : null,
    fields: entries
      .filter(([name]) => name !== bodyEntry?.[0])
      .map(([name, value]) => ({ name, label: humanize(name), value })),
  };
}

/** "23 h 59 min", "4 min 05 s", "12 s": the time left before the request expires, from `ms`. */
export function countdown(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = seconds % 60;
  if (hours > 0) return `${hours} h ${minutes} min`;
  if (minutes > 0) return `${minutes} min ${String(rest).padStart(2, "0")} s`;
  return `${rest} s`;
}
