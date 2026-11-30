import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { ToolAccessLevels } from "./tool-access-levels.tsx";

// ADR-0168: each agent's access level on a Tool, three choices per row, which an Owner changes at once.

const TOOL = "tool_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1";
const ATLAS = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e1";
const SCOUT = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e2";
const ACCESS = `/api/library/tools/${TOOL}/access`;
const SET_ATLAS = `PUT /api/library/tools/${TOOL}/access/${ATLAS}`;
const levels = (atlas: string | null, scout: string | null) => ({
  status: 200,
  body: {
    items: [
      { agent: { id: ATLAS, name: "Atlas" }, tool: { id: TOOL, name: "Linear" }, level: atlas },
      { agent: { id: SCOUT, name: "Scout" }, tool: { id: TOOL, name: "Linear" }, level: scout },
    ],
  },
});

function renderLevels(routes: Parameters<typeof fakeApiFetch>[0]) {
  const api = fakeApiFetch(routes);
  render(
    <ToolAccessLevels
      client={createApiClient({ fetch: api.fetch })}
      by={{ toolId: TOOL }}
      failureText={() => "Agora didn't answer."}
      onSignedOut={() => undefined}
    />,
  );
  return api;
}

// fails if: a row does not show the agent's level, a change is not sent at once as the level chosen, or an agent
// whose version does not have the Tool offers a level
it("shows each agent's level, sends a change at once, and says which agents do not have the Tool", async () => {
  const api = renderLevels({ [ACCESS]: levels("read_write", null), [SET_ATLAS]: { status: 204, body: null } });

  const atlas = await screen.findByRole("radiogroup", { name: "Access of Atlas" });
  expect(within(atlas).getByRole("radio", { name: "Read and write" })).toBeChecked();
  expect(screen.queryByRole("radiogroup", { name: "Access of Scout" })).toBeNull();
  expect(screen.getByText("Scout doesn't have Linear: give it in the agent's editor.")).toBeInTheDocument();

  fireEvent.click(within(atlas).getByRole("radio", { name: "Read only" }));

  await waitFor(() => expect(api.bodies).toEqual([{ level: "read_only" }]));
  expect(within(atlas).getByRole("radio", { name: "Read only" })).toBeChecked();
});

// fails if: a refused change keeps showing the level that was not saved, or says nothing
it("a change the API refuses goes back to the level kept and says why", async () => {
  renderLevels({
    [ACCESS]: levels("ask", "ask"),
    [SET_ATLAS]: { status: 404, body: { type: "about:blank", title: "Not found", status: 404, code: "not_found" } },
  });
  const atlas = await screen.findByRole("radiogroup", { name: "Access of Atlas" });

  fireEvent.click(within(atlas).getByRole("radio", { name: "Read and write" }));

  expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't change the access of Atlas.");
  expect(within(atlas).getByRole("radio", { name: "Ask for approval" })).toBeChecked();
});

// fails if: on the screen after connecting, a level chosen goes to the API before the screen confirms it (ADR-0168)
it("with a draft, a change is only kept on the screen and handed over, never sent", async () => {
  const api = fakeApiFetch({ [ACCESS]: levels("read_write", null) });
  const drafts: unknown[] = [];
  render(
    <ToolAccessLevels
      client={createApiClient({ fetch: api.fetch })}
      by={{ toolId: TOOL }}
      failureText={() => "Agora didn't answer."}
      onSignedOut={() => undefined}
      onDraft={(change) => drafts.push(change)}
    />,
  );
  const atlas = await screen.findByRole("radiogroup", { name: "Access of Atlas" });

  fireEvent.click(within(atlas).getByRole("radio", { name: "Ask for approval" }));

  expect(within(atlas).getByRole("radio", { name: "Ask for approval" })).toBeChecked();
  expect(drafts).toEqual([{ agentId: ATLAS, toolId: TOOL, level: "ask" }]);
  expect(api.requests).toEqual([`GET ${ACCESS}`]);
});
