import { describe, expect, it } from "vitest";
import type { RoomMessage } from "../rooms/index.ts";
import { spokenReplySection } from "./colleague-tone.ts";
import { checkRunContext, conversationLineOf } from "./run-context.ts";

// #307, G1 of the Room Output Gate: every item of a run's context says where it came from, and only the run's Room and
// the agent version it was asked with may feed it; any other origin brings the assembly down (it fails closed).

const run = { roomId: "room-launch", agentVersionId: "version-7" };

describe("checkRunContext", () => {
  // fails if: an item of the run's own Room or agent version is refused
  it("accepts items of the run's Room and of its agent version", () => {
    expect(() =>
      checkRunContext(run, [
        { origin: { kind: "room", roomId: "room-launch" }, text: "[Mon 2026-01-05 09:00] [Ada]: when?" },
        { origin: { kind: "agent_version", agentVersionId: "version-7" }, text: "Answer in one sentence." },
      ]),
    ).not.toThrow();
  });

  // fails if: an item of another Room, or of another agent version, reaches the model
  it.each([
    { case: "a message of another Room", origin: { kind: "room" as const, roomId: "room-hr" } },
    {
      case: "instructions of another agent version",
      origin: { kind: "agent_version" as const, agentVersionId: "version-6" },
    },
  ])("refuses the whole context when it holds $case", ({ origin }) => {
    const items = [
      { origin: { kind: "room" as const, roomId: "room-launch" }, text: "[Mon 2026-01-05 09:00] [Ada]: when?" },
      { origin, text: "We ship zebracanary on Monday." },
    ];

    expect(() => checkRunContext(run, items)).toThrow(`A run's context holds an item of another ${origin.kind}`);
  });

  // fails if: the refusal repeats what the foreign item says, which then reaches the logs (ADR-0014)
  it("refuses without repeating the item", () => {
    const items = [{ origin: { kind: "room" as const, roomId: "room-hr" }, text: "We ship zebracanary on Monday." }];

    expect(() => checkRunContext(run, items)).toThrow(
      expect.objectContaining({ message: expect.not.stringContaining("zebracanary") }),
    );
  });
});

// fails if: G1 rejects the Room's admitted memory or accepts another Room/workspace's memory or an unknown origin
it("checks memory origins against both the Run's workspace and Room", () => {
  const current = { ...run, workspaceId: "workspace-acme" };
  const item = (workspaceId: string, roomId: string) => ({
    origin: { kind: "room_memory" as const, workspaceId, roomId, memoryId: "memory-one" },
    text: "Private memory canary",
  });
  expect(() => checkRunContext(current, [item("workspace-acme", "room-launch")])).not.toThrow();
  expect(() => checkRunContext(current, [item("workspace-other", "room-launch")])).toThrow();
  expect(() => checkRunContext(current, [item("workspace-acme", "room-other")])).toThrow();
  expect(() =>
    Reflect.apply(checkRunContext, undefined, [
      current,
      [{ origin: { kind: "unknown", agentVersionId: "version-7" }, text: "canary" }],
    ]),
  ).toThrow();
});

// fails if: G1 admits facts, history or snapshots through Metis's current-Room decision scope
it("accepts only current decisions and commitments in the my_rooms origin set", () => {
  const metis = { ...run, workspaceId: "workspace-acme" };
  const decision = {
    kind: "room_memory" as const,
    workspaceId: "workspace-acme",
    roomId: "room-other",
    memoryId: "version-one",
    memoryKind: "decision" as const,
    status: "active" as const,
  };
  expect(() => checkRunContext(metis, [{ origin: decision, text: "canary" }], ["room-other"])).not.toThrow();
  expect(() =>
    checkRunContext(metis, [{ origin: { ...decision, memoryKind: "fact" }, text: "canary" }], ["room-other"]),
  ).toThrow();
  expect(() =>
    checkRunContext(metis, [{ origin: { ...decision, status: "superseded" }, text: "canary" }], ["room-other"]),
  ).toThrow();
  expect(() => checkRunContext(metis, [{ origin: decision, text: "canary" }], [])).toThrow();
  expect(() =>
    checkRunContext(
      metis,
      [{ origin: { ...decision, workspaceId: "workspace-other" }, text: "canary" }],
      ["room-other"],
    ),
  ).toThrow();
  expect(() =>
    checkRunContext(
      metis,
      [
        {
          origin: { kind: "room_memory", workspaceId: "workspace-acme", roomId: "room-other", snapshotId: "snapshot" },
          text: "canary",
        },
      ],
      ["room-other"],
    ),
  ).toThrow();
});

// #1269: in an external meeting, a guest may show a Room member's name; the mark comes from the missing `user_…`.
describe("a line spoken in a call", () => {
  const spokenLine = (externalSpeaker: boolean): RoomMessage => ({
    roomId: "room-launch",
    seq: 7,
    author: { type: "system" },
    speaker: "Ana Souza",
    ...(externalSpeaker && { externalSpeaker: true as const }),
    createdAt: new Date("2026-01-05T09:00:00Z"),
    text: "What did we decide on pricing?",
    attachments: [],
  });

  // fails if: a guest of an external meeting showing a member's name reads like the member, or a member like a guest
  it("marks the external meeting's speaker as a guest, by the missing person, not by the name", () => {
    expect(conversationLineOf(spokenLine(false), new Map())).toBe(
      "[Mon 2026-01-05 09:00] [Ana Souza · call]: What did we decide on pricing?",
    );
    expect(conversationLineOf(spokenLine(true), new Map())).toBe(
      "[Mon 2026-01-05 09:00] [Ana Souza · call · external guest]: What did we decide on pricing?",
    );
  });

  // fails if: the spoken reply's instructions do not say that outsiders hear it, or say it of a call inside the Room
  it("tells the agent that outsiders are listening only in an external meeting", () => {
    const external = spokenReplySection({ external: true });
    expect(external).toContain("people from outside the Room are listening");
    expect(external).toContain("`· external guest`");
    expect(external).toContain("unless the person who brought you to the meeting asked you to share it");
    expect(spokenReplySection({ external: false })).not.toContain("external");
  });
});
