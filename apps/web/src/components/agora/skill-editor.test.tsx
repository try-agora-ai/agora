import type { SkillResponse } from "@agora/contracts";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { SkillEditor } from "./skill-editor.tsx";

// #644 and ADR-0082: the editor of a Skill offers the workspace's Tools, and only them: a Skill has no Collections.

const toolOf = (id: string, name: string) => ({
  id,
  name,
  serverUrl: "https://mcp.linear.app/mcp",
  authMethod: "api_key",
  accountMode: "shared",
  connectedAccounts: 0,
  audience: null,
  account: { name: "agora-bot@acme.com" },
  connectedBy: { id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a4b2", name: "Ana Lima" },
  connectedAt: "2026-10-25T13:14:00.000Z",
  needsReconnecting: false,
  needsReconnectingSince: null,
  operations: [],
});
const LINEAR = toolOf("tool_0199e5c2-7f3a-7b4c-8d5e-6f708192a8c1", "Linear");
const TRACKER = toolOf("tool_0199e5c2-7f3a-7b4c-8d5e-6f708192a8c2", "Tracker");

const RESEARCH: SkillResponse = {
  id: "skill_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1",
  name: "Customer research",
  description: "",
  whenToUse: "Use when asked.",
  instructions: "Be brief.",
  version: 1,
  archived: false,
  editedAt: "2026-10-31T09:00:00.000Z",
  tools: [{ id: LINEAR.id, name: "Linear" }],
  usedBy: [],
};

function renderEditor(routes: Parameters<typeof fakeApiFetch>[0], skill: SkillResponse | null = null) {
  const api = fakeApiFetch(routes);
  const saved: SkillResponse[] = [];
  render(
    <SkillEditor
      client={createApiClient({ fetch: api.fetch })}
      skill={skill}
      failureText={() => "Could not reach Agora."}
      onSignedOut={() => undefined}
      onClose={() => undefined}
      onSaved={(each) => saved.push(each)}
    />,
  );
  return { api, saved };
}

const tools = () => screen.getByRole("group", { name: /^Tools/ });

function fillNew() {
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Customer research" } });
  fireEvent.change(screen.getByLabelText("When to use"), { target: { value: "Use when asked." } });
  fireEvent.change(screen.getByLabelText("Instructions"), { target: { value: "Be brief." } });
}

// fails if: the editor offers anything but the Tools, a Tool does not turn on and off with its count, the review does
// not name the Tools chosen, in the order chosen, or the save does not send them
it("a new Skill picks Tools from the workspace's, reviews them by name and sends them", async () => {
  const held = Promise.withResolvers<{ status: number; body: unknown }>();
  const { api, saved } = renderEditor({
    "/api/library/tools": held.promise,
    "POST /api/library/skills": { status: 201, body: RESEARCH },
  });

  expect(tools().querySelector('[data-slot="skeleton"]')).toBeInTheDocument();
  held.resolve({ status: 200, body: { tools: [LINEAR, TRACKER] } });
  const list = await screen.findByRole("list", { name: "Tools of the workspace" });
  expect(
    screen.getByText("Picking a Tool doesn't grant access: a Room uses it only when it already allows it."),
  ).toBeVisible();
  expect(screen.queryByText(/Collection/)).toBeNull();
  expect(within(tools()).queryByText("No Tools in the workspace yet.")).toBeNull();
  expect(tools().querySelector('[data-slot="skeleton"]')).toBeNull();
  fireEvent.click(within(list).getByRole("checkbox", { name: /Tracker/ }));
  fireEvent.click(within(list).getByRole("checkbox", { name: /Linear/ }));
  expect(within(tools()).getByText("2 selected")).toBeVisible();
  fireEvent.click(within(list).getByRole("checkbox", { name: /Tracker/ }));
  expect(within(tools()).getByText("1 selected")).toBeVisible();
  expect(within(list).getByRole("checkbox", { name: /Linear/ })).toBeChecked();
  expect(within(list).getByRole("checkbox", { name: /Tracker/ })).not.toBeChecked();
  fireEvent.click(within(list).getByRole("checkbox", { name: /Tracker/ }));
  fillNew();
  fireEvent.click(screen.getByRole("button", { name: "Review configuration" }));

  expect((await screen.findByText("Tools")).nextElementSibling).toHaveTextContent(/^Linear, Tracker$/);
  fireEvent.click(screen.getByRole("button", { name: "Create skill" }));
  await waitFor(() => expect(saved).toHaveLength(1));
  expect(api.bodies).toEqual([
    {
      name: "Customer research",
      description: "",
      whenToUse: "Use when asked.",
      instructions: "Be brief.",
      toolIds: [LINEAR.id, TRACKER.id],
    },
  ]);
});

// fails if: more Tools than a Skill takes leave the editor, or the error is not shown at the Tools
it("more than 20 Tools are refused at the Tools before any review", async () => {
  const many = Array.from({ length: 21 }, (_, i) =>
    toolOf(`tool_0199e5c2-7f3a-7b4c-8d5e-${String(i).padStart(12, "0")}`, `Tool ${i}`),
  );
  const { api } = renderEditor({ "/api/library/tools": { status: 200, body: { tools: many } } });

  const list = await screen.findByRole("list", { name: "Tools of the workspace" });
  for (const box of within(list).getAllByRole("checkbox")) fireEvent.click(box);
  fillNew();
  fireEvent.click(screen.getByRole("button", { name: "Review configuration" }));

  expect(within(tools()).getByRole("alert")).toHaveTextContent("Choose at most 20 Tools.");
  expect(screen.queryByRole("heading", { name: "Review skill" })).toBeNull();
  expect(api.bodies).toEqual([]);
});

// fails if: choosing a Tool clears the error of another field
it("choosing a Tool keeps the error of a text field", async () => {
  renderEditor({ "/api/library/tools": { status: 200, body: { tools: [LINEAR] } } });

  const list = await screen.findByRole("list", { name: "Tools of the workspace" });
  fireEvent.click(screen.getByRole("button", { name: "Review configuration" }));
  expect(screen.getByLabelText("Name")).toHaveAttribute("aria-invalid", "true");
  fireEvent.click(within(list).getByRole("checkbox", { name: /Linear/ }));

  expect(screen.getByLabelText("Name")).toHaveAttribute("aria-invalid", "true");
});

// fails if: a space typed at the end of a field counts as a change of the Skill (#431)
it("a space at the end of a field is not a change", async () => {
  renderEditor({ "/api/library/tools": { status: 200, body: { tools: [] } } }, RESEARCH);

  await within(tools()).findByText("No Tools in the workspace yet.");
  fireEvent.change(screen.getByLabelText("Instructions"), { target: { value: "Be brief. " } });

  expect(screen.getByRole("button", { name: "Review changes" })).toBeDisabled();
});

// fails if: a Skill without Tools reviews them as anything but "None"
it("a new Skill without Tools reviews them as None", async () => {
  renderEditor({ "/api/library/tools": { status: 200, body: { tools: [LINEAR] } } });

  await screen.findByRole("list", { name: "Tools of the workspace" });
  fillNew();
  fireEvent.click(screen.getByRole("button", { name: "Review configuration" }));

  expect((await screen.findByText("Tools")).nextElementSibling).toHaveTextContent(/^None$/);
});

// fails if: a workspace without Tools shows an empty list or an error instead of saying so
it("a workspace without Tools says so", async () => {
  renderEditor({ "/api/library/tools": { status: 200, body: { tools: [] } } });

  expect(await within(tools()).findByText("No Tools in the workspace yet.")).toBeVisible();
  expect(screen.queryByRole("list", { name: "Tools of the workspace" })).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
});

// fails if: a failed reading of the Tools shows an empty list instead of saying the Skill keeps its own
it("a failed reading of the Tools says the Skill keeps the ones it has", async () => {
  renderEditor({ "/api/library/tools": { status: 503, body: {} } });

  expect(await within(tools()).findByRole("alert")).toHaveTextContent(
    "Couldn't read the Tools of the workspace. Close and try again; the skill keeps the ones it has.",
  );
  expect(within(tools()).queryByText("No Tools in the workspace yet.")).toBeNull();
});

// fails if: taking a Tool away from a Skill is not reviewed by its name
it("an edit that takes a Tool away reviews it by name", async () => {
  renderEditor({ "/api/library/tools": { status: 200, body: { tools: [LINEAR, TRACKER] } } }, RESEARCH);

  const list = await screen.findByRole("list", { name: "Tools of the workspace" });
  fireEvent.click(within(list).getByRole("checkbox", { name: /Linear/ }));
  fireEvent.click(screen.getByRole("button", { name: "Review changes" }));

  expect(
    within(await screen.findByRole("list", { name: "What changed" }))
      .getAllByRole("listitem")
      .map((item) => item.textContent),
  ).toEqual(["ToolsRemoved: Linear"]);
});

// fails if: a refusal of the API about a field is not shown at that field, back in the editor, or a Tool's refusal
// stays after the person changes the Tools
it.each([
  { field: "name", at: () => screen.getByLabelText("Name") },
  { field: "description", at: () => screen.getByLabelText("Description") },
  { field: "whenToUse", at: () => screen.getByLabelText("When to use") },
  { field: "instructions", at: () => screen.getByLabelText("Instructions") },
])("a refusal about $field is shown at that field", async ({ field, at }) => {
  renderEditor({
    "/api/library/tools": { status: 200, body: { tools: [] } },
    "POST /api/library/skills": {
      status: 422,
      body: {
        type: "about:blank",
        title: "Refused",
        status: 422,
        code: "validation_failed",
        detail: `${field}: Not this.`,
      },
    },
  });

  await within(tools()).findByText("No Tools in the workspace yet.");
  fillNew();
  fireEvent.click(screen.getByRole("button", { name: "Review configuration" }));
  fireEvent.click(await screen.findByRole("button", { name: "Create skill" }));

  await waitFor(() => expect(at()).toHaveAttribute("aria-invalid", "true"));
  expect(document.getElementById(`skill-${field}-hint`)).toHaveTextContent("Not this.");
});

it("a refusal about the Tools is shown at the Tools, and choosing one clears it", async () => {
  renderEditor({
    "/api/library/tools": { status: 200, body: { tools: [LINEAR] } },
    "POST /api/library/skills": {
      status: 422,
      body: {
        type: "about:blank",
        title: "A Tool is not available",
        status: 422,
        code: "validation_failed",
        detail: "toolIds: Choose Tools of this workspace that are not retired.",
      },
    },
  });

  const list = await screen.findByRole("list", { name: "Tools of the workspace" });
  fireEvent.click(within(list).getByRole("checkbox", { name: /Linear/ }));
  fillNew();
  fireEvent.click(screen.getByRole("button", { name: "Review configuration" }));
  fireEvent.click(await screen.findByRole("button", { name: "Create skill" }));

  await waitFor(() =>
    expect(within(tools()).getByRole("alert")).toHaveTextContent(
      "Choose Tools of this workspace that are not retired.",
    ),
  );
  fireEvent.click(within(screen.getByRole("list", { name: "Tools of the workspace" })).getByRole("checkbox"));
  expect(within(tools()).queryByRole("alert")).toBeNull();
});
