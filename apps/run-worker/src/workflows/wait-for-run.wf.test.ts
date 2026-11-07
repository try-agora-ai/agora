import { type RunRequest, roomScheduleWorkflowId, toPublicId } from "@agora/contracts";
import {
  type AgentRuntime,
  AgentRuntimeError,
  type AuthContext,
  createTemporalRunLauncher,
  listRoomEvents,
  queueRuns,
  readRoomLiveState,
} from "@agora/domain";
import { FakeAgentRuntime, makeTestDeps, roomWithAgents } from "@agora/domain/testing";
import type { TestWorkflowEnvironment } from "@temporalio/testing";
import { afterAll, beforeAll, expect, it } from "vitest";
import { runWorkerFor, startTemporal } from "../testing/temporal.ts";

// #385, step 4 of the demonstration of epic #4: "@Analista gets the numbers and @Redator writes the summary". Both
// start together; the Redator waits for the Analista's run on its own, and replies after it, with its numbers. Against
// Temporal's development server, with a faked model.

type TestDeps = ReturnType<typeof makeTestDeps>;
type AgentRuntimeInput = Parameters<AgentRuntime["reply"]>[0];
type AgentReply = Awaited<ReturnType<AgentRuntime["reply"]>>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const ZERO = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 0, costUsd: 0 };

let env: TestWorkflowEnvironment;
let launcher: ReturnType<typeof createTemporalRunLauncher>;
beforeAll(async () => {
  env = await startTemporal();
  launcher = createTemporalRunLauncher({ address: env.address, namespace: env.namespace ?? "default" });
});
afterAll(async () => {
  await launcher?.close();
  await env?.teardown();
});

/** Ada's Room with the Analista and the Redator, both mentioned in one message, the Analista first. */
async function twoRuns(deps: TestDeps): Promise<{ owner: AuthContext; analista: RunRequest; redator: RunRequest }> {
  const { owner, roomId, agentIds, requestSeq } = await roomWithAgents(deps, ada, ["Analista", "Redator"]);
  const runs = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds });
  const [analista, redator] = runs.map((run) => ({
    runId: run.runId,
    roomId,
    agentId: run.agentId,
    workspaceId: owner.workspaceId,
    requestedBy: owner.userId,
    role: owner.role,
  }));
  if (!analista || !redator) throw new Error("the runs were not queued");
  return { owner, analista, redator };
}

/**
 * The Redator's model: it waits for `runId` with `wait_for_run` when the run offers it, and writes the number it read,
 * or that it has none; one call to the model before the tool and one after, as the pi adapter counts them.
 */
function redatorWaitingFor(runId: string): AgentRuntime {
  return {
    readsImages: () => false,
    contextWindow: () => undefined,
    async reply(input: AgentRuntimeInput): Promise<AgentReply> {
      const wait = input.tools?.find((tool) => tool.name === "wait_for_run");
      let read = "";
      if (wait) {
        input.afterModelCall(ZERO);
        read = (await wait.execute({ run: toPublicId("run", runId) }, input.signal)).content;
        input.mayCallModelAgain();
      }
      input.afterModelCall(ZERO);
      const [number] = read.match(/\b\d+ million\b/) ?? ["no numbers"];
      return { kind: "finished", text: `Summary for the board: revenue ${number}.`, usage: ZERO };
    },
  };
}

/** Resolves once the Room shows the Redator's agent waiting for the Analista's. */
async function untilWaiting(deps: TestDeps, redator: RunRequest, analista: RunRequest): Promise<void> {
  await expect
    .poll(async () => (await readRoomLiveState(deps, analista.roomId)).typing, { timeout: 30_000 })
    .toContainEqual({
      type: "agent",
      id: redator.agentId,
      step: { kind: "waiting_for_run", agentId: analista.agentId, startedAtMs: expect.any(Number) },
    });
}

/** Each agent's model, told apart by its instructions (`roomWithAgents`). */
const byAgent = (models: Record<string, AgentRuntime>): AgentRuntime => ({
  readsImages: () => false,
  contextWindow: () => undefined,
  reply(input) {
    const name = Object.keys(models).find((each) => input.systemPrompt.includes(`You are ${each}.`));
    const model = name === undefined ? undefined : models[name];
    if (!model) throw new Error("no model for this agent");
    return model.reply(input);
  },
});

// fails if: the Redator is not offered wait_for_run, the Room does not see it waiting for the Analista, or its reply
// is posted before the Analista's, without the number the Analista posted
it("the Redator waits for the Analista's run, the Room sees it waiting, and its reply uses the Analista's numbers", async () => {
  const deps = makeTestDeps();
  const { owner, analista, redator } = await twoRuns(deps);
  const numbers = Promise.withResolvers<void>();
  const runtime = byAgent({
    Analista: new FakeAgentRuntime().willReplyAfter(numbers.promise, "Revenue was 42 million this quarter."),
    Redator: redatorWaitingFor(analista.runId),
  });
  const worker = await runWorkerFor(env, runtime, { deps, settings: { runWait: { pollMs: 50, maxMs: 600_000 } } });

  await worker.runUntil(async () => {
    await launcher.launch(analista);
    await launcher.launch(redator);
    await untilWaiting(deps, redator, analista);
    numbers.resolve();
    // ADR-0066: the Room's schedule ends once its runs ended and nothing waits.
    await env.client.workflow.getHandle(roomScheduleWorkflowId(analista.roomId)).result();
  });

  const log = await listRoomEvents(deps, owner, { roomId: analista.roomId, limit: 50 });
  if (!log.ok) throw new Error(log.error.code);
  const replies = log.value.events.flatMap((event) =>
    event.type === "message.posted" && event.author.type === "agent" ? [event.payload.text] : [],
  );
  expect(replies).toEqual(["Revenue was 42 million this quarter.", "Summary for the board: revenue 42 million."]);
});

// fails if: a run whose awaited run fails keeps waiting, ends without posting, or posts without being told the other
// ended without a reply (P2: it goes on without it)
it("when the Analista's run fails, the Redator is told it ended without a reply and posts without its numbers", async () => {
  const deps = makeTestDeps();
  const { owner, analista, redator } = await twoRuns(deps);
  const told: string[] = [];
  const redatorModel = redatorWaitingFor(analista.runId);
  // The Analista's model refuses the request only once the Redator waits, so the Redator's board has its run.
  const waiting = Promise.withResolvers<void>();
  const runtime = byAgent({
    Analista: {
      readsImages: () => false,
      contextWindow: () => undefined,
      reply: async () => {
        await waiting.promise;
        throw new AgentRuntimeError("fake failure 400", { retryable: false, status: 400 });
      },
    },
    Redator: {
      readsImages: () => false,
      contextWindow: () => undefined,
      reply: async (input) =>
        redatorModel.reply({
          ...input,
          tools: input.tools?.map((tool) => ({
            ...tool,
            execute: async (args: Record<string, string>, signal: AbortSignal) => {
              const output = await tool.execute(args, signal);
              told.push(output.content);
              return output;
            },
          })),
        }),
    },
  });
  const worker = await runWorkerFor(env, runtime, { deps, settings: { runWait: { pollMs: 50, maxMs: 600_000 } } });

  await worker.runUntil(async () => {
    await launcher.launch(analista);
    await launcher.launch(redator);
    await untilWaiting(deps, redator, analista);
    waiting.resolve();
    await env.client.workflow.getHandle(roomScheduleWorkflowId(analista.roomId)).result();
  });

  expect(told).toEqual(["The run of Analista ended without a reply (it failed): go on without it."]);
  const log = await listRoomEvents(deps, owner, { roomId: analista.roomId, limit: 50 });
  if (!log.ok) throw new Error(log.error.code);
  const replies = log.value.events.flatMap((event) =>
    event.type === "message.posted" && event.author.type === "agent" ? [event.payload.text] : [],
  );
  expect(replies).toEqual(["Summary for the board: revenue no numbers."]);
});
