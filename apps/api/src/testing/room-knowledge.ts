import { AgentResponse } from "@agora/contracts";
import type { createApp } from "../app.ts";
import { expectJson } from "./expect-json.ts";

type App = ReturnType<typeof createApp>;

let agentsMade = 0;

/**
 * #758 (ADR-0082): what linking a Collection to a Room was before the knowledge moved to the agents: the person of
 * `session` makes an agent that knows `collectionIds` and adds it to the Room, which then requires them. The answer of
 * adding it: 201, or the refusal, as the link was refused when an active member does not read one.
 */
export async function bringInOverHttp(
  app: App,
  session: Headers,
  roomId: string,
  collectionIds: string[],
  eventId: string = crypto.randomUUID(),
): Promise<Response> {
  agentsMade += 1;
  const headers = { ...Object.fromEntries(session), "content-type": "application/json" };
  const agent = await expectJson(
    await app.request("/agents", {
      method: "POST",
      headers,
      body: JSON.stringify({
        name: `Keeper ${agentsMade}`,
        description: "Knows the Room's Collections",
        instructions: "Answer in one sentence.",
        model: "test-small",
        collectionIds,
      }),
    }),
    201,
    AgentResponse,
  );
  return app.request(`/rooms/${roomId}/agents`, {
    method: "POST",
    headers,
    body: JSON.stringify({ eventId, agentId: agent.id }),
  });
}
