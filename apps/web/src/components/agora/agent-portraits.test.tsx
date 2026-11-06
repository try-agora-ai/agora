import type { AgentResponse } from "@agora/contracts";
import { render, screen } from "@testing-library/react";
import { beforeEach, expect, it } from "vitest";
import { portraitImages } from "@/testing/portrait-images.ts";
import { USER } from "@/testing/web-fixtures.ts";
import { AgentCatalogItem } from "./agent-catalog-item.tsx";
import { AgentRow } from "./agent-row.tsx";
import { MentionOption } from "./mention-option.tsx";
import { MessageBubble } from "./message-bubble.tsx";
import { PeopleGroup } from "./people-group.tsx";

const ID = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1";
const agent: AgentResponse = {
  id: ID,
  name: "Atlas",
  description: "Summarizes the Room",
  instructions: "Be brief.",
  model: { id: "gpt-5", name: "GPT-5" },
  version: 1,
  archived: false,
  createdBy: USER,
  editedBy: USER,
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
