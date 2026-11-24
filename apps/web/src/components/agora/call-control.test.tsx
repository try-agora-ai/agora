import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { CallControl, type CallControlState } from "./call-control.tsx";

// #1294: the Room header's one call control: the two ways to start a call while none goes on, and the live call, with
// Join call for whoever is out, once one does.

const SCOUT = { kind: "agent" as const, agentId: "agent_0198c0de00007000800000000000000a", name: "Scout" };

function control(state: CallControlState) {
  render(<CallControl state={state} />);
}

async function openMenu() {
  fireEvent.keyDown(screen.getByRole("button", { name: "Call" }), { key: "Enter" });
  return screen.findAllByRole("menuitem");
}

it("offers both ways to start a call, each opening its dialog", async () => {
  const onStart = vi.fn();
  const onBring = vi.fn();
  control({ kind: "idle", canStart: true, canBring: true, onStart, onBring });
  expect(screen.getByRole("button", { name: "Call" })).toHaveAttribute("aria-haspopup", "menu");
  expect((await openMenu()).map((item) => item.textContent)).toEqual([
    "Start a call in this Room",
    "Bring an agent to a meeting",
  ]);
  fireEvent.click(screen.getByRole("menuitem", { name: "Bring an agent to a meeting" }));
  await waitFor(() => expect(screen.queryByRole("menuitem")).toBeNull());
  expect(onBring).toHaveBeenCalledOnce();
  await openMenu();
  fireEvent.click(screen.getByRole("menuitem", { name: "Start a call in this Room" }));
  await waitFor(() => expect(onStart).toHaveBeenCalledOnce());
});

it("offers only the ways the person may use", async () => {
  control({ kind: "idle", canStart: false, canBring: true, onStart: vi.fn(), onBring: vi.fn() });
  expect((await openMenu()).map((item) => item.textContent)).toEqual(["Bring an agent to a meeting"]);
});

it("shows a call in progress, with its agents, and joins it for whoever is out", () => {
  const onJoin = vi.fn();
  control({ kind: "room", presence: "out", who: [SCOUT], onJoin, onShow: vi.fn() });
  const join = screen.getByRole("button", { name: "Join call" });
  expect(join).toHaveAccessibleDescription("Call in progress with Scout");
  expect(screen.queryByRole("button", { name: "Call" })).toBeNull();
  fireEvent.click(join);
  expect(onJoin).toHaveBeenCalledOnce();
});

it("says the person is joining, and does not join twice", () => {
  const onJoin = vi.fn();
  control({ kind: "room", presence: "joining", who: [], onJoin, onShow: vi.fn() });
  const joining = screen.getByRole("button", { name: "Joining call…" });
  expect(joining).toBeDisabled();
  expect(joining).toHaveAccessibleDescription("Call in progress");
});

it("takes whoever is in the call to its controls", () => {
  const onShow = vi.fn();
  control({ kind: "room", presence: "in", who: [SCOUT], onJoin: vi.fn(), onShow });
  expect(screen.queryByRole("button", { name: "Join call" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "In call" }));
  expect(onShow).toHaveBeenCalledOnce();
});

it("names the external meeting a call is in, and takes the person to it", () => {
  const onShow = vi.fn();
  control({ kind: "meeting", platform: "google_meet", who: [SCOUT], onShow });
  const meeting = screen.getByRole("button", { name: "Call in Google Meet" });
  expect(meeting).toHaveAccessibleDescription("Scout is in the call");
  fireEvent.click(meeting);
  expect(onShow).toHaveBeenCalledOnce();
});
