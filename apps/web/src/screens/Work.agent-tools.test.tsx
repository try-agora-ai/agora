import type { AgentResponse } from "@agora/contracts";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { NO_ROOMS, renderApp, SIGNED_IN, USER } from "../testing/render-app.tsx";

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
  return screen.findByRole("dialog", { name: "Edit agent" });
}

// fails if: the editor does not offer the workspace's Tools with their audience, does not send the ones picked, or the
// new version does not show them when the editor opens again
it("Edit agent saves the Tools picked, and the new version shows them checked", async () => {
  const saved: AgentResponse = { ...ATLAS, version: 4, tools: [{ id: LINEAR.id, name: "Linear" }] };
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/agents": catalog([ATLAS]),
      "/api/agents/models": MODELS,
      "/api/agents/tools": { status: 200, body: { tools: [LINEAR, SUPPORT] } },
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
  fireEvent.click(within(form).getByRole("button", { name: "Save" }));

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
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

// fails if: the editor of a workspace without Tools leaves the section out, or does not say where to add one
it("without Tools in the workspace, the section says to add one in Library → Tools", async () => {
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/agents": catalog([ATLAS]),
      "/api/agents/models": MODELS,
      "/api/agents/tools": { status: 200, body: { tools: [] } },
    },
    "/library/agents",
  );

  const form = await editAtlas();

  expect(
    await within(form).findByText("No tools in Acme yet. Add one in Library → Tools, then pick it here."),
  ).toBeVisible();
  expect(within(form).queryByRole("checkbox")).toBeNull();
});

// fails if: the API's refusal of a Tool does not show in the Tools section, or the form closes and loses the choice
it("a Tool the API refuses shows its message under Tools, and the form keeps the choice", async () => {
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/agents": catalog([ATLAS]),
      "/api/agents/models": MODELS,
      "/api/agents/tools": { status: 200, body: { tools: [LINEAR] } },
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
  fireEvent.click(within(form).getByRole("button", { name: "Save" }));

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
  expect(screen.getByRole("dialog", { name: "Edit agent" })).toBeVisible();
});
