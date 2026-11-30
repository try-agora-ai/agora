import { ProposalDraft, toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findAgentVersionById, isAgoraAgent } from "../agents/index.ts";
import { holdWorkspaceRoomMemory } from "../identity/index.ts";
import { countOutsideRoomSlices, holdTalkAudience, listSkillMetisTools } from "../library/index.ts";
import { countInvalidMemorySources, matchesMemorySource } from "../memory/index.ts";
import { canReadConversation } from "../policy/index.ts";
import {
  announceAttention,
  announceRunEndTo,
  appendEvent,
  clearConversationReplyBuffers,
  endAgentStep,
  findConversationAgentId,
  findEventByEventId,
  findPermissionsVersion,
  isRoomArchived,
  lockRoom,
  type NewRoomEvent,
  type ProposedItem,
  requireRoomAccess,
  startAgentStep,
  stopAgentWriting,
} from "../rooms/index.ts";
import { checkBeforePost, type RedoReason } from "./check-before-post.ts";
import { citeSources, markedSources, originsOf, type RetrievedSource } from "./citations.ts";
import { type Ended, endRun } from "./end-run-without-reply.ts";
import { endStoppedRun } from "./end-stopped-run.ts";
import { recordGateDecision } from "./gate-audit.ts";
import { launchQueuedPersonalRun, queueNextPersonalRun } from "./next-personal-run.ts";
import { reactionForReply } from "./reaction-for-reply.ts";
import { readRunMemory } from "./read-run-memory.ts";
import { runMayAnswer } from "./run-access.ts";
import { replyEventId, stateEventId } from "./run-event-id.ts";
import { launchSteerFallbackRuns, queueUnreadSteersIn } from "./run-steering.ts";
import { findRun, isRunStopped, type RunRecord, transitionRun } from "./runs.repo.ts";

type PostDeps = Pick<Deps, "db" | "redis" | "clock" | "logger" | "runLauncher">;
/**
 * #305: `permissions_changed`, the Room's permissions are no longer the version the reply was generated with; #308:
 * `citation_outside_room`, the reply cites a document none of the Room's slices covers now. Either way nothing was
 * written, the run is still working, and its workflow generates the reply again.
 */
type PostRunReplyError =
  | { code: "run_not_found" }
  | { code: "run_not_in_state" }
  | { code: "permissions_changed" }
  | { code: "citation_outside_room" };

/** Where a posted run goes: done with its whole reply (#19), or cancelled with the text it had written (#37). */
const ENDINGS = {
  finished: { status: "done", outcome: "posted" },
  cancelled: { status: "cancelled", outcome: "partial_posted" },
} as const;

/**
 * #37 decision: the fixed notice after the text of a cancelled run, always in English, whatever the conversation's
 * language, in the same message, so whoever reads the Room, and the agent's next run, know the reply is not whole.
 */
const stoppedNotice = (agentName: string) => `${agentName} was stopped before finishing.`;

/** Why the post of a run's reply may write nothing, as `appendEvent` and its authorization answer. */
type PostRefusal =
  | PostRunReplyError
  | { code: "requester_lost_access" | "agent_not_in_room" | "held" | "run_stopped" | "room_archived" };

/**
 * #19, items 3 to 5: the reply held in the run enters the Room. It goes through `checkBeforePost`, the only way an
 * agent's reply is posted, then becomes one `message.posted` of the agent pointing at the request (`replyToSeq`), at
 * the end of the Room's log; only then is the run done. The message and the run's move to done commit together, and
 * the event id comes from the run's id, so a repeated post (a retried activity, a worker that died after the commit)
 * writes nothing again and answers `resent`. When the person who asked can no longer read the Room, or the agent
 * left it, the run ends without posting and says why (orchestrator's decision on #19). Ends the agent's writing.
 *
 * #37: `cancelled` posts the text a cancelled run had written, followed by the fixed notice, by the same path, and
 * the run ends cancelled with `partial_posted`.
 *
 * #305, G5: the gate decides under the Room's lock, where it compares the version of the Room's permissions with
 * `permissionsVersion`, the one the reply's generation began with (G0), which travels with its text; a reply generated
 * with another one writes nothing and answers `permissions_changed`. The version moves only under that lock
 * (ADR-0053), so the reply enters with the version it was generated with or not at all. The partial text of a
 * cancelled run (#37) carries its generation's too. Without one, the post was scheduled by a workflow from before the
 * version travelled with the text, or by a run begun before #305, and the run's version is taken, as it was.
 *
 * #250: `sources` are the chunks the run's searches gave the model, under their refs. Each mark of one of them in the
 * text becomes a citation of the message, and the mark points at its number; a mark of a ref the run did not
 * receive leaves the text. They are part of the same `message.posted`, so a repeated post writes them once too.
 */
export async function postRunReply(
  deps: PostDeps,
  auth: AuthContext,
  input: {
    runId: string;
    text: string;
    cancelled?: boolean;
    sources?: RetrievedSource[];
    permissionsVersion?: number;
  },
): Promise<Result<Ended & { citations?: { cited: number; dropped: number } }, PostRunReplyError>> {
  const run = await findRun(deps.db, auth, input.runId);
  if (!run) return err({ code: "run_not_found" });
  if (run.status === "queued") return err({ code: "run_not_in_state" });
  const ending = ENDINGS[input.cancelled === true ? "cancelled" : "finished"];
  let resent = true;
  const cited = citeSources(input.text, input.sources ?? []);
  // #307: the Collections of the sources the reply cites, by G2's labels; a reply citing nothing came from none.
  const marked = markedSources(input.text, input.sources ?? []);
  const origins = originsOf(marked);
  const personal = await isAgoraAgent(deps.db, auth, run.agentId);
  const conversationAgentId = await findConversationAgentId(deps.db, auth, run.roomId);
  if (run.status === "working") {
    const version = await agentVersionOf(deps, auth, run);
    let reacted = false;
    const text = input.cancelled === true ? `${cited.text}\n\n${stoppedNotice(version.name)}` : cited.text;
    const reply = { text, permissionsVersion: input.permissionsVersion ?? run.permissionsVersion };
    const facts = { runVersion: reply.permissionsVersion, roomVersion: 0, citedOutside: 0 };
    const gate = async (tx: Tx): Promise<Result<void, { code: "held" } | { code: RedoReason }>> => {
      const current = await findPermissionsVersion(tx, auth, run.roomId);
      // The Room is locked, so it is there: the run points at it, and Rooms are never deleted (ADR-0024).
      if (current === undefined) throw new Error("The Room of a run was not found under its lock");
      facts.roomVersion = current;
      // #308, G4: the cited documents against the Room's slices now, under the same lock; #755, those its agent reaches.
      facts.citedOutside = await countOutsideRoomSlices(
        tx,
        auth,
        run.roomId,
        run.agentId,
        marked.filter((source) => source.sourceKind !== "room_memory"),
      );
      const memories = marked.filter((source) => source.sourceKind === "room_memory");
      if (personal && memories.length > 0) {
        const currentMemory = await readRunMemory(deps, auth, run, {}, tx);
        facts.citedOutside += memories.filter(
          (source) => !currentMemory.items.some((item) => matchesMemorySource(source, item)),
        ).length;
      } else {
        facts.citedOutside += await countInvalidMemorySources(deps, auth, run.roomId, memories, tx);
      }
      const decided = checkBeforePost(run, reply, { permissionsVersion: current, citedOutside: facts.citedOutside });
      if (decided.decision === "hold") return err({ code: "held" });
      if (decided.decision === "redo") return err({ code: decided.reason });
      return ok(undefined);
    };
    const output: NewRoomEvent = {
      roomId: run.roomId,
      eventId: replyEventId(run.id),
      type: "message.posted",
      author: { type: "agent", id: run.agentId },
      payload: {
        text,
        replyToSeq: run.triggerSeq,
        ...(cited.citations.length > 0 && { citations: cited.citations }),
        requestedBy: run.requestedBy,
        agentVersion: version.number,
      },
    };
    // #522: the reply is checked before it enters, and its agent's line says so meanwhile.
    const checking = {
      roomId: run.roomId,
      agentId: run.agentId,
      runId: run.id,
      step: "checking_reply" as const,
      startedAtMs: deps.clock.now().getTime(),
    };
    await startAgentStep(deps, checking);
    // #522 review: ended whichever way the post goes, so a failed one leaves no old check over the next attempt.
    let posted: Awaited<ReturnType<typeof appendEvent<PostRefusal>>>;
    try {
      posted = await appendEvent<PostRefusal>(deps, auth, output, {
        // ADR-0026: hold the memory switch before the Room, as admission and workspace disabling do.
        before: async (tx) => {
          // ADR-0169: the conversation's audience is held before the Room, and `runMayAnswer` reads it under the lock.
          if (conversationAgentId !== undefined) await holdTalkAudience(tx, auth, conversationAgentId);
          if (marked.some((source) => source.sourceKind === "room_memory")) {
            await holdWorkspaceRoomMemory(tx, auth);
            // ADR-0112: source membership and validity cannot change between G4 and commit.
            // ADR-0010: lock every involved Room in the same order as workspace membership changes.
            if (personal) {
              const rooms = [
                run.roomId,
                ...marked.flatMap((source) => (source.sourceKind === "room_memory" ? [source.roomId] : [])),
              ];
              for (const roomId of [...new Set(rooms)].sort()) await lockRoom(tx, auth, roomId);
            }
          }
        },
        // Under the Room's lock: a person removed or an agent taken out at the same time is either still there for
        // the whole post or already gone. #387: so is a stop, which posts nothing of the reply.
        authorize: async (tx) => {
          if (await isRunStopped(tx, auth, run.id)) return err({ code: "run_stopped" });
          // #440: the archive stops every run of the Room under this lock, so the stop above answers first; a run of a
          // Room archived without it (#439) still posts nothing there.
          if (await isRoomArchived(tx, auth, run.roomId)) return err({ code: "room_archived" });
          const allowed = await runMayAnswer({ db: tx, logger: deps.logger }, auth, run);
          if (!allowed.ok) return allowed;
          const checked = await gate(tx);
          if (!checked.ok) return checked;
          // ADR-0102: decide the event under the same lock as approvals and replies; retries keep the first choice.
          const existing = await findEventByEventId(tx, auth, run.roomId, output.eventId);
          if (existing) {
            Object.assign(output, { type: existing.type });
          } else if (input.cancelled !== true) {
            const reaction = await reactionForReply(tx, auth, run, input.text);
            if (reaction !== undefined) {
              reacted = true;
              Object.assign(output, {
                type: "reaction.changed",
                payload: { messageSeq: run.triggerSeq, emoji: reaction },
              });
            }
          }
          return ok(undefined);
        },
        change: async (tx) => {
          const moved = await transitionRun(tx, auth, {
            runId: run.id,
            from: "working",
            to: ending.status,
            at: deps.clock.now(),
            outcome: ending.outcome,
            originCollectionIds: origins,
          });
          if (!moved) return err({ code: "run_not_in_state" });
          // #308, ADR-0060: the gate's release commits with the message, once.
          await recordGateDecision(tx, deps, auth, run, { type: "gate.released", redoCount: null, reason: null });
          return ok(undefined);
        },
        // ADR-0097: after the reply in the log, so the next run reads it, and in the commit that ends this run.
        // ADR-0122: the steers the run never read get a run of their own, which reads the reply too.
        after: async (tx) => {
          await queueNextPersonalRun(tx, deps, auth, run);
          await queueUnreadSteersIn(tx, deps, auth, run);
        },
      });
    } finally {
      await endAgentStep(deps, checking);
    }
    if (posted.ok) {
      resent = posted.value.resent;
      // #388 (P12): who asked is told, as of a mention, once; the run's lock checked they still read the Room.
      if (!resent) {
        await announceAttention(deps, auth, run.roomId, "working");
        if (!reacted)
          await announceRunEndTo(deps, auth, {
            roomId: run.roomId,
            seq: posted.value.event.seq,
            userId: run.requestedBy,
          });
      }
    } else {
      switch (posted.error.code) {
        case "requester_lost_access":
        case "agent_not_in_room":
          return endRun(deps, auth, run, posted.error.code);
        // #387: a person stopped the run, and its workflow did not hear it before the post.
        case "run_stopped":
          return endStoppedRun(deps, auth, { runId: run.id });
        // #440: nobody stopped it, and the archived Room takes nothing: it ends with nothing posted.
        case "room_archived":
          return endRun(deps, auth, run, "nothing_posted");
        // #308: only a citation outside the Room holds a reply, in a run its workflow cannot redo.
        case "held":
          return endRun(deps, auth, run, "held", "citation_outside_room");
        case "permissions_changed":
          // ADR-0014: ids and versions, never the reply. The source of the gate's redone decisions.
          deps.logger.info("run redone after permissions changed", {
            runId: toPublicId("run", run.id),
            roomId: toPublicId("room", run.roomId),
            agentId: toPublicId("agent", run.agentId),
            runPermissionsVersion: facts.runVersion,
            roomPermissionsVersion: facts.roomVersion,
            at: "post",
          });
          return err({ code: "permissions_changed" });
        case "citation_outside_room":
          // ADR-0014: ids and a count, never the reply nor what it cites.
          deps.logger.info("run redone after a citation outside the Room", {
            runId: toPublicId("run", run.id),
            roomId: toPublicId("room", run.roomId),
            agentId: toPublicId("agent", run.agentId),
            citedOutside: facts.citedOutside,
          });
          return err({ code: "citation_outside_room" });
        // Another post of the same run, or another step, moved it first: it finished, as read below.
        case "run_not_in_state":
          break;
        // The Room is never deleted (ADR-0024), the run points at it, and the event id is the run's own.
        case "room_not_found":
        case "event_id_conflict":
        case "run_not_found":
          throw new Error(`A run's reply could not be written: ${posted.error.code}`);
        default:
          throw new Error(`A refusal this code does not know: ${JSON.stringify(posted.error satisfies never)}`);
      }
    }
  }
  const finished = await findRun(deps.db, auth, run.id);
  if (finished === undefined || finished.outcome === null) throw new Error("A posted run is not finished");
  await clearConversationReplyBuffers(deps, auth, run.roomId, run.id);
  await launchQueuedPersonalRun(deps, auth, run);
  await launchSteerFallbackRuns(deps, auth, run.id);
  if (finished.outcome !== ending.outcome) return ok({ outcome: finished.outcome, resent: true });
  await recordEnd(deps, auth, run, ending.status);
  if (ending.status === "cancelled") return ok({ outcome: ending.outcome, resent });
  if (resent) {
    // The source of the counter of repeated posts absorbed by the idempotency (#19, observability).
    deps.logger.info("run reply post repeated", { runId: toPublicId("run", run.id) });
  } else {
    // ADR-0014: ids and timings, never the reply. The source of the metric of the time from the mention to the post.
    deps.logger.info("run reply posted", {
      runId: toPublicId("run", run.id),
      roomId: toPublicId("room", run.roomId),
      agentId: toPublicId("agent", run.agentId),
      mentionToPostMs: Math.max(deps.clock.now().getTime() - run.createdAt.getTime(), 0),
      // #250: the sources of the counters of citations and of the marks of refs the run never received.
      citations: cited.citations.length,
      memoryCitations: marked.filter((source) => source.sourceKind === "room_memory").length,
      droppedCitationRefs: cited.dropped,
    });
  }
  // #250: what the worker counts, once, by the post that wrote the message, of a reply that marked a ref: a mark of
  // only refs the run never received counts too, with or without sources.
  if (!resent && (cited.citations.length > 0 || cited.dropped > 0)) {
    return ok({ outcome: "posted", resent, citations: { cited: cited.citations.length, dropped: cited.dropped } });
  }
  return ok({ outcome: "posted", resent });
}

/** The agent's version the run used: its name, as the Room knew it when it was asked, and its number (#435). */
async function agentVersionOf(deps: PostDeps, auth: AuthContext, run: RunRecord) {
  const version = await findAgentVersionById(deps.db, auth, run.agentVersionId);
  // The run's version is in the same workspace by a foreign key, and versions are never deleted.
  if (!version) throw new Error("The agent version of a run was not found");
  return version;
}

/**
 * The `run.state_changed` of a run whose reply was posted, done or cancelled (#37): the run's row moved with the
 * message, and this is the event every reader sees, written once whoever repeats it.
 */
async function recordEnd(
  deps: PostDeps,
  auth: AuthContext,
  run: RunRecord,
  status: (typeof ENDINGS)[keyof typeof ENDINGS]["status"],
): Promise<void> {
  const base = { runId: run.id, agentId: run.agentId, triggerSeq: run.triggerSeq };
  const written = await appendEvent(
    deps,
    auth,
    {
      roomId: run.roomId,
      eventId: stateEventId(run.id, status),
      type: "run.state_changed",
      author: { type: "system" },
      payload:
        status === "done"
          ? { ...base, status }
          : { ...base, status, reason: "partial_posted", requestedBy: run.requestedBy },
    },
    // The system records a change already made (ADR-0030).
    { authorize: async () => ok(undefined) },
  );
  if (!written.ok) throw new Error(`A run's ${status} state could not be written: ${written.error.code}`);
  if (!written.value.resent) {
    deps.logger.info("run state changed", {
      runId: toPublicId("run", run.id),
      roomId: toPublicId("room", run.roomId),
      agentId: toPublicId("agent", run.agentId),
      status,
      outcome: ENDINGS[status === "done" ? "finished" : "cancelled"].outcome,
      // #233: a run launched again by "Try again" says, in each of its lines, the run it repeats.
      ...(run.retryOf !== null && { retryOf: toPublicId("run", run.retryOf) }),
    });
  }
  await stopAgentWriting(deps, { roomId: run.roomId, agentId: run.agentId, runId: run.id });
}

/**
 * ADR-0098, ADR-0010: a proposal is agent output, so this publication port asks the gate under the Room's lock.
 * Its author and private conversation come from the real run. Proposing neither finishes nor parks that run.
 */
async function postCreationProposal(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger">,
  auth: AuthContext,
  input: { runId: string; permissionsVersion: number; eventId: string; proposal: ProposedItem },
): Promise<Result<{ conversationId: string }, { code: "conversation_not_found" | "permissions_changed" }>> {
  const run = await findRun(deps.db, auth, input.runId);
  if (!run) return err({ code: "conversation_not_found" });
  const appended = await appendEvent<{ code: "conversation_not_found" | "permissions_changed" }>(
    deps,
    auth,
    {
      roomId: run.roomId,
      eventId: input.eventId,
      author: { type: "agent", id: run.agentId },
      type: "creation.proposed",
      payload: { proposalId: input.eventId, proposal: input.proposal },
    },
    {
      authorize: async (tx) => {
        const access = await requireRoomAccess({ db: tx, logger: deps.logger }, auth, run.roomId, canReadConversation);
        if (!access.ok) return err({ code: "conversation_not_found" });
        const currentRun = await findRun(tx, auth, run.id);
        // Stryker disable next-line OptionalChaining: the resolved run cannot disappear while its Room is locked; conversation deletion keeps both rows and authorization already rejects it.
        if (currentRun?.status !== "working" || currentRun.permissionsVersion === null || currentRun.stoppedBy !== null)
          return err({ code: "conversation_not_found" });
        const current = await findPermissionsVersion(tx, auth, run.roomId);
        switch (typeof current) {
          case "number": {
            const proposal = { text: input.proposal.instructions, permissionsVersion: input.permissionsVersion };
            const decided = checkBeforePost(currentRun, proposal, { permissionsVersion: current, citedOutside: 0 });
            return decided.decision === "release" ? ok(undefined) : err({ code: "permissions_changed" });
          }
          // Stryker disable next-line ConditionalExpression: successful authorization under appendEvent's Room lock guarantees the row and its non-null version; removing this defensive default changes no result.
          default:
            // Stryker disable next-line CallExpression: the authorized, locked Room necessarily has its version, so this defensive throw is unreachable.
            // Stryker disable next-line StringLiteral: only the error text of the same unreachable missing-version invariant changes.
            throw new Error("The Room of a proposing run was not found under its lock");
        }
      },
    },
  );
  if (!appended.ok) {
    const codes = {
      room_not_found: "conversation_not_found",
      event_id_conflict: "conversation_not_found",
      conversation_not_found: "conversation_not_found",
      permissions_changed: "permissions_changed",
    } as const;
    return err({ code: codes[appended.error.code] });
  }
  return ok({ conversationId: run.roomId });
}

type ProposeError =
  | { code: "forbidden" | "conversation_not_found" | "permissions_changed" }
  | { code: "invalid_proposal"; fields: string[] };

/**
 * Metis puts a proposal in the conversation of the person it answers, with their permissions (ADR-0083): only who may
 * create it gets one, and each id outside their list is dropped and counted. Nothing reaches the Library. `eventId`
 * comes derived from the step of the run that proposes, so a repeated step finds its proposal.
 */
export async function proposeCreation(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger">,
  auth: AuthContext,
  input: { runId: string; permissionsVersion: number; eventId: string; draft: unknown },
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
  const appended = await postCreationProposal(deps, auth, {
    runId: input.runId,
    permissionsVersion: input.permissionsVersion,
    eventId: input.eventId,
    proposal,
  });
  if (!appended.ok) return appended;
  const dropped = asked.size - chosen.length;
  deps.logger.info("creation proposal made", {
    roomId: toPublicId("room", appended.value.conversationId),
    proposalId: toPublicId("proposal", input.eventId),
    workspaceId: toPublicId("workspace", auth.workspaceId),
    userId: toPublicId("user", auth.userId),
    dropped,
  });
  return ok({ proposalId: input.eventId, dropped });
}
