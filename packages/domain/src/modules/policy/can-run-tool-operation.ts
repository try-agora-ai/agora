/**
 * ADR-0168: an agent's access level on a Tool: "Read only", only its reads; "Read and write", reads and writes run, a
 * sensitive one asks; "Ask for approval", every write asks.
 */
export type ToolAccessLevel = "read_only" | "read_write" | "ask";

/** ADR-0168: what an operation does, as classified when the list was read or as an Owner corrected it. */
type OperationClass = "read" | "write" | "sensitive";

/** Whether a run of the agent is offered the operation at all: at "Read only", no write is. */
export function canOfferToolOperation(level: ToolAccessLevel, access: OperationClass): boolean {
  return access === "read" || level !== "read_only";
}

/**
 * Whether a write of the agent runs without a person's approval: only a plain write at "Read and write", on a Tool of
 * the workspace's shared account. A sensitive one asks at every level; and on a personal Tool, the write acts with
 * the requester's own account, which only they consent to (ADR-0078).
 */
export function canRunWithoutApproval(facts: {
  level: ToolAccessLevel;
  /** `off`: an operation turned off never runs at all (ADR-0119). */
  access: OperationClass | "off";
  accountMode: "shared" | "personal";
}): boolean {
  return facts.level === "read_write" && facts.access === "write" && facts.accountMode === "shared";
}
