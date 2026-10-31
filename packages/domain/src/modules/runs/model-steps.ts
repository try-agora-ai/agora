import type { Deps } from "../../deps.ts";
import { endAgentStep, renewAgentStep, startAgentStep } from "../rooms/index.ts";

type LiveDeps = Pick<Deps, "redis" | "clock" | "logger">;
type Step = Parameters<typeof startAgentStep>[1];
type Run = { roomId: string; agentId: string; runId: string };

/** How often a step that goes on renews its entry, well within the entry's minute (ADR-0035). */
const RENEW_EVERY_MS = 20_000;

/**
 * #522 (ADR-0035): the steps a generation shows on its agent's line, from the provider's timing alone, never from
 * what the model writes: waiting for the model from each call until its first token, then writing until the call
 * ends; a generation the gate refused before (`again`) is writing again from each call. Between calls (a tool
 * running) the run shows the tool's own step, if it has one. The steps are written in order, after one another.
 */
export function modelSteps(deps: LiveDeps, run: Run, again: boolean) {
  let current: Step | undefined;
  let renewedAtMs = 0;
  let written: Promise<void> = Promise.resolve();
  const then = (change: () => Promise<void>) => {
    written = written.then(change);
  };
  const move = (kind: "waiting_for_model" | "writing" | "writing_again" | undefined) => {
    const ended = current;
    const startedAtMs = deps.clock.now().getTime();
    const started: Step | undefined = kind && { ...run, step: kind, startedAtMs };
    current = started;
    renewedAtMs = startedAtMs;
    then(async () => {
      if (ended) await endAgentStep(deps, ended);
      if (started) await startAgentStep(deps, started);
    });
  };
  return {
    /** What the provider's timing says; the promise settles once its step is written, for whoever waits for it. */
    onModelTiming(event: "request" | "token" | "end"): Promise<void> {
      if (event === "request") move(again ? "writing_again" : "waiting_for_model");
      else if (event === "token" && current?.step === "waiting_for_model") move("writing");
      else if (event === "end") move(undefined);
      return written;
    },
    /** A sign of life of the model: a step that has gone on for a while keeps its entry. */
    onProgress() {
      const step = current;
      const nowMs = deps.clock.now().getTime();
      if (step === undefined || nowMs - renewedAtMs < RENEW_EVERY_MS) return;
      renewedAtMs = nowMs;
      then(() => renewAgentStep(deps, step));
    },
    /** The generation ended, whichever way: its step goes, once every change before it was written. */
    async end() {
      move(undefined);
      await written;
    },
  };
}
