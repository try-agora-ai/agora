import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { StartCallDialog } from "./start-call-dialog.tsx";

// #1215 (ADR-0138): "Start call", a call inside the Room itself, with up to three of the Room's agents.

const AGENTS = [
  { agentId: "agent_0199e5c2-7f3a-7b4c-8d5e-000000000001", name: "Scout" },
  { agentId: "agent_0199e5c2-7f3a-7b4c-8d5e-000000000002", name: "Ledger" },
  { agentId: "agent_0199e5c2-7f3a-7b4c-8d5e-000000000003", name: "Muse" },
  { agentId: "agent_0199e5c2-7f3a-7b4c-8d5e-000000000004", name: "Atlas" },
];

function dialog(onSubmit: (ids: string[]) => Promise<string | null> = async () => null) {
  const submit = vi.fn(onSubmit);
  const onClose = vi.fn();
  render(<StartCallDialog open onClose={onClose} agents={AGENTS} onSubmit={submit} />);
  return { submit, onClose };
}
const start = () => fireEvent.click(screen.getByRole("button", { name: "Start call" }));

// fails if: a call with no agent reaches the API, or the dialog still asks for a Google Meet link
it("asks only for the agents, and refuses a call with none", async () => {
  const { submit } = dialog();
  expect(screen.getByRole("dialog", { name: "Start call" })).toBeVisible();
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(screen.getByRole("note", { name: "About calls" })).toHaveTextContent(
    "The call happens here in the Room: the Room's active members can join it, voice only.",
  );
  start();
  expect(await screen.findByRole("alert")).toHaveTextContent("Choose at least one agent.");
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

// fails if: the agents picked are not the ones sent, or the dialog stays open
it("sends the agents picked, then closes", async () => {
  const { submit, onClose } = dialog();
  fireEvent.click(screen.getByRole("checkbox", { name: "Ledger" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Scout" }));
  start();
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  expect(submit).toHaveBeenCalledWith([
    "agent_0199e5c2-7f3a-7b4c-8d5e-000000000002",
    "agent_0199e5c2-7f3a-7b4c-8d5e-000000000001",
  ]);
  expect(screen.queryByRole("alert")).toBeNull();
});

// fails if: the API's refusal is lost, or the dialog closes on it
it("shows why the call did not start and keeps the dialog open", async () => {
  const { onClose } = dialog(async () => "This Room is already in a call. End it before starting another.");
  fireEvent.click(screen.getByRole("checkbox", { name: "Muse" }));
  start();
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "This Room is already in a call. End it before starting another.",
  );
  expect(onClose).not.toHaveBeenCalled();
  expect(screen.getByRole("checkbox", { name: "Muse" })).toBeChecked();
});
