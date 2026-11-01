import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { FakeAgentRuntime, makeTestDeps } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { readAgoraHelp } from "../agora-help.ts";
import { createAgentAssistActivities } from "./agent-assists.ts";

// #766, ADR-0083: Metis answers with its "Agora help" Skill, which reads the usage guide of `help/` from disk.

const ask = { workspaceId: "w1", userId: "u1", requestId: "q1" };
// ADR-0084: the keys of the ask and of its answer, as the API leaves them.
const ASK_KEY = "agent-assist:w1:u1:q1";
const ANSWER_KEY = "agent-assist:w1:u1:q1:result";

// fails if: asking Metis how to give an agent knowledge does not bring the answer the guide's page on knowledge gives
it("asked how to give an agent knowledge, Metis answers with the guide's page on it", async () => {
  const deps = makeTestDeps();
  await deps.redis.ping();
  const question = JSON.stringify({
    model: "test-small",
    systemPrompt: "You are Metis.",
    messages: ["[Person]: how do I give an agent knowledge?"],
  });
  await deps.redis.putExpiring(ASK_KEY, question, 120);
  await deps.redis.putExpiring(ANSWER_KEY, "", 120);
  // As the model does: it reads the page on knowledge and quotes the line that answers.
  const model = new FakeAgentRuntime().willCallTool("read_agora_help", { page: "knowledge" }, (page) =>
    JSON.stringify({
      text: page.split("\n").find((line) => line.includes("Add knowledge")) ?? "Not in the guide.",
      suggestions: [],
    }),
  );
  const activities = createAgentAssistActivities({
    redis: deps.redis,
    agentRuntime: model,
    agoraHelp: readAgoraHelp(),
  });

  await activities.assistAgent(ask);

  const answer = JSON.parse((await deps.redis.take(ANSWER_KEY)) ?? "{}");
  expect(answer.text).toContain("**Add knowledge** in the agent editor");
  expect(model.toolsOffered).toEqual([["read_agora_help"]]);
});

// fails if: the guide read from disk leaves out a page of `help/`
it("the guide is every page of help/, by name", () => {
  const guide = readAgoraHelp();

  expect([...guide.keys()].sort()).toEqual([
    "README",
    "access",
    "agents",
    "knowledge",
    "manage",
    "rooms",
    "skills",
    "tools",
  ]);
  expect(guide.get("README")).toMatch(/^# Agora help\n/);
});

// fails if: a file of the folder that is not a page of Markdown is read as one
it("a file that is not a page of Markdown is not read", () => {
  const folder = mkdtempSync(join(tmpdir(), "agora-help-"));
  writeFileSync(join(folder, "rooms.md"), "# Rooms");
  writeFileSync(join(folder, "notes.txt"), "not a page");
  writeFileSync(join(folder, "draft.md.bak"), "not a page either");

  const guide = readAgoraHelp(pathToFileURL(`${folder}/`));

  expect([...guide.entries()]).toEqual([["rooms", "# Rooms"]]);
  rmSync(folder, { recursive: true });
});
