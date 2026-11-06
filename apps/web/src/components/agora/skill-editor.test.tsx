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
  origin: "workspace",
};

function renderEditor(routes: Parameters<typeof fakeApiFetch>[0], skill: SkillResponse | null = null) {
  const api = fakeApiFetch(routes);
  const saved: SkillResponse[] = [];
  const closed: true[] = [];
  render(
    <SkillEditor
      client={createApiClient({ fetch: api.fetch })}
      skill={skill}
      withMetis={false}
      failureText={() => "Could not reach Agora."}
      onSignedOut={() => undefined}
      onClose={() => closed.push(true)}
      onSaved={(each) => saved.push(each)}
    />,
  );
  return { api, saved, closed };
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

  expect(screen.queryByText("A Tool Metis proposed is no longer available, so it was left out.")).toBeNull();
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

  const review = await screen.findByRole("dialog", { name: "Review skill" });
  expect(within(review).getByText("Tools").nextElementSibling).toHaveTextContent(/^Linear, Tracker$/);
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

  const review = await screen.findByRole("dialog", { name: "Review skill" });
  expect(within(review).getByText("Tools").nextElementSibling).toHaveTextContent(/^None$/);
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

// #777: the editor of a Skill on the surface of the agent's (#741).

const NO_TOOLS = { "/api/library/tools": { status: 200, body: { tools: [] } } };
const USED: SkillResponse = {
  ...RESEARCH,
  description: "Turns interviews into findings",
  tools: [],
  usedBy: [
    { id: "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e1", name: "Atlas", archived: false },
    { id: "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e2", name: "Scout", archived: false },
  ],
};
const summary = () =>
  within(screen.getByRole("tabpanel", { name: "Summary" })).getByRole("complementary", { name: "Skill summary" });
const facts = () =>
  within(summary())
    .getAllByRole("definition")
    .map((each) => each.textContent);

// fails if: the editor is not the surface named by what it opens, or the Summary does not follow what is typed
it("a new Skill opens on the surface, with a Summary that follows the form", async () => {
  renderEditor({ "/api/library/tools": { status: 200, body: { tools: [LINEAR] } } });

  expect(screen.getByRole("dialog", { name: "Create new skill" })).toBeVisible();
  expect(screen.getByRole("form", { name: "Create new skill" })).toBeVisible();
  expect(screen.getByRole("tab", { name: "Summary" })).toHaveAttribute("aria-selected", "true");
  expect(within(summary()).getByRole("heading", { name: "Your skill" })).toBeVisible();
  expect(within(summary()).getByText("Your description will appear here.")).toBeVisible();
  expect(facts()).toEqual(["Not set", "None", "No agents"]);

  // Only spaces are no name yet; around a value, they are not shown.
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "   " } });
  expect(within(summary()).getByRole("heading", { level: 2 })).toHaveTextContent(/^Your skill$/);
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: " Customer research " } });
  fireEvent.change(screen.getByLabelText("When to use"), { target: { value: " Use when asked. " } });
  fireEvent.change(screen.getByLabelText("Description"), { target: { value: " Finds patterns " } });
  fireEvent.click(await within(tools()).findByRole("checkbox", { name: /Linear/ }));

  expect(within(summary()).getByRole("heading", { level: 2 })).toHaveTextContent(/^Customer research$/);
  // textContent as it is: the matchers would trim it.
  expect(within(summary()).getByText(/Finds patterns/).textContent).toBe("Finds patterns");
  expect(facts()).toEqual(["Use when asked.", "1", "No agents"]);
});

// fails if: an edit is not named by its Skill, or its Summary does not count the agents that use it
it("an edit opens on the surface named by the Skill, counting the agents that use it", () => {
  renderEditor(NO_TOOLS, USED);

  expect(screen.getByRole("dialog", { name: "Edit Customer research" })).toBeVisible();
  expect(facts()).toEqual(["Use when asked.", "None", "2"]);
  expect(screen.getByRole("button", { name: "Review changes" })).toBeDisabled();
});

// fails if: the X, Esc or Cancel of an editor with changes closes it without asking, Cancel of the question loses the
// text, or Discard does not close it
it.each([
  ["the X", () => fireEvent.click(screen.getByRole("button", { name: "Close" }))],
  ["Esc", () => fireEvent.keyDown(screen.getByRole("dialog", { name: "Edit Customer research" }), { key: "Escape" })],
  ["Cancel", () => fireEvent.click(screen.getByRole("button", { name: "Cancel" }))],
])("with changes, %s asks Discard skill changes? first", async (_, close) => {
  const { closed } = renderEditor(NO_TOOLS, USED);
  expect(screen.queryByText("Unsaved changes")).toBeNull();
  fireEvent.change(screen.getByLabelText("Instructions"), { target: { value: "Answer with a table." } });
  expect(screen.getByText("Unsaved changes")).toBeVisible();

  close();
  let confirm = await screen.findByRole("alertdialog", { name: "Discard skill changes?" });
  fireEvent.click(within(confirm).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(screen.getByLabelText("Instructions")).toHaveValue("Answer with a table.");
  expect(closed).toEqual([]);

  close();
  confirm = await screen.findByRole("alertdialog", { name: "Discard skill changes?" });
  fireEvent.click(within(confirm).getByRole("button", { name: "Discard" }));
  expect(closed).toEqual([true]);
});

// fails if: the X, Esc or Cancel of an editor without changes asks anything before closing it
it.each([
  ["the X", () => fireEvent.click(screen.getByRole("button", { name: "Close" }))],
  ["Esc", () => fireEvent.keyDown(screen.getByRole("dialog", { name: "Edit Customer research" }), { key: "Escape" })],
  ["Cancel", () => fireEvent.click(screen.getByRole("button", { name: "Cancel" }))],
])("without changes, %s closes at once", (_, close) => {
  const { closed } = renderEditor(NO_TOOLS, USED);

  close();

  expect(closed).toEqual([true]);
  expect(screen.queryByRole("alertdialog")).toBeNull();
});

// fails if: Who is affected does not come before an edit is saved, or going back from it loses the edit (ADR-0080)
it("an edit names who is affected before saving, and going back keeps it", async () => {
  const { api } = renderEditor(NO_TOOLS, USED);
  fireEvent.change(screen.getByLabelText("Instructions"), { target: { value: "Answer with a table." } });
  fireEvent.click(screen.getByRole("button", { name: "Review changes" }));

  const review = await screen.findByRole("dialog", { name: "Review skill changes" });
  expect(within(review).getByRole("heading", { name: "Who is affected" }).nextElementSibling).toHaveTextContent(
    /^Atlas, Scout$/,
  );
  fireEvent.click(within(review).getByRole("button", { name: "Cancel" }));

  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Review skill changes" })).toBeNull());
  expect(screen.getByLabelText("Instructions")).toHaveValue("Answer with a table.");
  expect(api.bodies).toEqual([]);
});

// fails if: closing the tab or reloading with changes does not ask the browser's question, or asks it without them
it("closing the tab asks first only with changes", () => {
  renderEditor(NO_TOOLS, USED);
  const leave = () => {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  };

  expect(leave()).toBe(false);
  fireEvent.change(screen.getByLabelText("Instructions"), { target: { value: "Answer with a table." } });
  expect(leave()).toBe(true);
  fireEvent.change(screen.getByLabelText("Instructions"), { target: { value: RESEARCH.instructions } });
  expect(leave()).toBe(false);
});

// fails if: a field loses what it says it is for, or pressing Enter in the form reloads the page
it("each field says what it is for, and the form does not leave the page when sent", () => {
  renderEditor(NO_TOOLS);

  expect(screen.getByLabelText("Name")).toHaveAccessibleDescription("Agents and people see this name.");
  expect(screen.getByLabelText("Description")).toHaveAccessibleDescription("Up to 180 characters.");
  expect(screen.getByLabelText("When to use")).toHaveAccessibleDescription(
    "The agent follows the skill when this applies.",
  );
  expect(screen.getByLabelText("Instructions")).toHaveAccessibleDescription(
    "Added after the agent's own instructions.",
  );
  // fireEvent answers false when the default, the browser's submission, was prevented.
  expect(fireEvent.submit(screen.getByRole("form", { name: "Create new skill" }))).toBe(false);
});

// fails if: a save on its way does not say what it is doing, creating or updating
it.each([
  ["creating", null, "POST /api/library/skills", "Review configuration", "Create skill", "Creating…"],
  ["updating", USED, `PUT /api/library/skills/${RESEARCH.id}`, "Review changes", "Update skill", "Updating…"],
] as const)("while %s, the review says so", async (_, skill, route, reviewLabel, saveLabel, text) => {
  renderEditor({ ...NO_TOOLS, [route]: new Promise(() => undefined) }, skill);
  if (skill === null) fillNew();
  else fireEvent.change(screen.getByLabelText("Instructions"), { target: { value: "Answer with a table." } });
  fireEvent.click(screen.getByRole("button", { name: reviewLabel }));
  fireEvent.click(
    within(await screen.findByRole("dialog", { name: /^Review skill/ })).getByRole("button", { name: saveLabel }),
  );

  expect(await screen.findByText(text)).toBeVisible();
});

// fails if: adding the proposed save path sends an existing Skill to create instead of updating its own identity
it("saving an existing Skill updates that Skill and returns its new version", async () => {
  const updated = { ...RESEARCH, instructions: "Answer with a table.", version: 2 };
  const { api, saved } = renderEditor(
    {
      "/api/library/tools": { status: 200, body: { tools: [LINEAR] } },
      [`PUT /api/library/skills/${RESEARCH.id}`]: { status: 200, body: updated },
    },
    RESEARCH,
  );
  await screen.findByRole("list", { name: "Tools of the workspace" });
  fireEvent.change(screen.getByLabelText("Instructions"), { target: { value: "Answer with a table." } });
  fireEvent.click(screen.getByRole("button", { name: "Review changes" }));
  fireEvent.click(await screen.findByRole("button", { name: "Update skill" }));
  await waitFor(() => expect(saved).toEqual([updated]));
  expect(api.requests).toEqual(["GET /api/library/tools", `PUT /api/library/skills/${RESEARCH.id}`]);
});
