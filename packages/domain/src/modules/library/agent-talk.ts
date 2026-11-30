import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Db } from "../../platform/db/create-db.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import {
  findAgentRecord,
  findTalkAudiences,
  holdAgentRow,
  listAgentRecords,
  lockAgentRecord,
  seesAgent,
  type TalkAudienceKind,
  updateTalkAudience,
} from "../agents/index.ts";
import { findActiveRoles, findPeopleNames, listMemberRecords } from "../identity/index.ts";
import { canManageAgents, canTalkToAgent } from "../policy/index.ts";
import { type ConversationView, createConversation, getConversation, listConversations } from "../rooms/index.ts";
import { agentCollections } from "./agent-collections.ts";
import { findGroupIdsOfPerson, holdTalkerGroups, listTalkers, replaceTalkers } from "./agent-talkers.repo.ts";
import { type CreatorFacts, findCreator, holdCreator } from "./creators.ts";
import { findActiveGroupIds } from "./governance.repo.ts";
import { listGroupRecords } from "./groups.repo.ts";

type TalkableAgent = { id: string; createdBy: string; origin: string | null; status: string; current: { id: string } };

/**
 * ADR-0169: which of these agents the caller talks to in a personal conversation now: an active agent of the catalog
 * that they see outside the Rooms (`canSeeAgent`) and whose audience takes them (`canTalkToAgent`).
 */
async function talkableIds(
  db: Db | Tx,
  auth: AuthContext,
  agents: readonly TalkableAgent[],
  person?: CreatorFacts,
): Promise<Set<string>> {
  const candidates = agents.filter((agent) => agent.origin === "workspace" && agent.status === "active");
  if (candidates.length === 0) return new Set();
  const viewer = person ?? (await findCreator(db, auth));
  if (!viewer) return new Set();
  const ids = candidates.map((agent) => agent.id);
  const [audiences, talkers, groupIds] = await Promise.all([
    findTalkAudiences(db, auth, ids),
    listTalkers(db, auth, ids),
    findGroupIdsOfPerson(db, auth, auth.userId),
  ]);
  const allowed = new Set<string>();
  for (const agent of candidates) {
    const chosen = talkers.get(agent.id) ?? { userIds: [], groupIds: [] };
    const talks = canTalkToAgent(
      { userId: auth.userId, role: viewer.role, groupIds, managesAgent: canManageAgents(viewer, agent) },
      { kind: audiences.get(agent.id) ?? "workspace", ...chosen },
    );
    if (talks && (await seesAgent(db, agentCollections, auth, agent))) allowed.add(agent.id);
  }
  return allowed;
}

/**
 * ADR-0169: holds, until `tx` ends, what the audience of the agent is read from: the workspace row `FOR SHARE`, then
 * the agent's row `FOR SHARE`, which `setTalkAudience` takes for update, then the chosen groups `FOR SHARE`, which a
 * change of who is in them takes for update (ADR-0105); all before a Room's (ADR-0026). A write that decides on `mayTalkToAgent` under them cannot commit after a
 * revocation it did not see.
 */
export async function holdTalkAudience(tx: Tx, auth: AuthContext, agentId: string): Promise<void> {
  await holdCreator(tx, auth);
  await holdAgentRow(tx, auth, agentId);
  await holdTalkerGroups(tx, auth, agentId);
}

/**
 * ADR-0169: whether the caller talks to the agent now, for each read and write of a conversation with it and for its
 * runs, which check again before the model and at the post: someone taken out of the audience, or out of a chosen
 * group, stops at once.
 */
export async function mayTalkToAgent(db: Db | Tx, auth: AuthContext, agentId: string): Promise<boolean> {
  const record = await findAgentRecord(db, auth, agentId);
  return record !== undefined && (await talkableIds(db, auth, [record])).has(agentId);
}

/** ADR-0169: the agents the caller talks to in a personal conversation, by name, for the personal chat to offer. */
export async function listTalkableAgents(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
): Promise<Array<{ id: string; name: string }>> {
  const records = await listAgentRecords(deps.db, auth);
  const allowed = await talkableIds(deps.db, auth, records);
  return records.filter((record) => allowed.has(record.id)).map((record) => ({ id: record.id, name: record.name }));
}

/**
 * ADR-0086, ADR-0169: the caller starts a conversation of their personal chat, with Metis or, with `agentId`, with an
 * agent of the catalog they talk to. An agent they do not talk to, archived, Metis by id or of another workspace,
 * answers as one that does not exist.
 */
export async function startConversation(
  deps: Pick<Deps, "db" | "clock" | "logger">,
  auth: AuthContext,
  input: { title?: string | undefined; agentId?: string | undefined },
): Promise<Result<ConversationView, { code: "not_in_workspace" } | { code: "agent_not_found" }>> {
  if (input.agentId !== undefined && !(await mayTalkToAgent(deps.db, auth, input.agentId)))
    return err({ code: "agent_not_found" });
  return createConversation(deps, auth, input);
}

/** ADR-0169: one conversation for its owner, while they still talk to its agent; otherwise as one that does not exist. */
export async function openConversation(
  deps: Pick<Deps, "db" | "logger">,
  auth: AuthContext,
  conversationId: string,
): ReturnType<typeof getConversation> {
  const found = await getConversation(deps, auth, conversationId);
  if (!found.ok || found.value.agentId === null) return found;
  return (await mayTalkToAgent(deps.db, auth, found.value.agentId)) ? found : err({ code: "conversation_not_found" });
}

/**
 * ADR-0169: the caller's conversations, without those with an agent they no longer talk to; a page may then come
 * shorter than the limit, and `next` still says whether another follows.
 */
export async function listOwnConversations(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
  page: { before?: string | undefined; limit: number },
): ReturnType<typeof listConversations> {
  const listed = await listConversations(deps, auth, page);
  const agentIds = [...new Set(listed.conversations.flatMap((each) => (each.agentId === null ? [] : [each.agentId])))];
  if (agentIds.length === 0) return listed;
  const records = (await Promise.all(agentIds.map((id) => findAgentRecord(deps.db, auth, id)))).flatMap((record) =>
    record ? [record] : [],
  );
  const allowed = await talkableIds(deps.db, auth, records);
  return {
    ...listed,
    conversations: listed.conversations.filter((each) => each.agentId === null || allowed.has(each.agentId)),
  };
}

/** ADR-0169: an agent's audience as its page and its editor show it, names included. */
export type TalkAudienceView = {
  kind: TalkAudienceKind;
  people: Array<{ id: string; name: string | null }>;
  groups: Array<{ id: string; name: string }>;
  canChange: boolean;
  /** For who may change it: the people and the active groups of the workspace to choose from, by name. */
  choices: { people: Array<{ id: string; name: string }>; groups: Array<{ id: string; name: string }> } | null;
};

/** ADR-0169: the audience of an agent the caller sees outside the Rooms; any other answers as one that does not exist. */
export async function getTalkAudience(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
  agentId: string,
): Promise<Result<TalkAudienceView, { code: "agent_not_found" }>> {
  const record = await findAgentRecord(deps.db, auth, agentId);
  if (record?.origin !== "workspace" || !(await seesAgent(deps.db, agentCollections, auth, record)))
    return err({ code: "agent_not_found" });
  const [audiences, talkers, viewer, groups] = await Promise.all([
    findTalkAudiences(deps.db, auth, [agentId]),
    listTalkers(deps.db, auth, [agentId]),
    findCreator(deps.db, auth),
    listGroupRecords(deps.db, auth),
  ]);
  const chosen = talkers.get(agentId) ?? { userIds: [], groupIds: [] };
  const names = await findPeopleNames(deps.db, auth, chosen.userIds);
  const groupNames = new Map(groups.map((group) => [group.id, group.name]));
  const canChange = viewer !== undefined && canManageAgents(viewer, record);
  const people = canChange ? await listMemberRecords(deps.db, auth) : [];
  return ok({
    kind: audiences.get(agentId) ?? "workspace",
    people: chosen.userIds
      .map((id) => ({ id, name: names.get(id) ?? null }))
      .sort((a, b) => (a.name ?? "").localeCompare(b.name ?? "") || a.id.localeCompare(b.id)),
    groups: chosen.groupIds
      .flatMap((id) => {
        const name = groupNames.get(id);
        return name === undefined ? [] : [{ id, name }];
      })
      .sort((a, b) => a.name.localeCompare(b.name)),
    canChange,
    choices: canChange
      ? {
          people: people.map((person) => ({ id: person.userId, name: person.name })),
          groups: groups.map((group) => ({ id: group.id, name: group.name })),
        }
      : null,
  });
}

export type SetTalkAudienceError =
  | { code: "agent_not_found" }
  | { code: "forbidden" }
  | { code: "person_not_found" }
  | { code: "group_not_found" };

/**
 * ADR-0169: who manages the agent (`canManageAgents`) sets who talks to it: the whole workspace, or the people and
 * groups chosen, each of the workspace now. Under the workspace row and then the agent's (ADR-0026), so two changes
 * take turns; it applies at once to the conversations already open with it.
 */
export async function setTalkAudience(
  deps: Pick<Deps, "db" | "clock" | "logger">,
  auth: AuthContext,
  input: { agentId: string; kind: TalkAudienceKind; userIds: string[]; groupIds: string[] },
): Promise<Result<TalkAudienceView, SetTalkAudienceError>> {
  const changed = await deps.db.transaction(async (tx): Promise<Result<void, SetTalkAudienceError>> => {
    const actor = await holdCreator(tx, auth);
    const record = await lockAgentRecord(tx, auth, input.agentId);
    if (!actor || record?.origin !== "workspace" || !(await seesAgent(tx, agentCollections, auth, record)))
      return err({ code: "agent_not_found" });
    if (!canManageAgents(actor, record)) return err({ code: "forbidden" });
    const userIds = input.kind === "chosen" ? [...new Set(input.userIds)] : [];
    const groupIds = input.kind === "chosen" ? [...new Set(input.groupIds)] : [];
    if ((await findActiveRoles(tx, auth, userIds)).size !== userIds.length) return err({ code: "person_not_found" });
    if ((await findActiveGroupIds(tx, auth, groupIds)).size !== groupIds.length)
      return err({ code: "group_not_found" });
    await updateTalkAudience(tx, auth, input.agentId, input.kind);
    await replaceTalkers(tx, auth, { agentId: input.agentId, talkers: { userIds, groupIds }, now: deps.clock.now() });
    return ok(undefined);
  });
  if (!changed.ok) return changed;
  deps.logger.info("agent talk audience changed", { agentId: toPublicId("agent", input.agentId), kind: input.kind });
  return getTalkAudience(deps, auth, input.agentId);
}
