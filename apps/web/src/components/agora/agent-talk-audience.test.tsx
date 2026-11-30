import { TalkAudienceBody, type TalkAudienceResponse } from "@agora/contracts";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { AgentTalkAudience } from "./agent-talk-audience.tsx";

// ADR-0169: "Who can talk to this agent", on the agent's page: read by whoever sees the agent, changed by who manages it.

const ID = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1";
const PATH = `/api/agents/${ID}/talk-audience`;
const BEA = { id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b2", name: "Bea" };
const SALES = { id: "group_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1", name: "Sales" };
const EVERYONE: TalkAudienceResponse = {
  kind: "workspace",
  people: [],
  groups: [],
  canChange: true,
  choices: { people: [BEA], groups: [SALES] },
};

function renderAudience(routes: Parameters<typeof fakeApiFetch>[0]) {
  const api = fakeApiFetch(routes);
  render(
    <AgentTalkAudience
      client={createApiClient({ fetch: api.fetch })}
      agentId={ID}
      agentName="Oracle"
      failureText={() => "Could not reach Agora."}
      onSignedOut={() => undefined}
    />,
  );
  return api;
}

// fails if: who manages the agent cannot narrow it to a person and a group, or the body sent is not the contract's
it("who manages the agent narrows who talks to it to chosen people and groups", async () => {
  const chosen: TalkAudienceResponse = { ...EVERYONE, kind: "chosen", people: [BEA], groups: [SALES] };
  const api = renderAudience({
    [PATH]: { status: 200, body: EVERYONE },
    [`PUT ${PATH}`]: { status: 200, body: chosen },
  });
  expect(await screen.findByText("Everyone in the workspace can talk to Oracle.")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Change" }));
  fireEvent.click(screen.getByRole("radio", { name: "Chosen people and groups" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Bea" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Sales" }));
  fireEvent.click(screen.getByRole("button", { name: "Save" }));

  expect(await screen.findByText("Bea, Sales")).toBeTruthy();
  expect(TalkAudienceBody.parse(api.bodies[0])).toEqual({ kind: "chosen", userIds: [BEA.id], groupIds: [SALES.id] });
});

// fails if: someone who does not manage the agent is offered to change who talks to it
it("whoever does not manage the agent only reads who talks to it", async () => {
  renderAudience({
    [PATH]: { status: 200, body: { ...EVERYONE, kind: "chosen", groups: [SALES], canChange: false, choices: null } },
  });
  expect(await screen.findByText("Sales")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Change" })).toBeNull();
});

// fails if: a refused change is lost without a word, or leaves the form as if saved
it("a refused change says why and keeps the choices", async () => {
  renderAudience({
    [PATH]: { status: 200, body: EVERYONE },
    [`PUT ${PATH}`]: {
      status: 422,
      body: {
        type: "about:blank",
        status: 422,
        code: "validation_failed",
        title: "A group is not available",
        detail: "groupIds: Choose groups of this workspace that were not removed.",
      },
    },
  });
  fireEvent.click(await screen.findByRole("button", { name: "Change" }));
  fireEvent.click(screen.getByRole("radio", { name: "Chosen people and groups" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Sales" }));
  fireEvent.click(screen.getByRole("button", { name: "Save" }));

  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Choose groups of this workspace"));
  expect(screen.getByRole("checkbox", { name: "Sales", checked: true })).toBeTruthy();
});
