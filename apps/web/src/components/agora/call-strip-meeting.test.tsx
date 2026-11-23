import type { MeetingState } from "@agora/contracts";
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { CallStrip, type CallStripMeeting } from "./call-strip.tsx";

// #1244 (ADR-0143): the band of a call in an external meeting: where the agents are in it, what the person can do in
// each state, Remove from meeting, and no audio of the Room to join.

function strip(meeting: Partial<CallStripMeeting> = {}, canEnd = true) {
  const handlers = { onJoin: vi.fn(), onLeave: vi.fn(), onEnd: vi.fn(), onRetry: vi.fn() };
  render(
    <CallStrip
      presence={{ kind: "out" }}
      meeting={{ platform: "google_meet", state: "joining", agentNames: ["Atlas"], ...meeting }}
      whoIs={() => ({ kind: "person", name: "Nobody", photo: null })}
      canEnd={canEnd}
      ending={false}
      endError={null}
      {...handlers}
    />,
  );
  return handlers;
}

const band = () => screen.getByRole("region", { name: "Call" });
const button = (name: string) => screen.queryByRole("button", { name });

const STATES: Array<{ state: MeetingState | null; title: string; hint: string | null; over: boolean }> = [
  { state: null, title: "Atlas is joining the Google Meet meeting…", hint: null, over: false },
  { state: "joining", title: "Atlas is joining the Google Meet meeting…", hint: null, over: false },
  {
    state: "lobby",
    title: "Waiting for the host to let Atlas in",
    hint: "Ask the meeting's host to admit Atlas in Google Meet.",
    over: false,
  },
  {
    state: "in_call",
    title: "Atlas is in the Google Meet meeting",
    hint: "The conversation happens in the meeting; what is said comes to this Room.",
    over: false,
  },
  {
    state: "denied",
    title: "Google Meet did not let Atlas in",
    hint: "Ask the host to admit Atlas when it asks to join, then try again.",
    over: true,
  },
  {
    state: "left",
    title: "Atlas left the Google Meet meeting",
    hint: "Try again to bring them back to it.",
    over: true,
  },
  {
    state: "failed",
    title: "Atlas couldn't stay in the Google Meet meeting",
    hint: "Try again in a moment.",
    over: true,
  },
];

// fails if: a state of the gateway is not told, does not say what to do, or offers the Room's audio
it.each(STATES)(
  "in the meeting's state $state, the band says where the agent is and what to do",
  ({ state, title, hint, over }) => {
    strip({ state });
    expect(screen.getByRole("status")).toHaveTextContent(title);
    if (hint !== null) expect(band()).toHaveTextContent(hint);
    expect(button("Join call")).toBeNull();
    expect(button("Leave")).toBeNull();
    expect(button("Try again") !== null).toBe(over);
    expect(button(over ? "End call" : "Remove from meeting")).toBeVisible();
  },
);

// fails if: Remove from meeting or Try again does not reach the Room's call
it("removes the agents from the meeting, and tries again once the meeting refused them", () => {
  const inCall = strip({ state: "in_call" });
  fireEvent.click(screen.getByRole("button", { name: "Remove from meeting" }));
  expect(inCall.onEnd).toHaveBeenCalledTimes(1);
  document.body.innerHTML = "";

  const denied = strip({ state: "denied" });
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(denied.onRetry).toHaveBeenCalledTimes(1);
  expect(denied.onEnd).not.toHaveBeenCalled();
});

// fails if: someone who cannot end the call is offered to, or is not told who can try again
it("a member who cannot end the call sees the state and who can try again, without the controls", () => {
  strip({ state: "denied" }, false);
  expect(button("Try again")).toBeNull();
  expect(button("End call")).toBeNull();
  expect(band()).toHaveTextContent("Whoever brought them, or an admin of the Room, can try again.");
});

// fails if: several agents are named as one, or the platform's name is the code's
it("names every agent brought, on the meeting's platform", () => {
  strip({ platform: "teams", state: "in_call", agentNames: ["Atlas", "Scout", "Muse"] });
  expect(screen.getByRole("status")).toHaveTextContent("Atlas, Scout and Muse are in the Microsoft Teams meeting");
});
