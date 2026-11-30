import type { WorkspaceRole } from "../../platform/auth-context.ts";

/**
 * ADR-0169: who may talk to an agent in a personal conversation: the whole workspace (the default), or the people and
 * groups chosen.
 */
export type TalkAudience = {
  kind: "workspace" | "chosen";
  userIds: readonly string[];
  groupIds: readonly string[];
};

/** A person as the audience of an agent sees them: their active groups, and whether they manage the agent. */
export type TalkerFacts = {
  userId: string;
  role: WorkspaceRole | null;
  groupIds: readonly string[];
  /** `canManageAgents` for this agent: who edits it always talks to it, so nobody locks themself out of their agent. */
  managesAgent: boolean;
};

/**
 * ADR-0169 (#1408): whether the person opens and writes in a personal conversation with the agent: anyone of the
 * workspace when its audience is the workspace; otherwise a chosen person, or a person in a chosen group while they
 * are in it, besides whoever manages the agent. Whoever cannot gets the answer of an agent that does not exist. Seeing
 * the agent at all (`canSeeAgent`) is decided apart, and both must hold. Inside a Room nothing of this applies.
 */
export function canTalkToAgent(person: TalkerFacts, audience: TalkAudience): boolean {
  if (person.role === null) return false;
  if (audience.kind === "workspace" || person.managesAgent) return true;
  return audience.userIds.includes(person.userId) || person.groupIds.some((id) => audience.groupIds.includes(id));
}
