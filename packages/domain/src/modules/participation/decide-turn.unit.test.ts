import { describe, expect, it } from "vitest";
import { FakeTurnJudge } from "../../testing/fakes/turn-judge.ts";
import { decideTurn, type TurnInput } from "./decide-turn.ts";
import { EMPTY_GATE_STATE } from "./gate-state.ts";
import type { Line } from "./snapshot.ts";

// #1328: the one turn-taking decider of the chat and the call. Rules decide the plain cases without the judge (an
// unscripted FakeTurnJudge fails loudly, so a rule case that reaches it fails); the judge decides the rest once.

const SCOPE = { workspaceId: "w1", roomId: "r1" };
const ATLAS = { id: "a1", name: "Atlas", description: "Keeps the marketing team's dates and deals." };
const LUMI = { id: "a2", name: "Lumi", description: "Data analyst: SQL, dashboards, churn." };
const T0 = 1_000_000;

/** Lines in order, a minute apart in the chat; a speaker named like an agent is that agent. */
function lines(...said: Array<[string, string]>): Line[] {
  return said.map(([speaker, text], index) => {
    const agent = [ATLAS, LUMI].find((one) => one.name === speaker);
    return {
      ...SCOPE,
      seq: index + 1,
      at: T0 + index * 60_000,
      speaker: agent ? { kind: "agent", name: speaker, id: agent.id } : { kind: "person", name: speaker },
      text,
    };
  });
}

function input(said: Array<[string, string]>, over: Partial<TurnInput> = {}): TurnInput {
  const all = lines(...said);
  const line = all.at(-1);
  if (line === undefined) throw new Error("no line");
  return {
    ...SCOPE,
    channel: "text",
    now: line.at,
    agents: [ATLAS, LUMI],
    people: ["Ana", "Bruno"],
    mentions: [],
    trigger: { kind: "line", line },
    recent: all.slice(0, -1),
    states: {},
    mode: "natural",
    ...over,
  };
}

const signal = () => new AbortController().signal;

/** Each agent's action and reason, "name:action:reason". */
async function decide(judge: FakeTurnJudge | undefined, turn: TurnInput) {
  const decided = await decideTurn(judge, turn, { signal: signal() });
  if (!decided.ok) throw new Error(decided.error.code);
  const name = (id: string) => [ATLAS, LUMI].find((one) => one.id === id)?.name;
  return {
    agents: decided.value.agents.map((one) => `${name(one.agentId)}:${one.action}:${one.reason}`),
    via: decided.value.via,
    value: decided.value,
  };
}

describe("rules, without the judge", () => {
  // fails if: a plain case asks the judge (latency and cost), or decides wrong
  it.each<{ name: string; said: Array<[string, string]>; over?: Partial<TurnInput>; expected: string[] }>([
    {
      name: "a line of an agent sets no agent off, even naming one (no loop between agents)",
      said: [["Atlas", "Lumi, do you have October's leads?"]],
      expected: ["Atlas:silent:agent_author", "Lumi:silent:agent_author"],
    },
    {
      name: "called by name, only that agent answers",
      said: [["Ana", "Lumi, what was the churn in October?"]],
      expected: ["Atlas:silent:addressed_to_someone_else", "Lumi:speak:addressed"],
    },
    {
      name: "a name a letter off still calls it",
      said: [["Ana", "Atlass, when is the webinar?"]],
      expected: ["Atlas:speak:addressed", "Lumi:silent:addressed_to_someone_else"],
    },
    {
      name: "an @mention calls it as its name does",
      said: [["Ana", "please summarize the launch"]],
      over: { mentions: ["a1"] },
      expected: ["Atlas:speak:addressed", "Lumi:silent:addressed_to_someone_else"],
    },
    {
      name: "two agents named together both answer",
      said: [["Ana", "Atlas e Lumi, cada um me manda um resumo"]],
      expected: ["Atlas:speak:addressed", "Lumi:speak:addressed"],
    },
    {
      name: "asked to be quiet by name, it stays silent",
      said: [["Ana", "Atlas, fica quieto um pouco"]],
      expected: ["Atlas:silent:asked_to_be_quiet", "Lumi:silent:addressed_to_someone_else"],
    },
    {
      name: "a line to another person is theirs",
      said: [["Ana", "Bruno, did you send the files to the print shop?"]],
      expected: ["Atlas:silent:addressed_to_someone_else", "Lumi:silent:addressed_to_someone_else"],
    },
    {
      name: "a possessive is about the agent, not to it",
      said: [["Ana", "Bruno, Lumi's dashboard saved me an hour"]],
      expected: ["Atlas:silent:addressed_to_someone_else", "Lumi:silent:addressed_to_someone_else"],
    },
    {
      name: "the Room's switch 'called_only' keeps them out uncalled",
      said: [["Ana", "does anyone know the launch date?"]],
      over: { mode: "called_only" },
      expected: ["Atlas:silent:called_only", "Lumi:silent:called_only"],
    },
    {
      name: "the Room's switch 'called_only' still answers a call by name set apart by an exclamation",
      said: [["Ana", "Atlas! Please check the churn numbers."]],
      over: { mode: "called_only" },
      expected: ["Atlas:speak:addressed", "Lumi:silent:addressed_to_someone_else"],
    },
    {
      name: "the Room's switch 'called_only' still answers a call by name",
      said: [["Ana", "Atlas, when is the launch?"]],
      over: { mode: "called_only" },
      expected: ["Atlas:speak:addressed", "Lumi:silent:addressed_to_someone_else"],
    },
    {
      name: "alone with one agent, every line of the person is to it",
      said: [["Ana", "I need to close the guest list today"]],
      over: { people: ["Ana"], agents: [ATLAS] },
      expected: ["Atlas:speak:one_to_one"],
    },
    {
      name: "alone with two agents, the one already talking answers",
      said: [
        ["Ana", "Lumi, how many leads in October?"],
        ["Lumi", "1,240."],
        ["Ana", "ok, I'll put that in the deck"],
      ],
      over: { people: ["Ana"] },
      expected: ["Atlas:silent:one_to_one", "Lumi:speak:one_to_one"],
    },
    {
      name: "in a call, a question waits for the people first",
      said: [["Ana", "does anyone know when the contract renews?"]],
      over: { channel: "voice", questionWaitMs: 2_000 },
      expected: ["Atlas:silent:question_pending", "Lumi:silent:question_pending"],
    },
  ])("$name", async ({ said, over, expected }) => {
    const decided = await decide(new FakeTurnJudge(), input(said, over));

    expect(decided.agents).toEqual(expected);
    expect(decided.via).toBe("rules");
  });
});

// fails if: asked to be quiet in the chat (which keeps no state), the agent enters again before its hour passed
it("in the chat, an agent asked to be quiet in the recent lines stays out of the next uncalled line", async () => {
  const judge = new FakeTurnJudge().willJudge({ agents: ["Lumi"], reason: "to_the_group" });

  const decided = await decide(
    judge,
    input([
      ["Ana", "Atlas, be quiet for now please"],
      ["Ana", "does anyone know the churn of October?"],
    ]),
  );

  expect(decided.agents).toEqual(["Atlas:silent:silenced", "Lumi:speak:to_the_group"]);
  expect(judge.calls).toHaveLength(1);
  expect(judge.calls[0]?.mustAnswer).toBe(false);
});

// fails if: called by name after being asked to be quiet, the agent does not answer
it("called by name, an agent asked to be quiet answers again", async () => {
  const decided = await decide(
    new FakeTurnJudge(),
    input([
      ["Ana", "Atlas, be quiet for now please"],
      ["Ana", "Atlas, ok, when is the launch?"],
    ]),
  );

  expect(decided.agents).toEqual(["Atlas:speak:addressed", "Lumi:silent:addressed_to_someone_else"]);
});

describe("the judge", () => {
  // fails if: an open line is not judged once, with the channel, the agents' descriptions, the people and the lines
  it("decides an open line once, from the agents' descriptions, and only its choice answers", async () => {
    const judge = new FakeTurnJudge().willJudge({ agents: ["Lumi"], reason: "agent_expertise" });

    const decided = await decide(judge, input([["Bruno", "I need a query with the churn per month"]]));

    expect(decided.agents).toEqual(["Atlas:silent:floor_taken", "Lumi:speak:agent_expertise"]);
    expect(decided.value).toMatchObject({ via: "judge", model: "fake-turn-judge" });
    expect(judge.calls).toEqual([
      {
        channel: "text",
        agents: [
          { name: "Atlas", description: ATLAS.description },
          { name: "Lumi", description: LUMI.description },
        ],
        people: ["Ana", "Bruno"],
        lines: [{ speaker: "Bruno", text: "I need a query with the churn per month" }],
        mustAnswer: false,
      },
    ]);
  });

  // fails if: a line between people gets an answer
  it("keeps every agent silent on a line it says is between people", async () => {
    const judge = new FakeTurnJudge().willJudge({ agents: [], reason: "between_people" });

    const decided = await decide(judge, input([["Bruno", "the beach was empty, it was great"]]));

    expect(decided.agents).toEqual(["Atlas:silent:between_people", "Lumi:silent:between_people"]);
  });

  // fails if: a judge that fails lets an agent talk, or the failure is retried
  it("keeps every agent silent when it fails, without a retry", async () => {
    const judge = new FakeTurnJudge().willFail();

    const decided = await decide(judge, input([["Bruno", "I need a query with the churn per month"]]));

    expect(decided.agents).toEqual(["Atlas:silent:judge_failed", "Lumi:silent:judge_failed"]);
    expect(judge.calls).toHaveLength(1);
  });

  // fails if: without a judge configured, an open line is answered, or one that must be answered is not
  it("absent, leaves an open line to the people, but still answers one that must be answered", async () => {
    const open = await decide(undefined, input([["Bruno", "I need a query with the churn per month"]]));
    const alone = await decide(undefined, input([["Ana", "I need a query"]], { people: ["Ana"] }));

    expect(open.agents).toEqual(["Atlas:silent:between_people", "Lumi:silent:between_people"]);
    expect(alone.agents).toEqual(["Atlas:speak:one_to_one", "Lumi:silent:floor_taken"]);
  });

  // fails if: a judge naming no one where an agent must answer leaves the person alone with silence
  it("where an agent must answer and the judge names none, the first brought answers", async () => {
    const judge = new FakeTurnJudge().willJudge({ agents: [], reason: "between_people" });

    const decided = await decide(judge, input([["Ana", "I need a query"]], { people: ["Ana"] }));

    expect(decided.agents).toEqual(["Atlas:speak:one_to_one", "Lumi:silent:floor_taken"]);
    expect(judge.calls[0]?.mustAnswer).toBe(true);
  });
});

describe("in a call", () => {
  // fails if: a question nobody answered in its wait is not decided on the tick, or the judge reads a later line
  it("decides a question nobody answered on the tick after its wait, from the question", async () => {
    const judge = new FakeTurnJudge().willJudge({ agents: ["Atlas"], reason: "to_the_group" });
    const said = lines(["Ana", "does anyone know when the contract renews?"]);
    const asked = said[0];
    if (asked === undefined) throw new Error("no line");
    const pending = { ...EMPTY_GATE_STATE, pendingQuestion: { seq: asked.seq, askedAt: asked.at } };

    const early = await decide(
      judge,
      input([["Ana", "does anyone know when the contract renews?"]], {
        channel: "voice",
        trigger: { kind: "tick" },
        recent: said,
        now: asked.at + 1_000,
        questionWaitMs: 2_000,
        states: { a1: pending, a2: pending },
      }),
    );
    const due = await decide(
      judge,
      input([["Ana", "does anyone know when the contract renews?"]], {
        channel: "voice",
        trigger: { kind: "tick" },
        recent: said,
        now: asked.at + 2_000,
        questionWaitMs: 2_000,
        states: { a1: pending, a2: pending },
      }),
    );

    expect(early.agents).toEqual(["Atlas:silent:nothing_pending", "Lumi:silent:nothing_pending"]);
    expect(due.agents).toEqual(["Atlas:speak:to_the_group", "Lumi:silent:floor_taken"]);
    expect(judge.calls.map((call) => call.lines.at(-1)?.text)).toEqual(["does anyone know when the contract renews?"]);
    expect(due.value.agents.map((one) => one.state.pendingQuestion)).toEqual([null, null]);
  });

  // fails if: the meeting setting "raise_hand" lets an uncalled agent speak
  it("caps an uncalled entry at a raised hand when the meeting setting says so", async () => {
    const decided = await decide(
      new FakeTurnJudge(),
      input([["Ana", "vamos ver a lista do webinar"]], {
        channel: "voice",
        mode: "raise_hand",
        agents: [ATLAS],
        people: ["Ana"],
      }),
    );

    expect(decided.agents).toEqual(["Atlas:raise_hand:one_to_one"]);
    expect(decided.value.agents[0]?.state.handRaised).toBe(true);
  });

  // fails if: asked to be quiet, the call's state does not keep the silence for its ten minutes
  it("keeps the silence asked of an agent in its state", async () => {
    const decided = await decide(
      new FakeTurnJudge(),
      input([["Ana", "atlas fica quieto um pouco"]], { channel: "voice" }),
    );

    expect(decided.value.agents[0]?.state.silencedUntil).toBe(T0 + 10 * 60_000);
  });
});

// fails if: a snapshot of two Rooms or with a line from after the decision is decided on
it("refuses a snapshot that mixes Rooms or holds a later line", async () => {
  const mixed = input([
    ["Ana", "hello"],
    ["Ana", "Atlas?"],
  ]);
  const other = { ...mixed, recent: mixed.recent.map((line) => ({ ...line, roomId: "r2" })) };

  expect(await decideTurn(new FakeTurnJudge(), other, { signal: signal() })).toEqual({
    ok: false,
    error: { code: "mixed_scope" },
  });
  expect(await decideTurn(new FakeTurnJudge(), { ...mixed, now: T0 }, { signal: signal() })).toEqual({
    ok: false,
    error: { code: "future_line" },
  });
});

describe("review of #1328", () => {
  // fails if: a line that asks each agent loses all but one
  it("lets every agent the judge names answer a line that asks each of them", async () => {
    const judge = new FakeTurnJudge().willJudge({ agents: ["Atlas", "Lumi"], reason: "to_an_agent" });

    const decided = await decide(judge, input([["Ana", "quero a opinião de cada um: vale adiar o lançamento?"]]));

    expect(decided.agents).toEqual(["Atlas:speak:to_an_agent", "Lumi:speak:to_an_agent"]);
  });

  // fails if: a question to the group right after an agent answered the same person is taken as a follow-up
  it("puts a question to the group right after an agent's answer to the judge, not to that agent", async () => {
    const judge = new FakeTurnJudge().willJudge({ agents: [], reason: "between_people" });

    const decided = await decide(
      judge,
      input([
        ["Ana", "Atlas, quando sai a campanha?"],
        ["Atlas", "Na sexta."],
        ["Ana", "alguém quer pedir pizza?"],
      ]),
    );

    expect(decided.agents).toEqual(["Atlas:silent:between_people", "Lumi:silent:between_people"]);
    expect(judge.calls).toHaveLength(1);
  });

  // fails if: in the chat, an agent that wrote five lines in ten minutes keeps entering uncalled, or the cap stops it
  // answering a call by name
  it("in the chat, caps an agent's uncalled entries at five lines in ten minutes, but not a call by name", async () => {
    const busy: Array<[string, string]> = [];
    for (let index = 0; index < 5; index += 1) busy.push(["Ana", `pergunta ${index}`], ["Lumi", `resposta ${index}`]);
    const near = (said: Array<[string, string]>) => {
      const turn = input(said);
      const close = (line: Line, index: number) => ({ ...line, at: T0 + index * 10_000 });
      const recent = turn.recent.map(close);
      const last = turn.trigger.kind === "line" ? close(turn.trigger.line, recent.length) : undefined;
      if (last === undefined) throw new Error("no line");
      return { ...turn, recent, trigger: { kind: "line" as const, line: last }, now: last.at };
    };
    const judge = new FakeTurnJudge().willJudge({ agents: ["Lumi"], reason: "agent_expertise" });

    const uncalled = await decide(judge, near([...busy, ["Bruno", "preciso de uma query de churn por mês"]]));
    const called = await decide(new FakeTurnJudge(), near([...busy, ["Bruno", "Lumi, e o churn de setembro?"]]));

    expect(uncalled.agents).toEqual(["Atlas:silent:floor_taken", "Lumi:silent:cap_reached"]);
    expect(called.agents).toEqual(["Atlas:silent:addressed_to_someone_else", "Lumi:speak:addressed"]);
  });

  // fails if: a request to be quiet many lines back is forgotten while its hour has not passed
  it("keeps an agent asked to be quiet out for its hour, however many lines came after", async () => {
    const said: Array<[string, string]> = [["Ana", "Atlas, fica quieto um pouco"]];
    for (let index = 0; index < 30; index += 1) said.push([index % 2 ? "Ana" : "Bruno", `linha ${index}`]);
    said.push(["Ana", "alguém sabe quando é o lançamento?"]);
    const turn = input(said);
    const compact = (line: Line, index: number) => ({ ...line, at: T0 + index * 1_000 });
    const recent = turn.recent.map(compact);
    const last = turn.trigger.kind === "line" ? compact(turn.trigger.line, recent.length) : undefined;
    if (last === undefined) throw new Error("no line");
    const judge = new FakeTurnJudge().willJudge({ agents: ["Atlas"], reason: "to_the_group" });

    const decided = await decide(judge, { ...turn, recent, trigger: { kind: "line", line: last }, now: last.at });

    expect(decided.agents[0]).toBe("Atlas:silent:silenced");
  });
});

describe("review of #1328, round 2", () => {
  // fails if: a question to the group after the agent asked something back is taken as a follow-up
  it("puts a question to the group to the judge even when the agent's answer asked something back", async () => {
    const judge = new FakeTurnJudge().willJudge({ agents: [], reason: "between_people" });

    const decided = await decide(
      judge,
      input([
        ["Ana", "Atlas, quando sai a campanha?"],
        ["Atlas", "Na sexta. Quer os detalhes?"],
        ["Ana", "Alguém quer pedir pizza?"],
      ]),
    );

    expect(decided.agents).toEqual(["Atlas:silent:between_people", "Lumi:silent:between_people"]);
  });
});

describe("review of #1328, round 3", () => {
  // fails if: a question naming the group past its opening ("será que alguém…") is taken as a follow-up
  it("puts a question that names the group anywhere to the judge, not to the agent that asked back", async () => {
    const judge = new FakeTurnJudge().willJudge({ agents: [], reason: "between_people" });

    const decided = await decide(
      judge,
      input([
        ["Ana", "Atlas, quando sai a campanha?"],
        ["Atlas", "Na sexta. Quer os detalhes?"],
        ["Ana", "Será que alguém quer pedir pizza?"],
      ]),
    );

    expect(decided.agents).toEqual(["Atlas:silent:between_people", "Lumi:silent:between_people"]);
  });
});

describe("the plain cases only (ADR-0117): the rest is the judge's", () => {
  // fails if: thanks, a follow-up, a greeting or a statement naming an agent is decided by a rule of words, not judged
  it.each<{ name: string; said: Array<[string, string]>; over?: Partial<TurnInput> }>([
    {
      name: "thanks by name",
      said: [
        ["Ana", "Atlas, when is the launch?"],
        ["Atlas", "December 1st."],
        ["Ana", "perfect, thank you Atlas"],
      ],
    },
    {
      name: "a follow-up without a name",
      said: [
        ["Ana", "Lumi, what was the churn in October?"],
        ["Lumi", "2.3%."],
        ["Ana", "and in September?"],
      ],
    },
    { name: "a greeting in a call", said: [["Ana", "oi gente bom dia"]], over: { channel: "voice" } },
    { name: "a statement that names an agent", said: [["Ana", "Atlas said the campaign goes out Friday."]] },
    {
      name: "a question to the group after the agent asked back",
      said: [
        ["Ana", "Atlas, quando sai a campanha?"],
        ["Atlas", "Na sexta. Quer os detalhes?"],
        ["Ana", "Será que alguém quer pedir pizza?"],
      ],
    },
  ])("$name goes to the judge", async ({ said, over }) => {
    const judge = new FakeTurnJudge().willJudge({ agents: [], reason: "between_people" });

    const decided = await decide(judge, input(said, over));

    expect(decided.via).toBe("judge");
    expect(decided.agents).toEqual(["Atlas:silent:between_people", "Lumi:silent:between_people"]);
  });

  // fails if: in "only when called", thanks by name lets an agent in or costs a judge call (#1354 judges a statement
  // naming an agent: see below)
  it("in 'called_only', thanks by name lets no agent in", async () => {
    const decided = await decide(
      new FakeTurnJudge(),
      input([["Ana", "perfect, thank you Atlas"]], { mode: "called_only" }),
    );

    expect(decided.agents).toEqual(["Atlas:silent:called_only", "Lumi:silent:called_only"]);
  });
});

describe("#1354: in 'called_only', the name said without a pause", () => {
  // fails if: a request by name with no comma or question ("atlas faz um resumo") is not answered in "only when called"
  it.each<{ name: string; text: string; channel: "text" | "voice" }>([
    { name: "a caption", text: "atlas faz um resumo do que a gente falou", channel: "voice" },
    { name: "a chat line", text: "Atlas me manda o resumo da campanha", channel: "text" },
  ])("answers $name the judge says is to the agent", async ({ text, channel }) => {
    const judge = new FakeTurnJudge().willJudge({ agents: ["Atlas"], reason: "to_an_agent" });

    const decided = await decide(judge, input([["Ana", text]], { mode: "called_only", channel }));

    expect(decided.via).toBe("judge");
    expect(decided.agents).toEqual(["Atlas:speak:addressed", "Lumi:silent:called_only"]);
    expect(judge.calls).toHaveLength(1);
    expect(judge.calls[0]?.mustAnswer).toBe(false);
    // Only the agents named are the judge's to choose from (review of #1354).
    expect(judge.calls[0]?.agents.map((agent) => agent.name)).toEqual(["Atlas"]);
  });

  // fails if: a line about the agent in the third person lets it in, or a judgement other than "to an agent" counts
  it.each<{ name: string; text: string; judged: { agents: string[]; reason: "between_people" | "agent_expertise" } }>([
    {
      name: "a statement about the agent",
      text: "Atlas said the campaign goes out Friday.",
      judged: { agents: [], reason: "between_people" },
    },
    {
      name: "a question about the agent",
      text: "Did Bruno ask Atlas?",
      judged: { agents: [], reason: "between_people" },
    },
    {
      name: "the agent's subject, not a call",
      text: "o atlas sabe de orçamento melhor que eu",
      judged: { agents: ["Atlas"], reason: "agent_expertise" },
    },
  ])("keeps every agent out of $name", async ({ text, judged }) => {
    const judge = new FakeTurnJudge().willJudge(judged);

    const decided = await decide(judge, input([["Ana", text]], { mode: "called_only" }));

    expect(decided.agents).toEqual(["Atlas:silent:called_only", "Lumi:silent:called_only"]);
  });

  // fails if: an agent other than the one named takes the line on the judge's word
  it("answers only an agent whose name was said", async () => {
    const judge = new FakeTurnJudge().willJudge({ agents: ["Lumi"], reason: "to_an_agent" });

    const decided = await decide(judge, input([["Ana", "atlas faz um resumo"]], { mode: "called_only" }));

    expect(decided.agents).toEqual(["Atlas:silent:called_only", "Lumi:silent:called_only"]);
  });

  // fails if: a line with no agent's name, or a failed judge, lets an agent in, or no name still costs a judge call
  it("asks no judge when no agent's name is said, and keeps out when the judge fails", async () => {
    const none = await decide(new FakeTurnJudge(), input([["Ana", "faz um resumo"]], { mode: "called_only" }));
    const failed = await decide(
      new FakeTurnJudge().willFail(),
      input([["Ana", "atlas faz um resumo"]], { mode: "called_only" }),
    );
    const noJudge = await decide(undefined, input([["Ana", "atlas faz um resumo"]], { mode: "called_only" }));

    expect(none.agents).toEqual(["Atlas:silent:called_only", "Lumi:silent:called_only"]);
    expect(failed.agents).toEqual(["Atlas:silent:judge_failed", "Lumi:silent:judge_failed"]);
    expect(noJudge.agents).toEqual(["Atlas:silent:called_only", "Lumi:silent:called_only"]);
  });
});
