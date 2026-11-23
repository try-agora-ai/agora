import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { CallAudioParticipant, CallAudioSession } from "@/lib/call-audio.ts";
import { CallStrip, type CallStripPerson } from "./call-strip.tsx";

// #1215 (ADR-0138): the band above the conversation while the Room is in a call: getting in, who is in it and who is
// speaking, the person's own microphone, and leaving.

const ME = "user_0199e5c2-7f3a-7b4c-8d5e-000000000001";
const BRUNO = "user_0199e5c2-7f3a-7b4c-8d5e-000000000002";
const SCOUT = "agent_0199e5c2-7f3a-7b4c-8d5e-000000000003";
const STRANGER = "user_0199e5c2-7f3a-7b4c-8d5e-000000000009";

const ROOM_PEOPLE: Record<string, CallStripPerson> = {
  [ME]: { kind: "person", name: "Ana", photo: { userId: ME, version: "v1" } },
  [BRUNO]: { kind: "person", name: "Bruno", photo: { userId: BRUNO, version: null } },
  [SCOUT]: { kind: "agent", name: "Scout", agentId: SCOUT },
};
const whoIs = (participant: CallAudioParticipant): CallStripPerson =>
  ROOM_PEOPLE[participant.identity] ?? { kind: "person", name: participant.name, photo: null };

const participant = (identity: string, more: Partial<CallAudioParticipant> = {}): CallAudioParticipant => ({
  identity,
  name: "From the token",
  speaking: false,
  muted: false,
  self: identity === ME,
  ...more,
});

function session(more: Partial<CallAudioSession> = {}): CallAudioSession {
  return {
    status: "connected",
    microphone: "on",
    participants: [participant(ME), participant(BRUNO, { speaking: true }), participant(SCOUT, { muted: true })],
    audioBlocked: false,
    startAudio: vi.fn(),
    setMuted: vi.fn(),
    ...more,
  };
}

function strip(presence: Parameters<typeof CallStrip>[0]["presence"], canEnd = false) {
  const handlers = { onJoin: vi.fn(), onLeave: vi.fn(), onEnd: vi.fn() };
  render(<CallStrip presence={presence} whoIs={whoIs} canEnd={canEnd} ending={false} endError={null} {...handlers} />);
  return handlers;
}

const band = () => screen.getByRole("region", { name: "Call" });
const people = () =>
  within(screen.getByRole("list", { name: "People in the call" }))
    .getAllByRole("listitem")
    .map((item) => {
      // The face's initials are decorative (aria-hidden); the text read is the rest.
      const read = item.cloneNode(true);
      if (!(read instanceof HTMLElement)) throw new Error("A list item is an element");
      for (const hidden of read.querySelectorAll("[aria-hidden]")) hidden.remove();
      return read.textContent;
    });

// fails if: a person outside the call cannot join it, or is offered what only someone in it has
it("out of the call: says one is going on and offers Join call", () => {
  const { onJoin } = strip({ kind: "out" });
  expect(band()).toHaveTextContent("Call in progress");
  fireEvent.click(screen.getByRole("button", { name: "Join call" }));
  expect(onJoin).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("button", { name: "Leave" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Mute" })).toBeNull();
  expect(screen.queryByRole("list", { name: "People in the call" })).toBeNull();
});

// fails if: a person getting in can ask again, or is shown as already in
it("joining: says so, while the token is asked for and while the audio connects", () => {
  strip({ kind: "joining" });
  expect(band()).toHaveTextContent("Joining the call…");
  expect(screen.queryByRole("button", { name: "Join call" })).toBeNull();
  screen.getByRole("button", { name: "Leave" });
});

// fails if: the connecting audio shows as a call one is in
it("joining: the audio still connecting reads as joining, and can be left", () => {
  const { onLeave } = strip({ kind: "in", session: session({ status: "connecting", participants: [] }) });
  expect(band()).toHaveTextContent("Joining the call…");
  fireEvent.click(screen.getByRole("button", { name: "Leave" }));
  expect(onLeave).toHaveBeenCalledTimes(1);
});

// fails if: a participant's name is the token's instead of the Room's, who speaks or is muted does not show, the face
// is not a person's or an agent's, or Mute and Leave do nothing
it("in the call: shows each person and agent, who is speaking and who is muted; mutes and leaves", () => {
  const current = session({
    participants: [
      participant(ME),
      participant(BRUNO, { speaking: true }),
      participant(SCOUT, { muted: true }),
      participant(STRANGER, { name: "Carla" }),
    ],
  });
  const { onLeave } = strip({ kind: "in", session: current });
  expect(band()).toHaveTextContent("In the call");
  expect(people()).toEqual(["Ana (you)", "BrunoSpeaking", "ScoutMuted", "Carla"]);
  const items = within(screen.getByRole("list", { name: "People in the call" })).getAllByRole("listitem");
  expect(items.map((item) => item.querySelector("[data-kind]")?.getAttribute("data-kind"))).toEqual([
    "person",
    "person",
    "agent",
    "person",
  ]);
  expect(items.map((item) => item.dataset.speaking)).toEqual(["false", "true", "false", "false"]);
  const mute = screen.getByRole("button", { name: "Mute" });
  expect(mute).toHaveAttribute("aria-pressed", "false");
  fireEvent.click(mute);
  expect(current.setMuted).toHaveBeenCalledWith(true);
  fireEvent.click(screen.getByRole("button", { name: "Leave" }));
  expect(onLeave).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("button", { name: "Join call" })).toBeNull();
});

// fails if: a muted person is not shown so, or cannot unmute
it("muted: the person's own microphone shows off, and Unmute turns it on", () => {
  const current = session({ microphone: "muted", participants: [participant(ME, { muted: true })] });
  strip({ kind: "in", session: current });
  expect(people()).toEqual(["Ana (you)Muted"]);
  const unmute = screen.getByRole("button", { name: "Unmute" });
  expect(unmute).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(unmute);
  expect(current.setMuted).toHaveBeenCalledWith(false);
});

// fails if: a refused microphone is not told apart, or a button to unmute a microphone that is not there shows
it("without permission for the microphone: says how to allow it, and the person still listens", () => {
  strip({ kind: "in", session: session({ microphone: "blocked" }) });
  expect(screen.getByRole("status")).toHaveTextContent(
    "Your browser blocked the microphone. Allow it in the site settings to talk; you can still listen.",
  );
  expect(screen.queryByRole("button", { name: "Mute" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Unmute" })).toBeNull();
  screen.getByRole("list", { name: "People in the call" });
  screen.getByRole("button", { name: "Leave" });
});

// fails if: a missing microphone reads as a refused one
it("without a microphone: says none was found", () => {
  strip({ kind: "in", session: session({ microphone: "unavailable" }) });
  expect(screen.getByRole("status")).toHaveTextContent(
    "No microphone could be used. Check that one is connected and not in use by another app; you can still listen.",
  );
});

// fails if: the browser holding the audio leaves the person hearing nothing, with no way to turn it on
it("with the audio held by the browser: offers to turn the sound on", () => {
  const current = session({ audioBlocked: true });
  strip({ kind: "in", session: current });
  fireEvent.click(screen.getByRole("button", { name: "Turn on sound" }));
  expect(current.startAudio).toHaveBeenCalledTimes(1);
});

// fails if: a failure to get in is not said, or the person cannot try again
it("error: says why the person is not in the call and offers to join again", () => {
  const { onJoin } = strip({ kind: "failed", message: "Couldn't connect to the call. Try again." });
  expect(screen.getByRole("alert")).toHaveTextContent("Couldn't connect to the call. Try again.");
  fireEvent.click(screen.getByRole("button", { name: "Join call" }));
  expect(onJoin).toHaveBeenCalledTimes(1);
});

// fails if: End call shows to whoever may not end it, or does nothing
it("offers End call only to whoever may end it, and says why it did not end", () => {
  const handlers = { onJoin: vi.fn(), onLeave: vi.fn(), onEnd: vi.fn() };
  const { rerender } = render(
    <CallStrip presence={{ kind: "out" }} whoIs={whoIs} canEnd={false} ending={false} endError={null} {...handlers} />,
  );
  expect(screen.queryByRole("button", { name: "End call" })).toBeNull();
  rerender(
    <CallStrip presence={{ kind: "out" }} whoIs={whoIs} canEnd ending={false} endError="Not allowed." {...handlers} />,
  );
  fireEvent.click(screen.getByRole("button", { name: "End call" }));
  expect(handlers.onEnd).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("alert")).toHaveTextContent("Not allowed.");
});
