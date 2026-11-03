import type { SkillResponse } from "@agora/contracts";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { SkillEditor } from "./skill-editor.tsx";

// #764 (ADR-0083): Metis's tab of the Skill's editor, as the agent's (#762). Metis suggests; the person applies a
// suggestion to the form, or dismisses it, and only the review saves.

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

const RESEARCH: SkillResponse = {
  id: "skill_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1",
  name: "Customer research",
  description: "",
  whenToUse: "Use when asked.",
  instructions: "Be brief.",
  version: 1,
  archived: false,
  editedAt: "2026-10-31T09:00:00.000Z",
  tools: [],
  usedBy: [],
  origin: "workspace",
};

const ASK = "A skill that triages bug reports into Linear";
const INSTRUCTIONS = "Read the report, find the product area and open a Linear issue with the steps.";

const answer = (suggestions: unknown[], text = "Here is a start for a triage skill.") => ({
  status: 200,
  body: { text, suggestions },
});
const TRIAGE = answer([
  { field: "instructions", value: INSTRUCTIONS },
  { field: "name", value: "Bug triage" },
  { field: "description", value: "Triages bug reports" },
  { field: "whenToUse", value: "Use when someone reports a bug." },
  { field: "toolIds", value: [LINEAR.id] },
]);

function renderEditor(
  routes: Parameters<typeof fakeApiFetch>[0],
  { skill = null, withMetis = true }: { skill?: SkillResponse | null; withMetis?: boolean } = {},
) {
  const api = fakeApiFetch({ "/api/library/tools": { status: 200, body: { tools: [LINEAR] } }, ...routes });
  const closed: true[] = [];
  render(
    <SkillEditor
      client={createApiClient({ fetch: api.fetch })}
      skill={skill}
      withMetis={withMetis}
      failureText={() => "Could not reach Agora."}
      onSignedOut={() => undefined}
      onClose={() => closed.push(true)}
      onSaved={() => undefined}
    />,
  );
  return { api, closed };
}

const metis = () => screen.getByRole("region", { name: "Metis" });
const field = (name: string) => screen.getByLabelText(name);

/** Writes to Metis in its composer and sends it with Enter. */
function askMetis(text: string) {
  const box = within(metis()).getByRole("textbox", { name: "Message" });
  fireEvent.change(box, { target: { value: text } });
  fireEvent.keyDown(box, { key: "Enter" });
}

const card = (label: string) => within(metis()).getByRole("listitem", { name: `Suggestion: ${label}` });

// fails if: the ask does not carry the Skill and the conversation, the suggestions do not come as cards, Apply does not
// fill the editor, or anything is saved before the review
it("asking for a triage skill brings suggestions, and Apply fills the editor without saving", async () => {
  const { api } = renderEditor({ "POST /api/library/skills/assist": TRIAGE });
  expect(screen.getByRole("tab", { name: "Metis" })).toHaveAttribute("aria-selected", "true");
  expect(
    within(metis()).getByText(
      "Not sure where to start? Tell me what this skill should help with and I'll draft its instructions and pick its Tools.",
    ),
  ).toBeVisible();
  await screen.findByRole("list", { name: "Tools of the workspace" });
  fireEvent.change(field("Description"), { target: { value: "For support" } });

  askMetis(ASK);

  expect(await within(metis()).findByText("Here is a start for a triage skill.")).toBeVisible();
  expect(api.bodies).toEqual([
    {
      draft: { name: "", description: "For support", whenToUse: "", instructions: "", toolIds: [] },
      messages: [{ from: "person", text: ASK }],
    },
  ]);
  expect(within(card("Name")).getByText("Not set → Bug triage")).toBeVisible();
  expect(within(card("Description")).getByText("For support → Triages bug reports")).toBeVisible();
  expect(within(card("When to use")).getByText("Not set → Use when someone reports a bug.")).toBeVisible();
  expect(within(card("Tools")).getByText("Added: Linear")).toBeVisible();
  // Apply on the instructions shows what it replaces.
  expect(within(card("Instructions")).getByText("Not set")).toBeVisible();
  expect(within(card("Instructions")).getByText(INSTRUCTIONS)).toBeVisible();

  for (const label of ["Instructions", "Name", "Description", "When to use", "Tools"]) {
    fireEvent.click(within(card(label)).getByRole("button", { name: "Apply" }));
    expect(within(card(label)).getByRole("status")).toHaveTextContent("Applied. Review changes to save it.");
    expect(within(card(label)).queryByText("Already as suggested")).toBeNull();
  }

  expect(field("Instructions")).toHaveValue(INSTRUCTIONS);
  expect(field("Name")).toHaveValue("Bug triage");
  expect(field("Description")).toHaveValue("Triages bug reports");
  expect(field("When to use")).toHaveValue("Use when someone reports a bug.");
  expect(screen.getByRole("checkbox", { name: /Linear/ })).toBeChecked();
  expect(screen.getByText("Unsaved changes")).toBeVisible();
  // Nothing was saved: the only request that changes anything was Metis's.
  expect(api.requests.filter((request) => !request.startsWith("GET "))).toEqual(["POST /api/library/skills/assist"]);
});

// fails if: a suggestion that changes nothing reads as a change, or one about another Tool than the Skill's is lost
it("a suggestion the Skill already holds says so, and one of Tools names what it adds and takes away", async () => {
  renderEditor(
    {
      "POST /api/library/skills/assist": answer([
        { field: "name", value: "Customer research" },
        { field: "toolIds", value: [] },
      ]),
    },
    { skill: { ...RESEARCH, tools: [{ id: LINEAR.id, name: "Linear" }] }, withMetis: false },
  );
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Metis" }));
  await screen.findByRole("list", { name: "Tools of the workspace" });

  askMetis(ASK);

  expect(
    within(await within(metis()).findByRole("listitem", { name: "Suggestion: Name" })).getByText(
      "Already as suggested",
    ),
  ).toBeVisible();
  expect(within(card("Tools")).getByText("Removed: Linear")).toBeVisible();
  fireEvent.click(within(card("Tools")).getByRole("button", { name: "Apply" }));
  expect(screen.getByRole("checkbox", { name: /Linear/ })).not.toBeChecked();
});

// fails if: Dismiss changes the editor, or leaves its card
it("Dismiss takes the card away and leaves the Skill as it was", async () => {
  renderEditor({ "POST /api/library/skills/assist": answer([{ field: "name", value: "Bug triage" }]) });

  askMetis(ASK);
  fireEvent.click(
    within(await within(metis()).findByRole("listitem", { name: "Suggestion: Name" })).getByRole("button", {
      name: "Dismiss",
    }),
  );

  expect(within(metis()).queryByRole("listitem", { name: "Suggestion: Name" })).toBeNull();
  expect(field("Name")).toHaveValue("");
  expect(screen.queryByText("Unsaved changes")).toBeNull();
});

// fails if: an edit or a new Skill From scratch opens on Metis instead of Summary
it.each([
  { opening: "an edit", skill: RESEARCH },
  { opening: "a new Skill From scratch", skill: null },
])("$opening opens on Summary, with Metis beside it", ({ skill }) => {
  renderEditor({}, { skill, withMetis: false });

  expect(screen.getByRole("tab", { name: "Summary" })).toHaveAttribute("aria-selected", "true");
  expect(screen.getByRole("tab", { name: "Metis" })).toHaveAttribute("aria-selected", "false");
});

// fails if: closing after talking to Metis loses the conversation without asking, or Cancel does not keep it
it("closing the editor after talking to Metis asks first, and Cancel keeps the conversation", async () => {
  const { closed } = renderEditor({ "POST /api/library/skills/assist": answer([]) });
  askMetis(ASK);
  await within(metis()).findByText("Here is a start for a triage skill.");

  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  const asked = await screen.findByRole("alertdialog", { name: "Close the editor?" });
  expect(asked).toHaveTextContent("Your conversation with Metis will be lost.");
  fireEvent.click(within(asked).getByRole("button", { name: "Cancel" }));

  expect(closed).toEqual([]);
  expect(within(metis()).getByText(ASK)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Discard" }));
  expect(closed).toEqual([true]);
});

// fails if: the confirmation does not name what is lost: the changes, the conversation, or both
it.each([
  {
    lost: "changes and a conversation",
    talk: true,
    change: true,
    title: "Discard skill changes?",
    text: "Your unsaved changes and your conversation with Metis will be lost.",
  },
  {
    lost: "changes only",
    talk: false,
    change: true,
    title: "Discard skill changes?",
    text: "Your unsaved changes will be lost.",
  },
])("with $lost, closing names what is lost", async ({ talk, change, title, text }) => {
  renderEditor({ "POST /api/library/skills/assist": answer([]) });
  if (talk) {
    askMetis(ASK);
    await within(metis()).findByText("Here is a start for a triage skill.");
  }
  if (change) fireEvent.change(field("Name"), { target: { value: "Bug triage" } });

  fireEvent.click(screen.getByRole("button", { name: "Close" }));

  expect(await screen.findByRole("alertdialog", { name: title })).toHaveTextContent(text);
});

// fails if: Metis reads more than a Skill may hold, which the API refuses
it("Metis reads the Skill cut to what a Skill may hold", async () => {
  const { api } = renderEditor({ "POST /api/library/skills/assist": answer([]) });
  fireEvent.change(field("Name"), { target: { value: "n".repeat(61) } });
  fireEvent.change(field("Description"), { target: { value: "d".repeat(181) } });
  fireEvent.change(field("When to use"), { target: { value: "w".repeat(2_001) } });
  fireEvent.change(field("Instructions"), { target: { value: "i".repeat(20_001) } });

  askMetis(ASK);
  await within(metis()).findByText("Here is a start for a triage skill.");

  expect(api.bodies).toEqual([
    {
      draft: {
        name: "n".repeat(60),
        description: "d".repeat(180),
        whenToUse: "w".repeat(2_000),
        instructions: "i".repeat(20_000),
        toolIds: [],
      },
      messages: [{ from: "person", text: ASK }],
    },
  ]);
});

// fails if: a refusal of the API does not show its sentence, or Try again does not ask again
it("asked too often, Metis says so, and Try again asks again", async () => {
  const { api } = renderEditor({
    "POST /api/library/skills/assist": [
      {
        status: 429,
        body: {
          type: "about:blank",
          title: "Too many requests",
          status: 429,
          code: "rate_limited",
          detail: "Wait a minute before asking Metis again.",
        },
      },
      answer([]),
    ],
  });

  askMetis(ASK);

  expect(await within(metis()).findByRole("alert")).toHaveTextContent("Wait a minute before asking Metis again.");
  fireEvent.click(within(metis()).getByRole("button", { name: "Try again" }));
  expect(await within(metis()).findByText("Here is a start for a triage skill.")).toBeVisible();
  expect(api.requests.filter((request) => request === "POST /api/library/skills/assist")).toHaveLength(2);
});

// fails if: applying a suggestion leaves the refusal of its field on screen, or takes the refusal of another field away
it("Apply clears the refusal of its own field and keeps the others", async () => {
  renderEditor({ "POST /api/library/skills/assist": answer([{ field: "name", value: "Bug triage" }]) });
  await screen.findByRole("list", { name: "Tools of the workspace" });
  fireEvent.click(screen.getByRole("button", { name: "Review configuration" }));
  expect(field("Name")).toHaveAttribute("aria-invalid", "true");
  expect(field("Instructions")).toHaveAttribute("aria-invalid", "true");

  askMetis(ASK);
  fireEvent.click(
    within(await within(metis()).findByRole("listitem", { name: "Suggestion: Name" })).getByRole("button", {
      name: "Apply",
    }),
  );

  expect(field("Name")).toHaveAttribute("aria-invalid", "false");
  expect(field("Instructions")).toHaveAttribute("aria-invalid", "true");
});
