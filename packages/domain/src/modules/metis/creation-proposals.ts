import { ProposalDraft, toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { nameBasedUuid } from "../../platform/ids.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { holdActiveRole } from "../identity/index.ts";
import {
  createSkillIn,
  getSkill,
  isSkillNameConflict,
  listSkillMetisTools,
  logSkillChange,
  type SkillFields,
  type SkillView,
} from "../library/index.ts";
import { canManageSkills, canReadConversation } from "../policy/index.ts";
import {
  announceRoomEvent,
  appendEvent,
  appendEventIn,
  findEventByEventId,
  type ProposedItem,
  requireRoomAccess,
} from "../rooms/index.ts";

// #848, the ADR that amends ADR-0083: Metis proposes in the owner's private conversation, the configuration kept in
// its log, and only that person's click creates. ADR-0014: ids only in the logs.

/**
 * ADR-0010: one id for either decision of a proposal, so the Room's unique `event_id` is what allows one decision: the
 * second click finds the first, under the Room's lock, whichever it was. ADR-0040: derived, and so the system's.
 */
const decisionEventId = (proposalId: string) => nameBasedUuid(`creation.decided:${proposalId}`);

type ProposeError = { code: "forbidden" | "conversation_not_found" } | { code: "invalid_proposal"; fields: string[] };

/**
 * Metis puts a proposal in the conversation of the person it answers, with their permissions (ADR-0083): only who may
 * create it gets one, and each id outside their list is dropped and counted. Nothing reaches the Library. `eventId`
 * comes derived from the step of the run that proposes, so a repeated step finds its proposal.
 */
export async function proposeCreation(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger">,
  auth: AuthContext,
  input: { conversationId: string; eventId: string; agentId: string; draft: unknown },
): Promise<Result<{ proposalId: string; dropped: number }, ProposeError>> {
  const tools = await listSkillMetisTools(deps, auth);
  if (!tools) return err({ code: "forbidden" });
  const parsed = ProposalDraft.safeParse(input.draft);
  if (!parsed.success) {
    return err({
      code: "invalid_proposal",
      fields: [...new Set(parsed.error.issues.map((issue) => String(issue.path[0])))],
    });
  }
  const { toolIds, ...skill } = parsed.data;
  const asked = new Set(toolIds);
  const chosen = tools.filter((tool) => asked.has(tool.id));
  const proposal: ProposedItem = { ...skill, tools: chosen };
  const appended = await appendEvent(
    deps,
    auth,
    {
      roomId: input.conversationId,
      eventId: input.eventId,
      author: { type: "agent", id: input.agentId },
      type: "creation.proposed",
      payload: { proposalId: input.eventId, proposal },
    },
    {
      authorize: (tx) =>
        requireRoomAccess({ db: tx, logger: deps.logger }, auth, input.conversationId, canReadConversation),
    },
  );
  if (!appended.ok) return err({ code: "conversation_not_found" });
  const dropped = asked.size - chosen.length;
  logProposal(deps, auth, "creation proposal made", input.conversationId, input.eventId, { dropped });
  return ok({ proposalId: input.eventId, dropped });
}

type ProposalRef = { conversationId: string; proposalId: string };
type ProposalNotFound = { code: "proposal_not_found" };

/** The proposal, for the owner of its conversation; to anyone else, an Owner included, as one that does not exist. */
async function readProposal(
  tx: Tx,
  deps: Pick<Deps, "logger">,
  auth: AuthContext,
  { conversationId, proposalId }: ProposalRef,
): Promise<Result<ProposedItem, ProposalNotFound>> {
  const access = await requireRoomAccess({ db: tx, logger: deps.logger }, auth, conversationId, canReadConversation);
  if (!access.ok) return err({ code: "proposal_not_found" });
  const event = await findEventByEventId(tx, auth, conversationId, proposalId);
  return event?.type === "creation.proposed" ? ok(event.payload.proposal) : err({ code: "proposal_not_found" });
}

const fieldsOf = ({ name, description, whenToUse, instructions, tools }: ProposedItem): SkillFields => ({
  name,
  description,
  whenToUse,
  instructions,
  toolIds: tools.map((tool) => tool.id),
});

function logProposal(
  deps: Pick<Deps, "logger">,
  auth: AuthContext,
  message: string,
  conversationId: string,
  proposalId: string,
  extra: Record<string, unknown> = {},
) {
  deps.logger.info(message, {
    roomId: toPublicId("room", conversationId),
    proposalId: toPublicId("proposal", proposalId),
    workspaceId: toPublicId("workspace", auth.workspaceId),
    userId: toPublicId("user", auth.userId),
    ...extra,
  });
}

type AcceptError =
  | ProposalNotFound
  | { code: "proposal_decided" }
  | { code: "forbidden" }
  | { code: "skill_name_taken" }
  | { code: "tool_not_found" };

/**
 * The person validated the proposal: Create, with what was proposed, or the editor's save, with what they saved there.
 * Under the Room's lock, the permission and the options are read as they are now, and the item and the decision commit
 * together, once: a resend answers the item it made. A refusal writes nothing, and the proposal stays open.
 */
export async function acceptCreationProposal(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger">,
  auth: AuthContext,
  input: ProposalRef & { edited?: SkillFields | undefined },
): Promise<Result<{ kind: "skill"; skill: SkillView }, AcceptError>> {
  const { conversationId, proposalId } = input;
  let written: Result<{ skillId: string; created: SkillView | null; seq: number }, AcceptError>;
  try {
    written = await deps.db.transaction(async (tx) => {
      // ADR-0026, order of locks: the workspace row before the Room's.
      const role = await holdActiveRole(tx, auth, auth.userId);
      // appendEventIn always authorizes before change; a refusal never reaches the creation.
      let proposal!: ProposedItem;
      let created: SkillView | null = null;
      const item = {
        kind: "skill" as const,
        // Stryker disable next-line StringLiteral: appendEventIn calls change before insert; the created Skill overwrites this placeholder, and a resend never inserts it.
        id: "",
        // Stryker disable next-line StringLiteral: appendEventIn calls change before insert; the created Skill overwrites this placeholder, and a resend never inserts it.
        name: "",
      };
      const appended = await appendEventIn<AcceptError>(
        tx,
        deps,
        auth,
        {
          roomId: conversationId,
          eventId: decisionEventId(proposalId),
          author: { type: "system" },
          type: "creation.completed",
          payload: { proposalId, decidedBy: auth.userId, item },
        },
        {
          // Under the Room's lock, and before a resend finds the stored event (#162).
          authorize: async (locked) => {
            const open = await readProposal(locked, deps, auth, input);
            if (!open.ok) return open;
            proposal = open.value;
            if (!role || !canManageSkills({ role })) return err({ code: "forbidden" });
            return ok(undefined);
          },
          change: async (locked) => {
            const made = await createSkillIn(locked, deps, auth, input.edited ?? fieldsOf(proposal));
            if (!made.ok) return made;
            created = made.value;
            item.id = made.value.id;
            item.name = made.value.name;
            return ok(undefined);
          },
        },
      );
      if (!appended.ok) {
        // The one id of a decision, taken by the other one.
        if (appended.error.code === "event_id_conflict") return err({ code: "proposal_decided" });
        if (appended.error.code === "room_not_found") return err({ code: "proposal_not_found" });
        return err(appended.error);
      }
      const { event } = appended.value;
      switch (event.type) {
        case "creation.completed":
          return ok({ skillId: event.payload.item.id, created, seq: event.seq });
        // Stryker disable next-line ConditionalExpression: appendEventIn only returns the requested event type; removing this unreachable default changes no result.
        default:
          // Stryker disable next-line CallExpression: appendEventIn refuses a resend of another type before returning an event, so this defensive throw cannot run.
          // Stryker disable next-line StringLiteral: appendEventIn returns only the requested type, checking an existing event before returning it; opposite decisions are tested as conflicts.
          throw new Error("A decision of another type was returned");
      }
    });
  } catch (error) {
    if (isSkillNameConflict(error)) return err({ code: "skill_name_taken" });
    throw error;
  }
  if (!written.ok) return written;
  const { skillId, created, seq } = written.value;
  if (created === null) {
    const stored = await getSkill(deps, auth, skillId);
    return stored.ok ? ok({ kind: "skill", skill: stored.value }) : err({ code: "forbidden" });
  }
  logSkillChange(deps, auth, "create", { skillId, version: 1 });
  logProposal(deps, auth, "creation proposal accepted", conversationId, proposalId, {
    skillId: toPublicId("skill", skillId),
    edited: input.edited !== undefined,
  });
  await announceRoomEvent(deps, { roomId: conversationId, seq });
  return ok({ kind: "skill", skill: created });
}

/**
 * The person declined the proposal: nothing is created, whatever their role is now. Declining again is no error; a
 * proposal already created is not undone.
 */
export async function declineCreationProposal(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger">,
  auth: AuthContext,
  input: ProposalRef,
): Promise<Result<void, ProposalNotFound | { code: "proposal_decided" }>> {
  const { conversationId, proposalId } = input;
  const appended = await appendEvent<ProposalNotFound>(
    deps,
    auth,
    {
      roomId: conversationId,
      eventId: decisionEventId(proposalId),
      author: { type: "system" },
      type: "creation.declined",
      payload: { proposalId, decidedBy: auth.userId },
    },
    {
      authorize: async (tx) => {
        const open = await readProposal(tx, deps, auth, input);
        return open.ok ? ok(undefined) : open;
      },
    },
  );
  if (!appended.ok) {
    if (appended.error.code === "event_id_conflict") return err({ code: "proposal_decided" });
    return err({ code: "proposal_not_found" });
  }
  if (!appended.value.resent) logProposal(deps, auth, "creation proposal declined", conversationId, proposalId);
  return ok(undefined);
}
