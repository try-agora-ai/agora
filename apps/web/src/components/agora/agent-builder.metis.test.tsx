import type { AgentResponse } from "@agora/contracts";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { NO_ROOMS, renderApp, SIGNED_IN, USER } from "@/testing/render-app.tsx";

// #762 (ADR-0083): Metis's tab of the agent's editor. Metis suggests; the person applies a suggestion to the form, or
// dismisses it, and only Save or Review changes keeps it.

const MODELS = {
  status: 200,
  body: {
    models: [
      { id: "gpt-5", name: "GPT-5", provider: "openai" },
      { id: "gpt-5-mini", name: "GPT-5 mini", provider: "openai" },
    ],
  },
};
const ADA = { id: USER.id, name: USER.name };
const ATLAS: AgentResponse = {
  id: "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1",
  name: "Atlas",
  description: "Summarizes the Room",
  instructions: "Be brief.",
  model: { id: "gpt-5", name: "GPT-5" },
  reasoningLevel: "low",
  version: 3,
  archived: false,
  createdBy: ADA,
  editedBy: ADA,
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
  audience: null,
};
const RESEARCH = {
  id: "skill_0199e5c2-7f3a-7b4c-8d5e-6f708192a3f1",
  name: "Customer research",
  description: "Findings",
};
const PLAYBOOK = {
  id: "collection_0199e5c2-7f3a-7b4c-8d5e-6f708192a6a1",
  name: "Sales playbook",
  items: [],
  createdAt: "2026-10-31T09:00:00.000Z",
  canManage: true,
  peopleWithAccess: null,
  roomCount: null,
};
const EDIT_PATH = `/library/agents/${ATLAS.id}/edit`;
const NEW_PATH = "/library/agents/new";
const ASK = "An agent that answers pricing questions with the playbook";
const INSTRUCTIONS = "Answer pricing questions with the Sales playbook. Quote the price list.";

const answer = (suggestions: unknown[], text = "Here is a start for a pricing agent.") => ({
  status: 200,
  body: { text, suggestions },
});
const PRICING = answer([
  { field: "instructions", value: INSTRUCTIONS },
  { field: "name", value: "Pricing" },
  { field: "description", value: "Answers pricing questions" },
  { field: "model", value: "gpt-5-mini" },
  { field: "toolIds", value: [LINEAR.id] },
  { field: "skillIds", value: [RESEARCH.id] },
  { field: "collectionIds", value: [PLAYBOOK.id] },
]);

function renderEditor(path: string, routes: Parameters<typeof renderApp>[0] = {}) {
  window.history.replaceState(null, "", path);
  return renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      "/api/agents": { status: 200, body: { agents: [ATLAS], canCreate: true } },
      "/api/agents/models": MODELS,
      "/api/agents/tools": { status: 200, body: { tools: [LINEAR] } },
      "/api/agents/skills": { status: 200, body: { skills: [RESEARCH] } },
      "/api/collections": { status: 200, body: { collections: [PLAYBOOK], canCreate: true } },
      "/api/library/data-sources": { status: 200, body: { dataSources: [] } },
      ...routes,
    },
    path,
  );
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

// fails if: a new agent With Metis does not open on Metis, ready to write to it (#763), after #764 moved the tab's asking
// to the editor that holds it
it("a new agent With Metis opens on Metis, with the focus in its composer", async () => {
  renderEditor(NEW_PATH, {});
  await screen.findByRole("form", { name: "Create new agent" });

  expect(screen.getByRole("tab", { name: "Metis" })).toHaveAttribute("aria-selected", "true");
  await waitFor(() => expect(within(metis()).getByRole("textbox", { name: "Message" })).toHaveFocus());
});

// fails if: the ask does not carry the form and the conversation, the suggestions do not come as cards, Apply does not
// fill the form, or anything is saved before Save
it("asking for a pricing agent brings suggestions, and Apply fills the form without saving", async () => {
  const { api } = renderEditor(NEW_PATH, { "POST /api/agents/assist": PRICING });
  await screen.findByRole("form", { name: "Create new agent" });
  expect(within(metis()).getByText(/^Not sure where to start\?/)).toBeVisible();
  fireEvent.change(field("Description"), { target: { value: "For sales" } });
  await within(field("Model")).findByRole("option", { name: "GPT-5 mini" });

  askMetis(ASK);

  expect(await within(metis()).findByText("Here is a start for a pricing agent.")).toBeVisible();
  // Metis signs its first message and its answer.
  expect(within(metis()).getAllByText("Metis", { selector: "p" })).toHaveLength(2);
  expect(within(metis()).getByText(ASK)).toBeVisible();
  expect(api.bodies).toEqual([
    {
      draft: {
        name: "",
        description: "For sales",
        instructions: "",
        model: "",
        toolIds: [],
        skillIds: [],
        collectionIds: [],
      },
      messages: [{ from: "person", text: ASK }],
    },
  ]);
  expect(within(card("Name")).getByText("Not set → Pricing")).toBeVisible();
  expect(within(card("Description")).getByText("For sales → Answers pricing questions")).toBeVisible();
  expect(within(card("Model")).getByText("Not chosen → GPT-5 mini")).toBeVisible();
  expect(within(card("Tools")).getByText("Added: Linear")).toBeVisible();
  expect(within(card("Skills")).getByText("Added: Customer research")).toBeVisible();
  expect(within(card("Knowledge")).getByText("Added: Sales playbook")).toBeVisible();
  // Apply on the instructions shows what it replaces.
  expect(within(card("Instructions")).getByText("Not set")).toBeVisible();
  expect(within(card("Instructions")).getByText(INSTRUCTIONS)).toBeVisible();

  for (const label of ["Instructions", "Name", "Description", "Model", "Tools", "Skills", "Knowledge"]) {
    fireEvent.click(within(card(label)).getByRole("button", { name: "Apply" }));
    expect(within(card(label)).getByRole("status")).toHaveTextContent("Applied. Review changes to save it.");
    expect(within(card(label)).queryByText("Already as suggested")).toBeNull();
    expect(within(card(label)).queryByRole("button", { name: "Apply" })).toBeNull();
  }

  expect(field("Instructions")).toHaveValue(INSTRUCTIONS);
  expect(field("Name")).toHaveValue("Pricing");
  expect(field("Description")).toHaveValue("Answers pricing questions");
  expect(field("Model")).toHaveValue("gpt-5-mini");
  const capabilities = screen.getByRole("region", { name: "Capabilities and knowledge" });
  expect(within(capabilities).getByText("Linear")).toBeVisible();
  expect(within(capabilities).getByText("Customer research")).toBeVisible();
  expect(within(capabilities).getByText("Sales playbook")).toBeVisible();
  // Nothing was saved: the only request that changes anything was Metis's.
  expect(api.requests.filter((request) => !request.startsWith("GET "))).toEqual(["POST /api/agents/assist"]);
});

// fails if: Dismiss changes the form, or leaves its card
it("Dismiss takes the card away and leaves the form as it was", async () => {
  renderEditor(EDIT_PATH, { "POST /api/agents/assist": answer([{ field: "name", value: "Pricing" }]) });
  await screen.findByRole("form", { name: "Edit Atlas" });
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Metis" }));

  askMetis(ASK);
  fireEvent.click(
    within(await within(metis()).findByRole("listitem", { name: "Suggestion: Name" })).getByRole("button", {
      name: "Dismiss",
    }),
  );

  expect(within(metis()).queryByRole("listitem", { name: "Suggestion: Name" })).toBeNull();
  expect(field("Name")).toHaveValue("Atlas");
  expect(screen.queryByText("Unsaved changes")).toBeNull();
});

// fails if: Apply on an agent that exists does not show its instructions before, or Review changes misses the change
it("on an agent that exists, the instructions card shows its text before, and Review changes lists what was applied", async () => {
  renderEditor(EDIT_PATH, {
    "POST /api/agents/assist": answer([{ field: "instructions", value: INSTRUCTIONS }]),
    [`/api/agents/${ATLAS.id}/rooms`]: { status: 200, body: { rooms: [], otherRooms: 0 } },
  });
  await screen.findByRole("form", { name: "Edit Atlas" });
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Metis" }));

  askMetis("Make it about pricing");
  const instructions = await within(metis()).findByRole("listitem", { name: "Suggestion: Instructions" });
  expect(within(instructions).getByText("Be brief.")).toBeVisible();
  fireEvent.click(within(instructions).getByRole("button", { name: "Apply" }));
  // Applied, the card keeps what it replaced, though the form now holds the suggestion.
  expect(within(instructions).getByText("Be brief.")).toBeVisible();
  expect(within(instructions).getByText(INSTRUCTIONS)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Review changes" }));

  const review = await screen.findByRole("dialog", { name: "Review changes" });
  expect(within(review).getByText("Instructions")).toBeVisible();
  expect(within(review).getByText("Updated")).toBeVisible();
});

// fails if: closing the editor with a conversation loses it without asking, or asks without saying what is lost
it("closing the editor after talking to Metis asks first, and Cancel keeps the conversation", async () => {
  renderEditor(EDIT_PATH, { "POST /api/agents/assist": answer([], "Tell me more.") });
  await screen.findByRole("form", { name: "Edit Atlas" });
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Metis" }));
  askMetis(ASK);
  await within(metis()).findByText("Tell me more.");

  // An answer without suggestions has no list of them.
  expect(within(metis()).queryByRole("list", { name: "Suggestions" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));

  const asked = await screen.findByRole("alertdialog", { name: "Close the editor?" });
  expect(asked).toHaveTextContent("Your conversation with Metis will be lost.");
  fireEvent.click(within(asked).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(within(metis()).getByText("Tell me more.")).toBeVisible();
  expect(window.location.pathname).toBe(EDIT_PATH);
});

// fails if: unsaved changes and a conversation together are not both named as lost
it("with unsaved changes and a conversation, closing names both", async () => {
  renderEditor(EDIT_PATH, { "POST /api/agents/assist": answer([], "Tell me more.") });
  await screen.findByRole("form", { name: "Edit Atlas" });
  fireEvent.change(field("Name"), { target: { value: "Atlas Prime" } });
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Metis" }));
  askMetis(ASK);
  await within(metis()).findByText("Tell me more.");

  fireEvent.click(screen.getByRole("button", { name: "Close" }));

  expect(await screen.findByRole("alertdialog", { name: "Discard changes?" })).toHaveTextContent(
    "What you changed in this agent and your conversation with Metis will be lost.",
  );
});

// fails if: Metis unavailable or asked too often breaks the tab, hides why, or Try again does not ask the same again
it.each([
  [503, "agent_assist_unavailable", "Metis could not answer now. Try again in a moment."],
  [429, "rate_limited", "Wait a minute before asking Metis again."],
])("a %i says why, and Try again asks the same question again", async (status, code, detail) => {
  const { api } = renderEditor(NEW_PATH, {
    "POST /api/agents/assist": [
      { status, body: { type: "about:blank", title: "Metis", status, code, detail } },
      answer([], "Now I can help."),
    ],
  });
  await screen.findByRole("form", { name: "Create new agent" });

  askMetis(ASK);

  expect(await within(metis()).findByRole("alert")).toHaveTextContent(detail);
  fireEvent.click(within(metis()).getByRole("button", { name: "Try again" }));
  expect(await within(metis()).findByText("Now I can help.")).toBeVisible();
  expect(within(metis()).queryByRole("alert")).toBeNull();
  expect(api.bodies).toHaveLength(2);
  expect(api.bodies[1]).toEqual(api.bodies[0]);
});

// fails if: Metis's answer is not awaited visibly, or a second question goes while the first waits
it("while Metis answers, the tab says it is thinking and the next question waits", async () => {
  let reply: (value: { status: number; body: unknown }) => void = () => undefined;
  const held = new Promise<{ status: number; body: unknown }>((resolve) => {
    reply = resolve;
  });
  const { api } = renderEditor(NEW_PATH, { "POST /api/agents/assist": held });
  await screen.findByRole("form", { name: "Create new agent" });

  askMetis(ASK);
  expect(await within(metis()).findByText("Metis is thinking…")).toBeVisible();
  askMetis("And make it formal");

  expect(within(metis()).getByText("Wait for Metis to answer.")).toBeVisible();
  // The next question stays in the composer, to send once Metis answered.
  expect(within(metis()).getByRole("textbox", { name: "Message" })).toHaveValue("And make it formal");
  reply(answer([], "Done."));
  expect(await within(metis()).findByText("Done.")).toBeVisible();
  expect(within(metis()).queryByText("Metis is thinking…")).toBeNull();
  expect(api.bodies).toHaveLength(1);
});

// fails if: the composer of the tab offers a mention, or opens the list of who to mention on "@"
it("Metis's composer has no mention and no attachment", async () => {
  renderEditor(NEW_PATH);
  await screen.findByRole("form", { name: "Create new agent" });

  fireEvent.change(within(metis()).getByRole("textbox", { name: "Message" }), { target: { value: "@" } });

  expect(within(metis()).queryByRole("button", { name: "Mention someone" })).toBeNull();
  expect(within(metis()).queryByLabelText("Attach files")).toBeNull();
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(within(metis()).getByText(/Closing the editor discards this conversation\.$/)).toBeVisible();
});

// fails if: a suggestion the form already holds reads as a change, or a model changed on an agent that exists is not
// named from and to
it("a suggestion the form already holds says so, and a new model names the one it replaces", async () => {
  renderEditor(EDIT_PATH, {
    "POST /api/agents/assist": answer([
      { field: "name", value: "Atlas" },
      { field: "description", value: "Summarizes the Room" },
      { field: "model", value: "gpt-5" },
      { field: "toolIds", value: [] },
      { field: "skillIds", value: [] },
      { field: "collectionIds", value: [] },
      { field: "model", value: "gpt-5-mini" },
    ]),
  });
  await screen.findByRole("form", { name: "Edit Atlas" });
  await within(field("Model")).findByRole("option", { name: "GPT-5 mini" });
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Metis" }));

  askMetis(ASK);

  const cards = await within(metis()).findAllByRole("listitem", { name: /^Suggestion: / });
  expect(cards.map((each) => each.querySelector("p:nth-of-type(2)")?.textContent)).toEqual([
    "Already as suggested",
    "Already as suggested",
    "Already as suggested",
    "Already as suggested",
    "Already as suggested",
    "Already as suggested",
    "GPT-5 → GPT-5 mini",
  ]);
});

// fails if: a form past an agent's limits is sent as it is, and refused, instead of cut to them
it("the agent is sent to Metis cut to an agent's limits", async () => {
  const { api } = renderEditor(NEW_PATH, { "POST /api/agents/assist": answer([], "Ok.") });
  await screen.findByRole("form", { name: "Create new agent" });
  fireEvent.change(field("Name"), { target: { value: "N".repeat(35) } });
  fireEvent.change(field("Description"), { target: { value: "d".repeat(170) } });
  fireEvent.change(field("Instructions"), { target: { value: "i".repeat(20_005) } });

  askMetis(ASK);
  await within(metis()).findByText("Ok.");

  expect(api.bodies[0]).toMatchObject({
    draft: { name: "N".repeat(30), description: "d".repeat(160), instructions: "i".repeat(20_000) },
  });
});

// fails if: the next question does not carry the conversation so far, Metis's turns included
it("the next question carries the conversation so far", async () => {
  const { api } = renderEditor(NEW_PATH, {
    "POST /api/agents/assist": [answer([], "Who is it for?"), answer([], "Got it.")],
  });
  await screen.findByRole("form", { name: "Create new agent" });

  askMetis(ASK);
  await within(metis()).findByText("Who is it for?");
  askMetis("The sales team");
  await within(metis()).findByText("Got it.");

  expect(api.bodies[1]).toMatchObject({
    messages: [
      { from: "person", text: ASK },
      { from: "metis", text: "Who is it for?" },
      { from: "person", text: "The sales team" },
    ],
  });
});

// fails if: a session that ended while asking Metis leaves the person in the editor
it("a 401 while asking Metis signs the person out", async () => {
  renderEditor(NEW_PATH, {
    "POST /api/agents/assist": {
      status: 401,
      body: { type: "about:blank", title: "Unauthorized", status: 401, code: "unauthorized" },
    },
  });
  await screen.findByRole("form", { name: "Create new agent" });

  askMetis(ASK);

  expect(await screen.findByRole("heading", { name: "Welcome to Agora" })).toBeVisible();
});

// fails if: Metis out of reach says nothing, or not the same sentence as the rest of the app
it("Metis out of reach says so, as the rest of the app does, with Try again", async () => {
  renderEditor(NEW_PATH, { "POST /api/agents/assist": new Error("offline") });
  await screen.findByRole("form", { name: "Create new agent" });

  askMetis(ASK);

  expect(await within(metis()).findByRole("alert")).toHaveTextContent(
    "Agora couldn't connect. Check your connection and try again.",
  );
  expect(within(metis()).getByRole("button", { name: "Try again" })).toBeVisible();
});

// fails if: unsaved changes alone are not named as what closing loses
it("with unsaved changes and no conversation, closing names only the changes", async () => {
  renderEditor(EDIT_PATH);
  await screen.findByRole("form", { name: "Edit Atlas" });
  fireEvent.change(field("Name"), { target: { value: "Atlas Prime" } });

  fireEvent.click(screen.getByRole("button", { name: "Close" }));

  expect(await screen.findByRole("alertdialog", { name: "Discard changes?" })).toHaveTextContent(
    "What you changed in this agent will be lost.",
  );
});

// fails if: a new agent saved from Metis's tab stays on it, instead of opening Summary with Try it in a Room (#649)
it("a new agent saved while Metis is open opens on Summary", async () => {
  renderEditor(NEW_PATH, {
    "/api/agents": [
      { status: 200, body: { agents: [], canCreate: true } },
      { status: 200, body: { agents: [], canCreate: true } },
      { status: 200, body: { agents: [ATLAS], canCreate: true } },
      { status: 200, body: { agents: [ATLAS], canCreate: true } },
    ],
    "POST /api/agents": { status: 201, body: ATLAS },
  });
  await screen.findByRole("form", { name: "Create new agent" });
  fireEvent.change(field("Name"), { target: { value: "Atlas" } });
  fireEvent.change(field("Instructions"), { target: { value: "Be brief." } });
  await within(field("Model")).findByRole("option", { name: "GPT-5" });
  fireEvent.change(field("Model"), { target: { value: "gpt-5" } });

  fireEvent.click(screen.getByRole("button", { name: "Review configuration" }));
  fireEvent.click(
    within(await screen.findByRole("dialog", { name: "Review agent" })).getByRole("button", { name: "Create agent" }),
  );

  await waitFor(() => expect(window.location.pathname).toBe(EDIT_PATH));
  await waitFor(() => expect(screen.getByRole("tab", { name: "Summary" })).toHaveAttribute("aria-selected", "true"));
});

// fails if: crossing the panel breakpoint loses the selected tab or unsent text, or steals focus from the form
it("resizing and folding the panel preserve Metis's unsent message and the form's focus", async () => {
  const width = window.innerWidth;
  try {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1440 });
    renderEditor(`${NEW_PATH}/scratch`);
    await screen.findByRole("form", { name: "Create new agent" });
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Metis" }));
    const composer = screen.getByRole("textbox", { name: "Message" });
    fireEvent.change(composer, { target: { value: "A question I am still writing" } });
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 900 });
    fireEvent(window, new Event("resize"));
    field("Name").focus();
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1440 });
    fireEvent(window, new Event("resize"));
    expect(screen.getByRole("tab", { name: "Metis" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("A question I am still writing");
    expect(field("Name")).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "Hide panel" }));
    fireEvent.click(screen.getByRole("button", { name: "Show panel" }));
    expect(screen.getByRole("textbox", { name: "Message" })).toBe(composer);
    expect(composer).toHaveValue("A question I am still writing");
  } finally {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
  }
});
