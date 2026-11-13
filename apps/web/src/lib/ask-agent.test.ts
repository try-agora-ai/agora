import { describe, expect, it } from "vitest";
import { type AskableAgent, askOffer } from "./ask-agent.ts";

const metis: AskableAgent = { id: "metis", name: "Metis", metis: true };
const atlas: AskableAgent = { id: "agent_1", name: "Atlas", metis: false };
const athena: AskableAgent = { id: "agent_2", name: "Athena Bot", metis: false };
const agents = [metis, atlas, athena];

describe("askOffer", () => {
  // fails if: a search is taken for a question, or "Ask <name>: <text>" does not reach the agent with the text
  it.each([
    ["launch plan", { kind: "none" }],
    ["asking for help", { kind: "none" }],
    ["Ask Atlas: summarize the launch", { kind: "ask", agent: atlas, text: "summarize the launch" }],
    ["ask atlas:   ", { kind: "ask", agent: atlas, text: "" }],
    ["Ask Athena Bot: hi", { kind: "ask", agent: athena, text: "hi" }],
    ["ask met: plan my week", { kind: "ask", agent: metis, text: "plan my week" }],
    ["Ask Nobody: hi", { kind: "none" }],
    ["Ask", { kind: "pick", agents }],
    ["ask at", { kind: "pick", agents: [atlas, athena] }],
    ["Ask zz", { kind: "none" }],
  ])("%s", (query, expected) => {
    expect(askOffer(query, agents)).toEqual(expected);
  });
});
