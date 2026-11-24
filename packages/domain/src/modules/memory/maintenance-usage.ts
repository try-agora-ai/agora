import type { Deps } from "../../deps.ts";
import { uuidv7 } from "../../platform/ids.ts";
import type { AgentUsage } from "../../ports/agent-runtime.ts";
import { hasModelCredits, recordModelUsage } from "../billing/index.ts";
import type { MemorySystemActor } from "./admit-room-memory.ts";

/**
 * #1338: the calls to the model of one maintenance or checkpoint step, as usage events of the Room's workspace. The
 * runtime tells each call's usage synchronously, so they are kept as they end and written by `record`, once the step's
 * calls are done, whether it then succeeds or not: each was paid. `attempt`, the Temporal attempt of the step; without
 * one, a fresh id. `mayCall`, asked before each call, records the calls so far and says whether the workspace may
 * still spend: out of credits with the switch on, the step stops before the next call and is taken again later.
 */
export function maintenanceUsage(
  deps: Pick<Deps, "db" | "clock" | "logger" | "billing">,
  actor: MemorySystemActor,
  attempt: string | undefined,
) {
  const execution = attempt ?? uuidv7(deps.clock.now());
  const pending: Array<{ model: string; usage: AgentUsage }> = [];
  let calls = 0;
  return {
    add(model: string, usage: AgentUsage): void {
      pending.push({ model, usage });
    },
    async mayCall(): Promise<boolean> {
      await this.record();
      return hasModelCredits(deps, actor);
    },
    async record(): Promise<void> {
      for (const { model, usage } of pending.splice(0)) {
        calls += 1;
        await recordModelUsage(deps, actor, {
          source: "memory",
          subject: `room_${actor.roomId}`,
          attempt: execution,
          call: calls,
          model,
          usage,
          roomId: actor.roomId,
        });
      }
    },
  };
}
