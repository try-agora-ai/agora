import type { AgentResponse } from "@agora/contracts";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { NO_ROOMS, renderApp, SIGNED_IN, USER, WORKSPACE } from "../testing/render-app.tsx";

// #390 (P8): whoever edits an agent picks its Tools in the editor; #740, in Capabilities and knowledge, from the
// catalog of Add capabilities.

const ATLAS: AgentResponse = {
  id: "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1",
  name: "Atlas",
  description: "Summarizes the Room",
  instructions: "Be brief.",
  model: { id: "gpt-5", name: "GPT-5" },
  reasoningLevel: "low",
  version: 3,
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
const LINEAR = {
  id: "tool_0199e5c2-7f3a-7b4c-8d5e-6f708192a8c1",
  name: "Linear",
  serverUrl: "https://mcp.linear.app/mcp",
  audience: { name: "Product docs" },
};
const SUPPORT = {
  id: "tool_0199e5c2-7f3a-7b4c-8d5e-6f708192a8c2",
  name: "Support desk",
  serverUrl: "https://mcp.support.acme.com/mcp",
  audience: null,
};
const MODELS = { status: 200, body: { models: [{ id: "gpt-5", name: "GPT-5", provider: "openai" }] } };
const catalog = (agents: AgentResponse[]) => ({ status: 200, body: { agents, canCreate: true } });

async function editAtlas() {
  fireEvent.pointerDown(
    within(await screen.findByRole("listitem", { name: "Atlas" })).getByRole("button", { name: "Actions for Atlas" }),
    { button: 0, ctrlKey: false },
  );
  fireEvent.click(await screen.findByRole("menuitem", { name: "Edit" }));
  return screen.findByRole("form", { name: "Edit Atlas" });
}

/** #740: the catalog of Add capabilities, opened from the form. */
async function openCatalog(form: HTMLElement) {
  fireEvent.click(await within(form).findByRole("button", { name: "Add capabilities" }));
  return screen.findByRole("dialog", { name: "Add capabilities" });
}

const block = (form: HTMLElement) => within(form).getByRole("region", { name: "Capabilities and knowledge" });

const NO_ROOMS_OF_AGENT = { status: 200, body: { rooms: [], otherRooms: 0 } };

/** #431: an agent that exists is saved from Review changes. */
async function saveReviewed(form: HTMLElement) {
  fireEvent.click(within(form).getByRole("button", { name: "Review changes" }));
  const review = await screen.findByRole("dialog", { name: "Review changes" });
  fireEvent.click(within(review).getByRole("button", { name: "Save" }));
}

// fails if: the editor does not offer the workspace's Tools with their audience, does not send the ones added, or the
// new version does not show them when the editor opens again
it("Edit agent saves the Tools added, and the new version shows them", async () => {
  const saved: AgentResponse = { ...ATLAS, version: 4, tools: [{ id: LINEAR.id, name: "Linear" }] };
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      // The catalog and the editor, before and after saving.
      "/api/agents": [catalog([ATLAS]), catalog([ATLAS]), catalog([saved]), catalog([saved])],
      "/api/agents/models": MODELS,
      "/api/agents/tools": { status: 200, body: { tools: [LINEAR, SUPPORT] } },
      "/api/agents/skills": { status: 200, body: { skills: [] } },
      "/api/collections": { status: 200, body: { collections: [], canCreate: true } },
      "/api/library/data-sources": { status: 200, body: { dataSources: [] } },
      [`/api/agents/${ATLAS.id}/rooms`]: NO_ROOMS_OF_AGENT,
      [`PUT /api/agents/${ATLAS.id}`]: { status: 200, body: saved },
    },
    "/library/agents",
  );

  const form = await editAtlas();
  const dialog = await openCatalog(form);
  expect(
    within(dialog).getByText(
      "A tool works in a Room only when its audience is the workspace or a Collection this agent knows.",
    ),
  ).toBeVisible();
  expect(within(dialog).getByRole("button", { name: "Linear" })).toHaveTextContent("Audience: Product docs");
  expect(within(dialog).getByRole("button", { name: "Support desk" })).toHaveTextContent("Audience: Workspace");
  fireEvent.click(within(dialog).getByRole("button", { name: "Linear" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Add capabilities (1)" }));
  expect(within(block(form)).getByRole("listitem", { name: "Linear" })).toHaveTextContent("Audience: Product docs");
  await saveReviewed(form);

  await waitFor(() => expect(window.location.pathname).toBe("/library/agents"));
  expect(api.bodies).toEqual([
    {
      name: "Atlas",
      description: "Summarizes the Room",
      instructions: "Be brief.",
      model: "gpt-5",
      toolIds: [LINEAR.id],
    },
  ]);
  const again = await editAtlas();
  expect(await within(again).findByRole("listitem", { name: "Linear" })).toBeVisible();
});

// fails if: the editor of a workspace without Tools nor Skills leaves Add capabilities empty, or it does not lead to
// Library → Tools (#647)
it("without Tools in the workspace, Add capabilities links to Library → Tools, which leaves the editor", async () => {
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/agents": catalog([ATLAS]),
      "/api/agents/models": MODELS,
      "/api/agents/tools": { status: 200, body: { tools: [] } },
      "/api/agents/skills": { status: 200, body: { skills: [] } },
      "/api/collections": { status: 200, body: { collections: [], canCreate: true } },
      "/api/library/data-sources": { status: 200, body: { dataSources: [] } },
      "/api/library/tools": { status: 200, body: { tools: [] } },
    },
    "/library/agents",
  );

  const form = await editAtlas();
  const dialog = await openCatalog(form);
  expect(within(dialog).getByText(/^No skills or tools in Acme yet\. Create them in/)).toHaveTextContent(
    "No skills or tools in Acme yet. Create them in Library → Skills and Library → Tools, then add them here.",
  );
  const link = within(dialog).getByRole("link", { name: "Library → Tools" });
  expect(link).toHaveAttribute("href", "/library/tools");
  fireEvent.click(link);

  await waitFor(() => expect(window.location.pathname).toBe("/library/tools"));
});

// fails if: an empty Add capabilities links someone who is not an Owner to a page they get Page not found on (#647)
it("for an agent creator who is not an Owner, an empty Add capabilities says who adds them, without a link", async () => {
  renderApp(
    {
      "/api/me": { status: 200, body: { user: USER, workspace: { ...WORKSPACE, role: "member" } } },
      "/api/rooms": NO_ROOMS,
      "/api/agents": catalog([ATLAS]),
      "/api/agents/models": MODELS,
      "/api/agents/tools": { status: 200, body: { tools: [] } },
      "/api/agents/skills": { status: 200, body: { skills: [] } },
      "/api/collections": { status: 200, body: { collections: [], canCreate: true } },
      "/api/library/data-sources": { status: 200, body: { dataSources: [] } },
    },
    "/library/agents",
  );

  const form = await editAtlas();
  const dialog = await openCatalog(form);
  expect(within(dialog).getByText("No skills or tools in Acme yet. An Owner adds them in the Library.")).toBeVisible();
  expect(within(dialog).queryByRole("link")).toBeNull();
});

// fails if: the Tools the agent has are not shown as cards, or a Tool added does not join them (#740)
it("the agent's Tools show as cards, and one added joins them", async () => {
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/agents": catalog([{ ...ATLAS, tools: [{ id: LINEAR.id, name: "Linear" }] }]),
      "/api/agents/models": MODELS,
      "/api/agents/tools": { status: 200, body: { tools: [LINEAR, SUPPORT] } },
      "/api/agents/skills": { status: 200, body: { skills: [] } },
      "/api/collections": { status: 200, body: { collections: [], canCreate: true } },
      "/api/library/data-sources": { status: 200, body: { dataSources: [] } },
    },
    "/library/agents",
  );

  const form = await editAtlas();
  expect(await within(form).findByRole("listitem", { name: "Linear" })).toBeVisible();
  const dialog = await openCatalog(form);
  expect(within(dialog).queryByRole("button", { name: "Linear" })).toBeNull();
  fireEvent.click(within(dialog).getByRole("button", { name: "Support desk" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Add capabilities (1)" }));
  expect(
    within(within(block(form)).getByRole("list", { name: "Capabilities of this agent" }))
      .getAllByRole("listitem")
      .map((item) => item.getAttribute("aria-label")),
  ).toEqual(["Linear", "Support desk"]);
});

// fails if: the API's refusal of a Tool does not show in Capabilities and knowledge, or the editor loses the choice
it("a Tool the API refuses shows its message in the block, and the editor keeps the choice", async () => {
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/agents": catalog([ATLAS]),
      "/api/agents/models": MODELS,
      "/api/agents/tools": { status: 200, body: { tools: [LINEAR] } },
      "/api/agents/skills": { status: 200, body: { skills: [] } },
      "/api/collections": { status: 200, body: { collections: [], canCreate: true } },
      "/api/library/data-sources": { status: 200, body: { dataSources: [] } },
      [`/api/agents/${ATLAS.id}/rooms`]: NO_ROOMS_OF_AGENT,
      [`PUT /api/agents/${ATLAS.id}`]: {
        status: 422,
        body: {
          type: "about:blank",
          title: "A Tool is not available",
          status: 422,
          code: "validation_failed",
          detail: "toolIds: Choose Tools of this workspace that are not retired.",
        },
      },
    },
    "/library/agents",
  );

  const form = await editAtlas();
  const dialog = await openCatalog(form);
  fireEvent.click(within(dialog).getByRole("button", { name: "Linear" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Add capabilities (1)" }));
  await saveReviewed(form);

  // The refusal is about a field: the review closes and the editor shows it there.
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Review changes" })).toBeNull());
  expect(await within(block(form)).findByText("Choose Tools of this workspace that are not retired.")).toBeVisible();
  expect(within(block(form)).getByRole("listitem", { name: "Linear" })).toBeVisible();
});

// fails if: the form drops what the contract says about toolIds, so with more Tools than it allows Save neither calls
// the API nor says why
it("adding more Tools than an agent may have says so in the block, without saving", async () => {
  const many = Array.from({ length: 21 }, (_, i) => ({
    ...SUPPORT,
    id: `tool_0199e5c2-7f3a-7b4c-8d5e-6f70819${String(i).padStart(5, "0")}`,
    name: `Tool ${i + 1}`,
  }));
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/agents": catalog([ATLAS]),
      "/api/agents/models": MODELS,
      "/api/agents/tools": { status: 200, body: { tools: many } },
      "/api/agents/skills": { status: 200, body: { skills: [] } },
      "/api/collections": { status: 200, body: { collections: [], canCreate: true } },
      "/api/library/data-sources": { status: 200, body: { dataSources: [] } },
    },
    "/library/agents",
  );

  const form = await editAtlas();
  const dialog = await openCatalog(form);
  for (const tool of many) fireEvent.click(within(dialog).getByRole("button", { name: tool.name }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Add capabilities (21)" }));
  fireEvent.click(within(form).getByRole("button", { name: "Review changes" }));

  expect(await within(block(form)).findByRole("alert")).toHaveTextContent("Choose at most 20 Tools.");
  expect(api.bodies).toEqual([]);
  expect(screen.queryByRole("dialog", { name: "Review changes" })).toBeNull();
  expect(screen.getByRole("form", { name: "Edit Atlas" })).toBeVisible();
});
