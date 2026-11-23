import { fromPublicId, toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { CallMediaEvent } from "../../ports/call-media.ts";
import { dangerouslyFindCallById, listCallAgents, setCallAgentPresence } from "./calls.repo.ts";
import { endCallBySystem } from "./end-call.ts";

/**
 * #1214 (ADR-0138): a webhook of the call media, already verified. Who enters and leaves the call is logged by id
 * only; the media server closing the call's room (empty for a while) ends the call. A room of no call of ours, or of
 * a Meet call, changes nothing. #1216 (ADR-0140): an agent of the call entering is `in_call`, and leaving is `left`,
 * whether the voice bridge took it out or fell: the media server sees it, not the bridge. The call goes on without its
 * agents: the people in it are what keeps it.
 */
export async function receiveCallMediaEvent(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger" | "calls" | "callMedia" | "runLauncher">,
  event: CallMediaEvent,
): Promise<void> {
  if (event.kind === "ignored") return;
  const callId = fromPublicId("call", event.room);
  const found = callId === undefined ? undefined : await dangerouslyFindCallById(deps.db, callId);
  if (found?.platform !== "livekit") return;
  const scope = { workspaceId: found.workspaceId };
  switch (event.kind) {
    case "participant_joined":
    case "participant_left":
      // The identity is the participant's public id (`user_…` or `agent_…`), never a name.
      deps.logger.info(event.kind === "participant_joined" ? "call participant joined" : "call participant left", {
        callId: toPublicId("call", found.id),
        participant: event.identity,
      });
      await markAgent(deps, found, event.identity, event.kind === "participant_joined" ? "in_call" : "left");
      return;
    case "room_finished":
      await endCallBySystem(deps, scope, found.id);
      return;
    default:
      return event satisfies never;
  }
}

async function markAgent(
  deps: Pick<Deps, "db">,
  found: { id: string; workspaceId: string },
  identity: string,
  state: "in_call" | "left",
) {
  const agentId = fromPublicId("agent", identity);
  if (agentId === undefined) return;
  const scope = { workspaceId: found.workspaceId };
  const self = (await listCallAgents(deps.db, scope, found.id)).find((one) => one.agentId === agentId);
  if (self !== undefined) await setCallAgentPresence(deps.db, scope, self.id, state);
}
