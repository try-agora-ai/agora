import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { usageCostBySource } from "@agora/domain";
import { FakeAgentRuntime, makeTestDeps, ownerOfNewWorkspace } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { readAgoraHelp } from "../agora-help.ts";
import { createAgentAssistActivities } from "./agent-assists.ts";

// #766, ADR-0083: Metis answers with its "Agora help" Skill, which reads the usage guide of `help/` from disk.

/** An ask of a person of a new workspace, and its keys and its answer's, as the API leaves them (ADR-0084). */
async function askOf(deps: ReturnType<typeof makeTestDeps>) {
  const { auth } = await ownerOfNewWorkspace(deps, { subject: "ada", email: "ada@acme.test", name: "Ada" });
  const ask = { workspaceId: auth.workspaceId, userId: auth.userId, requestId: "q1" };
  const key = `agent-assist:${auth.workspaceId}:${auth.userId}:q1`;
  return { auth, ask, ASK_KEY: key, ANSWER_KEY: `${key}:result` };
}

// fails if: asking Metis how to give an agent knowledge does not bring the answer the guide's page on knowledge gives
it("asked how to give an agent knowledge, Metis answers with the guide's page on it", async () => {
  const deps = makeTestDeps();
  await deps.redis.ping();
  const { ask, ASK_KEY, ANSWER_KEY } = await askOf(deps);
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
  const activities = createAgentAssistActivities({ ...deps, agentRuntime: model, agoraHelp: readAgoraHelp() });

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

// fails if: an answer's calls to the model are not usage events of the asker's workspace, one per call, or the same ask
// run again (a retried activity, the ask already taken) writes them again
it("each call an answer took is one usage event of the asker's workspace, once", async () => {
  const deps = makeTestDeps();
  await deps.redis.ping();
  const { auth, ask, ASK_KEY, ANSWER_KEY } = await askOf(deps);
  const stored = JSON.stringify({ model: "test-small", systemPrompt: "You are Metis.", messages: ["[Person]: hi"] });
  await deps.redis.putExpiring(ASK_KEY, stored, 120);
  await deps.redis.putExpiring(ANSWER_KEY, "", 120);
  const model = new FakeAgentRuntime().willCallTool("read_agora_help", { page: "knowledge" }, () =>
    JSON.stringify({ text: "Read it.", suggestions: [] }),
  );
  const activities = createAgentAssistActivities({ ...deps, agentRuntime: model, agoraHelp: readAgoraHelp() });

  await activities.assistAgent(ask);
  await activities.assistAgent(ask);

  const [assist] = await usageCostBySource(deps, auth, { since: new Date(0) });
  expect({ source: assist?.source, events: assist?.events }).toEqual({ source: "assist", events: 2 });
});
