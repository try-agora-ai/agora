import type { AgentBody, AgentResponse } from "@agora/contracts";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { expect, it } from "vitest";
import { AgentFormDialog, type AgentSaveRefusal } from "./agent-form-dialog.tsx";

const MODELS = [
  { id: "gpt-5", name: "GPT-5", provider: "openai" },
  { id: "gpt-5-mini", name: "GPT-5 mini", provider: "openai" },
];

const ATLAS: AgentResponse = {
  id: "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1",
  name: "Atlas",
  description: "Summarizes the Room",
  instructions: "Be brief.",
  model: { id: "gpt-5", name: "GPT-5" },
  version: 1,
  archived: false,
  createdBy: { id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4", name: "Ada Lovelace" },
  editedBy: { id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4", name: "Ada Lovelace" },
  canManage: true,
  tools: [],
};

/** The dialog as the catalog uses it: a button opens it, and it is only mounted while open. */
function Harness({
  agent,
  onSave,
}: {
  agent: AgentResponse | null;
  onSave: (body: AgentBody) => Promise<AgentSaveRefusal | null>;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open
      </button>
      {open && <AgentFormDialog agent={agent} models={MODELS} onClose={() => setOpen(false)} onSave={onSave} />}
    </>
  );
}

function renderDialog(
  agent: AgentResponse | null,
  reply: (body: AgentBody) => Promise<AgentSaveRefusal | null> = async () => null,
) {
  const saved: AgentBody[] = [];
  render(
    <Harness
      agent={agent}
      onSave={(body) => {
        saved.push(body);
        return reply(body);
      }}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Open" }));
  return { saved };
}

const field = (name: string) => screen.getByLabelText(name);
const type = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });
const dialog = (name: string) => screen.getByRole("dialog", { name });

// fails if: the form does not send the four fields, or sends the name with the spaces around it
it("creates an agent with name, description, instructions and model", async () => {
  const { saved } = renderDialog(null);
  expect(screen.getByText("People will mention this agent with @name.")).toBeVisible();

  type("Name", "  Análise de Mercado ");
  type("Description", "Reads the market");
  type("Instructions", "Compare the competitors.");
  fireEvent.change(field("Model"), { target: { value: "gpt-5-mini" } });
  fireEvent.click(within(dialog("New agent")).getByRole("button", { name: "Create agent" }));

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(saved).toEqual([
    {
      name: "Análise de Mercado",
      description: "Reads the market",
      instructions: "Compare the competitors.",
      model: "gpt-5-mini",
    },
  ]);
});

// fails if: an empty name or empty instructions reach the API, or the message is not on the field
it("an empty name and empty instructions are refused on their fields without calling the API", () => {
  const { saved } = renderDialog(null);

  fireEvent.click(within(dialog("New agent")).getByRole("button", { name: "Create agent" }));

  expect(field("Name")).toHaveAttribute("aria-invalid", "true");
  expect(screen.getByText("Enter a name for the agent.")).toBeVisible();
  expect(screen.getByText("Enter the instructions.")).toBeVisible();
  expect(screen.getByText("Choose a model.")).toBeVisible();
  expect(saved).toEqual([]);
});

// fails if: the form lets through a name the API would refuse (@, line break, over 30)
it.each([
  { value: "At@las", message: "The name cannot contain @." },
  { value: "a".repeat(31), message: "Use at most 30 characters." },
])("the name $value is refused on the field", ({ value, message }) => {
  const { saved } = renderDialog(null);
  type("Name", value);

  fireEvent.click(within(dialog("New agent")).getByRole("button", { name: "Create agent" }));

  expect(screen.getByText(message)).toBeVisible();
  expect(saved).toEqual([]);
});

// fails if: a taken name refused by the API does not show on the name field, or the form loses what was typed
it("a name the API says is taken shows on the name field, and the form keeps the text", async () => {
  renderDialog(null, async () => ({ field: "name", message: "Another agent in this workspace has this name." }));
  type("Name", "Atlas");
  type("Instructions", "Be brief.");
  fireEvent.change(field("Model"), { target: { value: "gpt-5" } });

  fireEvent.click(within(dialog("New agent")).getByRole("button", { name: "Create agent" }));

  expect(await screen.findByText("Another agent in this workspace has this name.")).toBeVisible();
  expect(field("Name")).toHaveAttribute("aria-invalid", "true");
  expect(field("Name")).toHaveValue("Atlas");
});

// fails if: editing does not start from the agent's fields, or renaming is not explained
it("edits the agent from its fields; renaming says how past messages change", async () => {
  const { saved } = renderDialog(ATLAS);
  expect(field("Name")).toHaveValue("Atlas");
  expect(field("Instructions")).toHaveValue("Be brief.");
  expect(field("Model")).toHaveValue("gpt-5");
  expect(screen.getByText("Renaming updates how this agent appears in past messages.")).toBeVisible();

  type("Name", "Atlas Prime");
  fireEvent.click(within(dialog("Edit agent")).getByRole("button", { name: "Save" }));

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(saved).toEqual([
    { name: "Atlas Prime", description: "Summarizes the Room", instructions: "Be brief.", model: "gpt-5" },
  ]);
});

// fails if: closing with changes throws them away without asking, or keeping editing loses them
it("leaving with changes asks to discard them; Cancel keeps editing, Discard closes", async () => {
  const { saved } = renderDialog(ATLAS);
  type("Instructions", "Answer in one sentence.");

  fireEvent.click(within(dialog("Edit agent")).getByRole("button", { name: "Cancel" }));
  const confirm = await screen.findByRole("alertdialog", { name: "Discard changes?" });
  fireEvent.click(within(confirm).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(field("Instructions")).toHaveValue("Answer in one sentence.");

  fireEvent.keyDown(dialog("Edit agent"), { key: "Escape" });
  fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Discard" }));

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(saved).toEqual([]);
});

// fails if: closing an untouched form asks for confirmation
it("closing without changes does not ask", async () => {
  renderDialog(ATLAS);

  fireEvent.click(within(dialog("Edit agent")).getByRole("button", { name: "Cancel" }));

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.queryByRole("alertdialog")).toBeNull();
});

// fails if: an agent on a model the environment no longer offers is saved with it, or the form does not say why (#646)
it("an agent on a model no longer offered says so and saves only once another is chosen", async () => {
  const { saved } = renderDialog({ ...ATLAS, model: { id: "gpt-4.1", name: "gpt-4.1" } });
  const warning = "gpt-4.1 isn't available in this workspace anymore. Choose another model.";
  expect(field("Model")).toHaveValue("gpt-4.1");
  expect(screen.getByRole("option", { name: "gpt-4.1 (unavailable)" })).toBeDisabled();
  expect(screen.getByText(warning)).toBeVisible();

  fireEvent.click(within(dialog("Edit agent")).getByRole("button", { name: "Save" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(warning);
  expect(saved).toEqual([]);

  fireEvent.change(field("Model"), { target: { value: "gpt-5-mini" } });
  expect(screen.queryByText(warning)).toBeNull();
  fireEvent.click(within(dialog("Edit agent")).getByRole("button", { name: "Save" }));

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(saved).toEqual([
    { name: "Atlas", description: "Summarizes the Room", instructions: "Be brief.", model: "gpt-5-mini" },
  ]);
});
