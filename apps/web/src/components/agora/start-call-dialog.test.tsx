import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { AddAgentToCallDialog } from "./add-agent-to-call-dialog.tsx";

// #1043: "Add agent to call", the Google Meet link and up to three of the Room's agents.

const AGENTS = [
  { agentId: "agent_0199e5c2-7f3a-7b4c-8d5e-000000000001", name: "Scout" },
  { agentId: "agent_0199e5c2-7f3a-7b4c-8d5e-000000000002", name: "Ledger" },
  { agentId: "agent_0199e5c2-7f3a-7b4c-8d5e-000000000003", name: "Muse" },
  { agentId: "agent_0199e5c2-7f3a-7b4c-8d5e-000000000004", name: "Atlas" },
];
const MEET = "https://meet.google.com/abc-defg-hij";

function dialog(onSubmit: (url: string, ids: string[]) => Promise<string | null> = async () => null) {
  const submit = vi.fn(onSubmit);
  const onClose = vi.fn();
  render(<AddAgentToCallDialog open onClose={onClose} agents={AGENTS} onSubmit={submit} />);
  return { submit, onClose };
}
const link = () => screen.getByRole("textbox", { name: "Google Meet link" });
const add = () => fireEvent.click(screen.getByRole("button", { name: "Add to call" }));

// fails if: a link that is not a Google Meet one, or no agent at all, reaches the API
it("refuses a link that is not a Google Meet one and a call with no agent", async () => {
  const { submit } = dialog();
  expect(screen.getByRole("note", { name: "About calls" })).toHaveTextContent(
    "Everyone in the meeting will hear the agents, and what is said in the call is transcribed into this Room.",
  );
  fireEvent.change(link(), { target: { value: "https://zoom.us/j/123" } });
  add();
  const alerts = await screen.findAllByRole("alert");
  expect(alerts.map((alert) => alert.textContent)).toEqual([
    "Enter a Google Meet link, like https://meet.google.com/abc-defg-hij.",
    "Choose at least one agent.",
  ]);
  expect(link()).toHaveAttribute("aria-invalid", "true");
  expect(submit).not.toHaveBeenCalled();
});

// fails if: a fourth agent can be picked, beyond the contract's limit
it("takes up to three agents", () => {
  dialog();
  for (const name of ["Scout", "Ledger", "Muse"]) fireEvent.click(screen.getByRole("checkbox", { name }));
  expect(screen.getByRole("checkbox", { name: "Atlas" })).toBeDisabled();
  fireEvent.click(screen.getByRole("checkbox", { name: "Muse" }));
  expect(screen.getByRole("checkbox", { name: "Atlas" })).toBeEnabled();
});

// fails if: the link is sent untrimmed, or the agents picked are not the ones sent
it("sends the Meet link and the agents picked, then closes", async () => {
  const { submit, onClose } = dialog();
  fireEvent.change(link(), { target: { value: `  ${MEET}  ` } });
  fireEvent.click(screen.getByRole("checkbox", { name: "Ledger" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Scout" }));
  add();
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  expect(submit).toHaveBeenCalledWith(MEET, [
    "agent_0199e5c2-7f3a-7b4c-8d5e-000000000002",
    "agent_0199e5c2-7f3a-7b4c-8d5e-000000000001",
  ]);
  expect(screen.queryByRole("alert")).toBeNull();
});

// fails if: the API's refusal is lost, or the dialog closes on it
it("shows why the call did not start and keeps the dialog open", async () => {
  const { onClose } = dialog(async () => "This Room is already in a call. End it before starting another.");
  fireEvent.change(link(), { target: { value: MEET } });
  fireEvent.click(screen.getByRole("checkbox", { name: "Muse" }));
  add();
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "This Room is already in a call. End it before starting another.",
  );
  expect(onClose).not.toHaveBeenCalled();
  expect(link()).toHaveValue(MEET);
});
