import type { AgentResponse } from "@agora/contracts";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { expect, it } from "vitest";
import { AgentProfile } from "./agent-profile.tsx";

const ADA = { id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4", name: "Ada Lovelace" };
const ATLAS: AgentResponse = {
  id: "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1",
  name: "Atlas",
  description: "Atlas works in Rooms",
  instructions: "Be brief.",
  model: { id: "gpt-5", name: "GPT-5" },
  version: 1,
  archived: false,
  createdBy: ADA,
  editedBy: ADA,
  canManage: true,
  tools: [],
  skills: [],
};

/** The profile as the catalog opens it: the row's "Open Atlas" sets the agent, closing sets it back to `null`. */
function Harness() {
  const [agent, setAgent] = useState<AgentResponse | null>(null);
  return (
    <>
      <button type="button" onClick={() => setAgent(ATLAS)}>
        Open Atlas
      </button>
      <AgentProfile
        agent={agent}
        onClose={() => setAgent(null)}
        onEdit={() => undefined}
        onArchive={() => undefined}
        onRestore={() => undefined}
      />
    </>
  );
}

const sheet = () => screen.getByRole("dialog", { name: "Atlas" });

// fails if: closing the profile leaves the focus on the page's body instead of the row that opened it
it.each([
  { how: "Esc", close: () => fireEvent.keyDown(sheet(), { key: "Escape" }) },
  { how: "The X", close: () => fireEvent.click(within(sheet()).getByRole("button", { name: "Close" })) },
])("$how gives the focus back to the row that opened the profile", async ({ close }) => {
  render(<Harness />);
  const opener = screen.getByRole("button", { name: "Open Atlas" });
  opener.focus();
  fireEvent.click(opener);
  expect(sheet()).toBeVisible();

  close();

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await waitFor(() => expect(opener).toHaveFocus());
});
