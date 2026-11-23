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

// #1244 (ADR-0143): the same dialog brings the agents to an external meeting, with its link.
function meetingDialog(onSubmit: (ids: string[], url?: string) => Promise<string | null> = async () => null) {
  const submit = vi.fn(onSubmit);
  const onClose = vi.fn();
  render(<StartCallDialog open place="meeting" onClose={onClose} agents={AGENTS} onSubmit={submit} />);
  return { submit, onClose };
}
const link = () => screen.getByRole("textbox", { name: "Meeting link" });
const bring = () => fireEvent.click(screen.getByRole("button", { name: "Bring to meeting" }));

// fails if: a link of no platform we take reaches the API, or the person is not told what is taken
it("refuses a link that is not of Google Meet, Zoom or Teams, and says what is taken", async () => {
  const { submit } = meetingDialog();
  expect(screen.getByRole("dialog", { name: "Bring agent to meeting" })).toBeVisible();
  fireEvent.click(screen.getByRole("checkbox", { name: "Atlas" }));
  bring();
  expect(await screen.findByRole("alert")).toHaveTextContent("Paste the meeting link.");
  fireEvent.change(link(), { target: { value: "https://example.com/meeting/123" } });
  bring();
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "This is not a meeting link the agents can join. Paste a Google Meet, Zoom or Microsoft Teams meeting link.",
  );
  expect(link()).toHaveAttribute("aria-invalid", "true");
  expect(submit).not.toHaveBeenCalled();
});

// fails if: the platform of the link is not recognized, or the link and the agents are not the ones sent
it.each([
  ["https://meet.google.com/abc-defg-hij", "Google Meet meeting."],
  ["https://us06web.zoom.us/j/81234567890?pwd=abc123", "Zoom meeting."],
  ["https://teams.microsoft.com/meet/123456789", "Microsoft Teams meeting."],
])("recognizes %s and brings the agents picked to it", async (url, recognized) => {
  const { submit, onClose } = meetingDialog();
  fireEvent.change(link(), { target: { value: ` ${url} ` } });
  expect(screen.getByText(recognized)).toBeVisible();
  fireEvent.click(screen.getByRole("checkbox", { name: "Atlas" }));
  bring();
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  expect(submit).toHaveBeenCalledWith(["agent_0199e5c2-7f3a-7b4c-8d5e-000000000004"], url);
});

// fails if: a meeting with no agent reaches the API
it("asks for an agent to bring to the meeting", async () => {
  const { submit } = meetingDialog();
  fireEvent.change(link(), { target: { value: "https://meet.google.com/abc-defg-hij" } });
  bring();
  expect(await screen.findByRole("alert")).toHaveTextContent("Choose at least one agent.");
  expect(submit).not.toHaveBeenCalled();
});
