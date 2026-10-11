import { proxyActivities } from "@temporalio/workflow";
import type * as activities from "./activities.ts";

const { callDownstream } = proxyActivities<typeof activities>({ startToCloseTimeout: "30 seconds" });

/** Argumentos e retorno só com ids e contagens, como pede a skill `arquitetura`. */
export async function spikeRun(input: { roomId: string; runId: string }) {
  return await callDownstream({ runId: input.runId });
}
