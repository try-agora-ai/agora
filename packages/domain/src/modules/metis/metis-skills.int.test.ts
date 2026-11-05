import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { FakeAgentRuntime } from "../../testing/fakes/agent-runtime.ts";
import { ownerOfNewWorkspace } from "../../testing/people.ts";
import { ASK_TTL_SECONDS, answerKey, askKey, writeAgentAssist } from "./agent-assists.ts";
import { metisSkills } from "./ask-metis.ts";
import { assistAgent } from "./assist-agent.ts";
import { assistSkill } from "./assist-skill.ts";

// ADR-0083, #848: the one registry of Metis's platform Skills equips both editors, with the Skill's text and its tool.

const ada = { subject: "ada", email: "ada@test.dev", name: "Ada" };
const ANSWER = JSON.stringify({ text: "Here is a start.", suggestions: [] });
const SKILL_LINE = 'Your Skill "Agora help". When to use: ';

// fails if: an editor's Metis is not told its Skill, or loses the rest of what it is told, in either editor
it("Metis in both editors is told the Agora help Skill and the person's lists", async () => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, ada);
  const messages = [{ from: "person" as const, text: "A start, please" }];
  deps.metisModel.willReply(ANSWER).willReply(ANSWER);

  const forAgent = await assistAgent(deps, auth, {
    draft: {
      name: "",
      description: "",
      instructions: "",
      model: "test-small",
      toolIds: [],
      skillIds: [],
      collectionIds: [],
    },
    messages,
  });
  const forSkill = await assistSkill(deps, auth, {
    draft: { name: "", description: "", whenToUse: "", instructions: "", toolIds: [] },
    messages,
  });

  expect(forAgent.ok && forSkill.ok).toBe(true);
  const [agentPrompt, skillPrompt] = deps.metisModel.calls.map((call) => call.systemPrompt);
  for (const prompt of [agentPrompt, skillPrompt]) {
    expect(prompt).toContain(SKILL_LINE);
    expect(prompt).toContain("read_agora_help");
  }
  expect(agentPrompt).toContain("The person's lists: ");
  expect(skillPrompt).toContain("The person's Tools: []");
});

// fails if: the editors' Metis is not given the tool of its Skill
it("the Run Worker gives an editor's Metis the tool of its Skill", async () => {
  const deps = makeTestDeps();
  await deps.redis.ping();
  const ask = { workspaceId: "w1", userId: "u1", requestId: "q1" };
  const stored = JSON.stringify({ model: "test-small", systemPrompt: "You are Metis.", messages: ["[Person]: hi"] });
  await deps.redis.putExpiring(askKey(ask), stored, ASK_TTL_SECONDS);
  await deps.redis.putExpiring(answerKey(ask), "", ASK_TTL_SECONDS);
  const runtime = new FakeAgentRuntime().willReply("An answer");

  await writeAgentAssist({ redis: deps.redis, agentRuntime: runtime, agoraHelp: new Map() }, ask);

  expect(runtime.toolsOffered).toEqual([["read_agora_help"]]);
});

// fails if: a second platform Skill runs into the first in what Metis is told (#848: the registry takes more of them)
it("each platform Skill is told apart from the next", () => {
  const skill = (name: string) => ({ skill: { name, whenToUse: "Sometimes.", instructions: "Do it." } });
  expect(metisSkills([skill("One"), skill("Two")])).toBe(
    'Your Skill "One". When to use: Sometimes.\nDo it.\n\nYour Skill "Two". When to use: Sometimes.\nDo it.',
  );
});
