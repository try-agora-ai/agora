import { fromPublicId, toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { AgentTool, AgentToolOutput, WaitOutcome } from "../../ports/agent-runtime.ts";
import { findAgentSummaries } from "../agents/index.ts";
import {
  endAgentStep,
  findEventBySeq,
  findEventSeqs,
  findPermissionsVersion,
  renewAgentStep,
  startAgentStep,
} from "../rooms/index.ts";
import { readActivityBoard, requestOrders } from "./activity-board.ts";
import { recordToolCall } from "./record-tool-call.ts";
import { replyEventId } from "./run-event-id.ts";
import { findRun, type RunRecord } from "./runs.repo.ts";
import { quoted } from "./search-tool.ts";
import type { RunToolsInput } from "./tool-gateway.ts";

// #385 (P2, E7 of epic #4): `wait_for_run`, by which the agent decides to wait for another run of its Room, asked
// before its own, and goes on with that run's reply. The Tool Gateway (`runTools`) always offers it, so the provider can cache the definition; execution checks whether there is one. It waits inside the model's turn, reading the Postgres: the run keeps its place in the Room's schedule and
// its active time runs (P2), and the turn's heartbeat goes on (ADR-0068).

const WAIT_FOR_RUN = "wait_for_run";

/** What the run tells the model when it may wait: when to, and what it gets back. */
export const WAIT_INSTRUCTIONS = [
  `Only call ${WAIT_FOR_RUN} when an earlier active run by another agent is on the activity board and your reply`,
  "depends on its answer. Call with its",
  "id before you reply. You get its reply, or that it ended without one or is still working, and then you go on",
  "without it. Never wait for a run asked after you.",
].join(" ");

// #385: the fixed texts of a wait that did not get a reply; nothing of the Room but the name of the agent waited for.
const NOT_WAITABLE = "You can wait only for a run of this Room asked before yours: nothing was waited for.";
const WAIT_PERMISSIONS_CHANGED = "The Room's permissions changed while you worked: nothing was waited for.";
const WAIT_LIMIT_REACHED = "The run reached its limit: nothing was waited for.";
const WAIT_ABORTED = "The wait was stopped.";

/** How a run that ended without a reply ended, as the agent waiting for it is told. */
const ENDED_HOW: Record<RunRecord["status"], string> = {
  queued: "",
  working: "",
  awaiting_approval: "",
  done: "its reply did not enter the Room",
  failed: "it failed",
  limit_reached: "it stopped at a limit",
  cancelled: "it was stopped",
};

// #386: a run waiting for the Room's approval of a write has not ended: it goes on once the Room decides (ADR-0069).
const finished = (status: RunRecord["status"]) =>
  status !== "queued" && status !== "working" && status !== "awaiting_approval";

/** Resolves after `ms`, or as soon as `signal` aborts. */
const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });

/**
 * The text of the reply the run posted, read from the Room's log by the reply's own event id; none when it posted
 * nothing whole (the partial text of a stopped run is not a reply).
 */
async function postedReply(deps: Pick<Deps, "db">, auth: AuthContext, run: RunRecord): Promise<string | undefined> {
  if (run.status !== "done" || run.outcome !== "posted") return undefined;
  const eventId = replyEventId(run.id);
  const seq = (await findEventSeqs(deps.db, auth, run.roomId, [eventId])).get(eventId);
  const event = seq === undefined ? undefined : await findEventBySeq(deps.db, auth, run.roomId, seq);
  return event?.type === "message.posted" ? event.payload.text : undefined;
}

/**
 * G1 with the origin `room` (ADR-0059): the reply inside a tag naming the run and its agent. A closing tag inside the
 * reply is broken, so it cannot end the label and write outside it.
 */
const labelled = (run: RunRecord, agent: string, text: string) =>
  `<run_reply source="room" run="${toPublicId("run", run.id)}" agent="${quoted(agent)}">\n${text.replaceAll("</run_reply", "<\\/run_reply")}\n</run_reply>`;

/**
 * `wait_for_run`, always offered in a Room; it only waits for an earlier run of another agent. Each call reads the version of
 * the Room's permissions again, as every tool does (G0, #305); then it accepts only a run of this Room asked before
 * this one (the order of their queued events), which rules out a cycle, and of another agent; then it is a step of the run's limits
 * (ADR-0036). While it waits, the Room sees the agent "waiting for" the other run's agent, and every `runWait.pollMs` it
 * reads the run waited for from the Postgres, until that run ends or `runWait.maxMs` passes.
 */
export async function waitForRunTool(
  deps: Pick<Deps, "db" | "logger" | "redis" | "clock">,
  auth: AuthContext,
  input: RunToolsInput,
): Promise<AgentTool[]> {
  const tool: AgentTool = {
    name: WAIT_FOR_RUN,
    description:
      "Waits until a run of the activity board asked before yours ends, up to 10 minutes, and returns the reply it " +
      "posted in this Room, or that it ended without one or is still working.",
    parameters: { run: { description: "The run's id, as the activity board shows it (run_…)." } },
    async execute(args: Record<string, string>, signal: AbortSignal): Promise<AgentToolOutput> {
      const startedAt = performance.now();
      const ended = async (content: string, outcome: WaitOutcome, waited?: RunRecord): Promise<AgentToolOutput> => {
        const waitedMs = Math.round(performance.now() - startedAt);
        // ADR-0014: ids, how it ended and how long; never the reply waited for.
        deps.logger.info("run tool called", {
          runId: toPublicId("run", input.runId),
          tool: WAIT_FOR_RUN,
          ...(waited && { waitedRunId: toPublicId("run", waited.id) }),
          durationMs: waitedMs,
          outcome,
        });
        await recordToolCall(deps, auth, { runId: input.runId, kind: "wait", toolId: null, operation: null, outcome });
        return { content, resultCount: outcome === "answered" ? 1 : 0, outcome, waitedMs };
      };
      const version = await findPermissionsVersion(deps.db, auth, input.roomId);
      // The run points at its Room by a foreign key, and Rooms are never deleted (ADR-0024).
      if (version === undefined) throw new Error("The Room of a run was not found");
      if (input.permissionsVersion !== null && version !== input.permissionsVersion) {
        input.onPermissionsChanged(version);
        return ended(WAIT_PERMISSIONS_CHANGED, "permissions_changed");
      }
      // #1028: the definition is stable even on an empty board; a pointless call still consumes one step.
      const board = await readActivityBoard(deps.db, auth, input.roomId);
      const own = board.find((run) => run.id === input.runId);
      if (!own || !board.some((run) => run.order < own.order && run.agentId !== own.agentId)) {
        if (!input.step()) return ended(WAIT_LIMIT_REACHED, "limit_reached");
        return ended("There is no run to wait for.", "not_waitable");
      }
      const waitedId = fromPublicId("run", (args.run ?? "").trim());
      const [waited, self] = await Promise.all([
        waitedId === undefined ? undefined : findRun(deps.db, auth, waitedId),
        findRun(deps.db, auth, input.runId),
      ]);
      if (!self) throw new Error("The run of a generation was not found");
      if (!waited || waited.roomId !== self.roomId || waited.agentId === self.agentId) {
        return ended(NOT_WAITABLE, "not_waitable");
      }
      const orders = await requestOrders(deps.db, auth, self.roomId, [waited, self]);
      const [waitedOrder, ownOrder] = [orders.get(waited.id), orders.get(self.id)];
      if (waitedOrder === undefined || ownOrder === undefined || waitedOrder >= ownOrder) {
        return ended(NOT_WAITABLE, "not_waitable");
      }
      if (!input.step()) return ended(WAIT_LIMIT_REACHED, "limit_reached", waited);

      const agent = (await findAgentSummaries(deps.db, auth, [waited.agentId])).get(waited.agentId)?.name ?? "an agent";
      const step = {
        roomId: input.roomId,
        agentId: input.agentId,
        runId: input.runId,
        step: "waiting_for_run" as const,
        agentWaitedFor: waited.agentId,
        startedAtMs: deps.clock.now().getTime(),
      };
      const deadline = startedAt + input.runWait.maxMs;
      let now = waited;
      await startAgentStep(deps, step);
      try {
        while (!finished(now.status)) {
          if (signal.aborted) return ended(WAIT_ABORTED, "aborted", waited);
          const left = deadline - performance.now();
          if (left <= 0) {
            return ended(
              `The run of ${agent} is still working, and the wait is over: go on without it.`,
              "timeout",
              waited,
            );
          }
          await pause(Math.min(input.runWait.pollMs, left), signal);
          input.onProgress();
          await renewAgentStep(deps, step);
          now = (await findRun(deps.db, auth, waited.id)) ?? now;
        }
      } finally {
        await endAgentStep(deps, step);
      }
      const reply = await postedReply(deps, auth, now);
      if (reply !== undefined) return ended(labelled(now, agent, reply), "answered", waited);
      return ended(
        `The run of ${agent} ended without a reply (${ENDED_HOW[now.status]}): go on without it.`,
        "ended",
        waited,
      );
    },
  };
  return [tool];
}
