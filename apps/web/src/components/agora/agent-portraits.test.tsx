import type { AgentResponse } from "@agora/contracts";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, expect, it } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { portraitImages } from "@/testing/portrait-images.ts";
import { USER } from "@/testing/web-fixtures.ts";
import { AgentBuilder } from "./agent-builder.tsx";
import { AgentCatalogItem } from "./agent-catalog-item.tsx";
import { AgentRow } from "./agent-row.tsx";
import { MentionOption } from "./mention-option.tsx";
import { MessageBubble } from "./message-bubble.tsx";
import { PeopleGroup } from "./people-group.tsx";
import { WorkingLine } from "./working-line.tsx";

const ID = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1";
const agent: AgentResponse = {
  id: ID,
  name: "Atlas",
  description: "Summarizes the Room",
  instructions: "Be brief.",
  model: { id: "gpt-5", name: "GPT-5" },
  reasoningLevel: "low",
  version: 1,
  archived: false,
  createdBy: { id: USER.id, name: USER.name },
  editedBy: { id: USER.id, name: USER.name },
  editReason: null,
  canManage: true,
  tools: [],
  skills: [],
  collections: [],
  hiddenCollectionCount: 0,
};
const noop = () => undefined;

beforeEach(() => {
  portraitImages();
});

// fails if: a person's message takes the agent branch or gets a portrait
it("a person's reply keeps a person avatar and initials", () => {
  render(<MessageBubble side="start" actor="person" state="default" authorName="Ada Lovelace" text="Ready." />);
  expect(screen.getByText("AL").closest("[data-slot=avatar]")).toHaveAttribute("data-kind", "person");
  expect(screen.queryByRole("presentation")).toBeNull();
});

// fails if: the compact pinned activity repeats the inline portrait
it("pinned activity keeps the agent name without an inline portrait", () => {
  render(
    <WorkingLine placement="pinned" agents={[{ key: "run_1", agentId: ID, name: "Atlas", text: "is writing…" }]} />,
  );
  expect(screen.getByRole("status", { name: "Agents working" })).toHaveTextContent("Atlas");
  expect(screen.queryByRole("presentation")).toBeNull();
});

// fails if: a draft without a saved identity crashes when its summary tries to choose a portrait
it.each([null, ID])("the editor summary uses a portrait only after the agent has an identity (%s)", async (agentId) => {
  const api = fakeApiFetch({
    "/api/agents": { status: 200, body: { agents: [agent], canCreate: true } },
    "/api/agents/models": { status: 200, body: { models: [{ id: "gpt-5", name: "GPT-5", provider: "openai" }] } },
    "/api/agents/tools": { status: 200, body: { tools: [] } },
    "/api/agents/skills": { status: 200, body: { skills: [] } },
    "/api/collections": { status: 200, body: { collections: [] } },
  });
  render(
    <AgentBuilder
      client={createApiClient({ fetch: api.fetch })}
      agentId={agentId}
      withMetis={false}
      workspaceName="Acme"
      failureText={() => "Unavailable"}
      onSignedOut={noop}
      go={noop}
      guardLeave={noop}
      onTry={async () => null}
      onSaved={noop}
      canOpenTools={false}
    />,
  );
  const name = await screen.findByLabelText("Name");
  fireEvent.change(name, { target: { value: "Atlas" } });
  const summary = within(screen.getByRole("complementary", { name: "Agent summary" }));
  if (agentId === null) {
    expect(summary.getByText("AT")).toBeInTheDocument();
    expect(summary.queryByRole("presentation")).toBeNull();
  } else expect(await summary.findByRole("presentation")).toHaveAttribute("src", "/agent-portraits/10.webp");
});

// fails if: any presentation uses the name, a run id, or no id to choose the same saved agent's face
it.each([
  [
    "Room member",
    () => (
      <AgentRow {...{ agentId: ID }} name="Atlas" archived={false} canRemove={false} busy={false} onRemove={noop} />
    ),
  ],
  ["mention", () => <MentionOption {...{ agentId: ID }} kind="agent" name="Atlas" state="default" />],
  ["Room header", () => <PeopleGroup who="room" people={[]} agents={[{ agentId: ID, name: "Atlas" }]} onOpen={noop} />],
  [
    "reply",
    () => (
      <MessageBubble {...{ agentId: ID }} side="start" actor="agent" state="default" authorName="Atlas" text="Ready." />
    ),
  ],
  ["Library", () => <AgentCatalogItem agent={agent} onOpen={noop} onEdit={noop} onArchive={noop} onRestore={noop} />],
] as const)("%s shows the saved agent's portrait", async (_place, content) => {
  render(content());
  expect(await screen.findByRole("presentation")).toHaveAttribute("src", "/agent-portraits/10.webp");
});
