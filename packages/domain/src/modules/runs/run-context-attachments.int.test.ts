import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { mentionOf, roomWithAgent } from "../../testing/runs.ts";
import { postMessage, uploadAttachment } from "../rooms/index.ts";
import { queueRuns } from "./queue-runs.ts";
import { buildRunContext } from "./run-context.ts";

// #709 (c2b): the run of an agent mentioned in a message with files reads them: the text of each, cut to the budget,
// each image for the runtime to show the model, and a line for one it cannot read. Older messages name their files.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const LARGE_BUDGET = 100_000;
const AT = "[Thu 2026-01-01 00:00] [Ada]: ";
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

async function attach(deps: TestDeps, auth: AuthContext, roomId: string, name: string, content: Uint8Array) {
  const sent = await uploadAttachment(deps, auth, { roomId, name, content: new Uint8Array(content) });
  if (!sent.ok) throw new Error(sent.error.code);
  return sent.value.id;
}

const text = (value: string) => new TextEncoder().encode(value);

/** Ada's Room with Atlas, a message of hers with `files`, and the run it asks of Atlas. */
async function runWithFiles(deps: TestDeps, files: Array<[string, Uint8Array]>, words = "@Atlas read these") {
  const scene = await roomWithAgent(deps, ada, "we ship on Friday");
  const ids = [];
  for (const [name, content] of files) {
    const id = await attach(deps, scene.owner, scene.roomId, name, content);
    // The Connectors read each file as its text, unless the test says otherwise.
    deps.messageAttachments.willRead(id, { kind: "text", text: new TextDecoder().decode(content), cut: false });
    ids.push(id);
  }
  const message = await postMessage(deps, scene.owner, {
    roomId: scene.roomId,
    eventId: randomUUID(),
    text: words,
    ...mentionOf(words, scene.agentId),
    attachments: ids,
  });
  if (!message.ok) throw new Error(message.error.code);
  const [run] = await queueRuns(deps, scene.owner, {
    roomId: scene.roomId,
    triggerSeq: message.value.event.seq,
    agentIds: [scene.agentId],
  });
  return { ...scene, ids, runId: run?.runId ?? "" };
}

// fails if: the request's text file is not read whole, its image is not handed to the runtime, or one it cannot read
// goes unsaid
it("the request's files go with it: the text of each, its images for the runtime, a line for one not read", async () => {
  const deps = makeTestDeps();
  const { owner, runId, ids } = await runWithFiles(deps, [
    ["Plan.md", text("# Plan\nFriday.")],
    ["Board.png", PNG],
    ["Model.xlsx", text("x")],
  ]);
  deps.messageAttachments.willRead(ids[1] ?? "", { kind: "image", mediaType: "image/png", data: "iVBORw==" });
  deps.messageAttachments.willRead(ids[2] ?? "", { kind: "unreadable", reason: "unsupported_type" });

  const context = await buildRunContext(deps, owner, { runId, contextTokens: LARGE_BUDGET });

  if (!context.ok) throw new Error(context.error.code);
  expect(context.value.messages).toEqual([
    `${AT}we ship on Friday`,
    [
      `${AT}@Atlas read these`,
      '<attachment name="Plan.md">\n# Plan\nFriday.\n</attachment>',
      '<attachment name="Board.png" image="sent with this message" />',
      '<attachment name="Model.xlsx" unreadable="unsupported_type" />',
    ].join("\n"),
  ]);
  expect(context.value.images).toEqual([{ name: "Board.png", mediaType: "image/png", data: "iVBORw==" }]);
  expect(deps.messageAttachments.contentsRead).toEqual(ids);
  expect(deps.logger.lines.find((line) => line.msg === "run attachments read")).toMatchObject({
    runId: `run_${runId}`,
    texts: 1,
    images: 1,
    unreadable: 1,
  });
});

// fails if: an older message's files are read for the run, or are not named at all
it("an older message's files are named, not read", async () => {
  const deps = makeTestDeps();
  const scene = await roomWithAgent(deps, ada, "we ship on Friday");
  const older = await attach(deps, scene.owner, scene.roomId, "Old.md", text("old"));
  const notes = await attach(deps, scene.owner, scene.roomId, "Notes.md", text("notes"));
  await postMessage(deps, scene.owner, {
    roomId: scene.roomId,
    eventId: randomUUID(),
    text: "",
    attachments: [older, notes],
  });
  const words = "@Atlas sum it up";
  const request = await postMessage(deps, scene.owner, {
    roomId: scene.roomId,
    eventId: randomUUID(),
    text: words,
    ...mentionOf(words, scene.agentId),
  });
  if (!request.ok) throw new Error(request.error.code);
  const [run] = await queueRuns(deps, scene.owner, {
    roomId: scene.roomId,
    triggerSeq: request.value.event.seq,
    agentIds: [scene.agentId],
  });

  const context = await buildRunContext(deps, scene.owner, { runId: run?.runId ?? "", contextTokens: LARGE_BUDGET });

  expect(context.ok && context.value.messages).toEqual([
    `${AT}we ship on Friday`,
    `${AT} [Attached: Old.md, Notes.md]`,
    `${AT}@Atlas sum it up`,
  ]);
  expect(context.ok && "images" in context.value).toBe(false);
  expect(deps.messageAttachments.contentsRead).toEqual([]);
  expect(deps.logger.lines.filter((line) => line.msg === "run attachments read")).toEqual([]);
});

// fails if: a file's text spends more than what the budget leaves after the request, or its cut is not said
it("a file's text is cut to what the budget leaves after the request, and says it was cut", async () => {
  const deps = makeTestDeps();
  const { owner, runId } = await runWithFiles(deps, [
    ["Long.txt", text("a".repeat(4_000))],
    ["More.txt", text("b".repeat(4_000))],
  ]);
  const whole = await buildRunContext(deps, owner, { runId, contextTokens: LARGE_BUDGET });
  if (!whole.ok) throw new Error(whole.error.code);
  const sectionAndRequest = whole.value.contextSectionTokens + Math.ceil(`${AT}@Atlas read these`.length / 4);

  const cut = await buildRunContext(deps, owner, { runId, contextTokens: sectionAndRequest + 1_100 });

  expect(cut.ok && cut.value.messages).toEqual([
    [
      `${AT}@Atlas read these`,
      `<attachment name="Long.txt">\n${"a".repeat(4_000)}\n</attachment>`,
      `<attachment name="More.txt" cut="true">\n${"b".repeat(400)}\n</attachment>`,
    ].join("\n"),
  ]);
});

// fails if: a file the Connectors cut at their ceiling reads as whole
it("a file the Connectors cut at their ceiling says it was cut", async () => {
  const deps = makeTestDeps();
  const { owner, runId, ids } = await runWithFiles(deps, [["Big.pdf", text("start")]]);
  deps.messageAttachments.willRead(ids[0] ?? "", { kind: "text", text: "start", cut: true });

  const context = await buildRunContext(deps, owner, { runId, contextTokens: LARGE_BUDGET });

  expect(context.ok && context.value.messages.at(-1)).toBe(
    `${AT}@Atlas read these\n<attachment name="Big.pdf" cut="true">\nstart\n</attachment>`,
  );
});

// fails if: a file that could not be read now (the Connectors or the Core down) stops the run, or goes unsaid
it("a file that cannot be read now is said so, and the run goes on", async () => {
  const deps = makeTestDeps();
  const { owner, runId, ids } = await runWithFiles(deps, [
    ["Deck.pdf", text("x")],
    ["Gone.md", text("y")],
  ]);
  deps.messageAttachments.willRead(ids[0] ?? "", { kind: "unreadable", reason: "unavailable" });
  deps.messageAttachments.willRead(ids[1] ?? "", undefined);

  const context = await buildRunContext(deps, owner, { runId, contextTokens: LARGE_BUDGET });

  expect(context.ok && context.value.messages.at(-1)).toBe(
    [
      `${AT}@Atlas read these`,
      '<attachment name="Deck.pdf" unreadable="unavailable" />',
      '<attachment name="Gone.md" unreadable="unavailable" />',
    ].join("\n"),
  );
});

// fails if: a file's text or name reaches the logs, or the count of what the run read is not logged
it("the run logs how many files it read, by kind, and never their names nor text", async () => {
  const deps = makeTestDeps();
  const canary = "zqcanaryxv";
  const { owner, runId, ids } = await runWithFiles(deps, [
    [`${canary}.md`, text(`${canary} text`)],
    [`${canary}.png`, PNG],
  ]);
  deps.messageAttachments.willRead(ids[1] ?? "", { kind: "image", mediaType: "image/png", data: "iVBORw==" });

  await buildRunContext(deps, owner, { runId, contextTokens: LARGE_BUDGET });

  const lines = deps.logger.lines.map((line) => JSON.stringify(line));
  expect(lines.filter((line) => line.includes(canary))).toEqual([]);
  expect(deps.logger.lines.find((line) => line.msg === "run attachments read")).toMatchObject({
    texts: 1,
    images: 1,
    unreadable: 0,
  });
});
