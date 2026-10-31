import type { AgentResponse } from "@agora/contracts";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { NO_ROOMS, renderApp, SIGNED_IN, USER, WORKSPACE } from "../testing/render-app.tsx";

// #390 (P8): whoever edits an agent picks its Tools in the editor, as design/379-tools draws Edit agent · Tools.

const ATLAS: AgentResponse = {
  id: "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1",
  name: "Atlas",
  description: "Summarizes the Room",
  instructions: "Be brief.",
  model: { id: "gpt-5", name: "GPT-5" },
  version: 3,
  archived: false,
  createdBy: { id: USER.id, name: USER.name },
  editedBy: { id: USER.id, name: USER.name },
  canManage: true,
  tools: [],
  skills: [],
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

const NO_ROOMS_OF_AGENT = { status: 200, body: { rooms: [], otherRooms: 0 } };

/** #431: Save of an agent that exists goes through Review changes. */
async function saveReviewed(form: HTMLElement) {
  fireEvent.click(within(form).getByRole("button", { name: "Save" }));
  const review = await screen.findByRole("dialog", { name: "Review changes" });
  fireEvent.click(within(review).getByRole("button", { name: "Save" }));
}

// fails if: the editor does not offer the workspace's Tools with their audience, does not send the ones picked, or the
// new version does not show them when the editor opens again
it("Edit agent saves the Tools picked, and the new version shows them checked", async () => {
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
      [`/api/agents/${ATLAS.id}/rooms`]: NO_ROOMS_OF_AGENT,
      [`PUT /api/agents/${ATLAS.id}`]: { status: 200, body: saved },
    },
    "/library/agents",
  );

  const form = await editAtlas();
  const tools = await within(form).findByRole("group", { name: "Tools" });
  expect(
    within(tools).getByText(
      "What this agent may use. Picking a tool doesn't put it in every Room: a Room allows it only when its audience is the workspace or one of the Room's Collections.",
    ),
  ).toBeVisible();
  expect(within(tools).getByText("Audience: Product docs")).toBeVisible();
  expect(within(tools).getByText("Audience: Workspace")).toBeVisible();
  expect(within(tools).getByRole("checkbox", { name: /Support desk/ })).not.toBeChecked();
  fireEvent.click(within(tools).getByRole("checkbox", { name: /Linear/ }));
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
  expect(await within(again).findByRole("checkbox", { name: /Linear/ })).toBeChecked();
});

// fails if: the editor of a workspace without Tools leaves the section out, or its empty state does not lead to
// Library → Tools (#647)
it("without Tools in the workspace, the section links to Library → Tools, which leaves the editor", async () => {
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/agents": catalog([ATLAS]),
      "/api/agents/models": MODELS,
      "/api/agents/tools": { status: 200, body: { tools: [] } },
      "/api/agents/skills": { status: 200, body: { skills: [] } },
      "/api/library/tools": { status: 200, body: { tools: [] } },
    },
    "/library/agents",
  );

  const form = await editAtlas();
  const tools = await within(form).findByRole("group", { name: "Tools" });
  expect(await within(tools).findByText(/^No tools in Acme yet\. Add one in/)).toHaveTextContent(
    "No tools in Acme yet. Add one in Library → Tools, then pick it here.",
  );
  expect(within(form).queryByRole("checkbox")).toBeNull();
  const link = within(tools).getByRole("link", { name: "Library → Tools" });
  expect(link).toHaveAttribute("href", "/library/tools");
  fireEvent.click(link);

  await waitFor(() => expect(window.location.pathname).toBe("/library/tools"));
});

// fails if: the empty Tools section links someone who is not an Owner to a page they get Page not found on (#647)
it("for an agent creator who is not an Owner, the empty Tools section says who adds Tools, without a link", async () => {
  renderApp(
    {
      "/api/me": { status: 200, body: { user: USER, workspace: { ...WORKSPACE, role: "member" } } },
      "/api/rooms": NO_ROOMS,
      "/api/agents": catalog([ATLAS]),
      "/api/agents/models": MODELS,
      "/api/agents/tools": { status: 200, body: { tools: [] } },
      "/api/agents/skills": { status: 200, body: { skills: [] } },
    },
    "/library/agents",
  );

  const form = await editAtlas();
  const tools = await within(form).findByRole("group", { name: "Tools" });
  expect(
    await within(tools).findByText(
      "No tools in Acme yet. An Owner adds them in Library → Tools, then you pick them here.",
    ),
  ).toBeVisible();
  expect(within(tools).queryByRole("link")).toBeNull();
});

// fails if: the Tools section does not count the Tools already picked, or the count does not follow a new pick (#647)
it("the Tools section counts the Tools picked", async () => {
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/agents": catalog([{ ...ATLAS, tools: [{ id: LINEAR.id, name: "Linear" }] }]),
      "/api/agents/models": MODELS,
      "/api/agents/tools": { status: 200, body: { tools: [LINEAR, SUPPORT] } },
      "/api/agents/skills": { status: 200, body: { skills: [] } },
    },
    "/library/agents",
  );

  const form = await editAtlas();
  const tools = await within(form).findByRole("group", { name: "Tools" });
  expect(await within(tools).findByText("1 selected")).toBeVisible();
  fireEvent.click(within(tools).getByRole("checkbox", { name: /Support desk/ }));
  expect(within(tools).getByText("2 selected")).toBeVisible();
});

// fails if: the API's refusal of a Tool does not show in the Tools section, or the editor loses the choice
it("a Tool the API refuses shows its message under Tools, and the editor keeps the choice", async () => {
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/agents": catalog([ATLAS]),
      "/api/agents/models": MODELS,
      "/api/agents/tools": { status: 200, body: { tools: [LINEAR] } },
      "/api/agents/skills": { status: 200, body: { skills: [] } },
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
  fireEvent.click(await within(form).findByRole("checkbox", { name: /Linear/ }));
  await saveReviewed(form);

  // The refusal is about a field: the review closes and the editor shows it there.
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  const tools = within(form).getByRole("group", { name: "Tools" });
  expect(await within(tools).findByText("Choose Tools of this workspace that are not retired.")).toBeVisible();
  expect(within(tools).getByRole("checkbox", { name: /Linear/ })).toBeChecked();
});

// fails if: the form drops what the contract says about toolIds, so with more Tools than it allows Save neither calls
// the API nor says why
it("picking more Tools than an agent may have says so under Tools, without saving", async () => {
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
    },
    "/library/agents",
  );

  const form = await editAtlas();
  const tools = await within(form).findByRole("group", { name: "Tools" });
  for (const tool of many)
    fireEvent.click(within(tools).getByRole("checkbox", { name: new RegExp(`^${tool.name}(?!\\d)`) }));
  fireEvent.click(within(form).getByRole("button", { name: "Save" }));

  expect(await within(tools).findByRole("alert")).toHaveTextContent("Choose at most 20 Tools.");
  expect(api.bodies).toEqual([]);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("form", { name: "Edit Atlas" })).toBeVisible();
});
