import type { RunRequest } from "@agora/contracts";
import { describe, expect, it } from "vitest";
import { ScheduledRuns, type ScheduleState } from "./scheduled-runs.ts";

// #383, the review's first round: each run has one state in the Room's schedule (waiting, resuming, active, parked),
// and each signal is a transition of that state, whatever order the signals come in and however many times. The
// schedule and the runs are played here side by side: a run's own state is what it really does, the schedule's is what
// the signals told it, and after every step the runs really working must fit the Room's two rules.

const MAX_ACTIVE = 3;

/** Two runs of agent A, one of each other agent: the name's letter is the agent. */
const RUNS = ["a1", "a2", "b1", "c1", "d1", "e1"] as const;
type Run = (typeof RUNS)[number];

const requestOf = (run: string): RunRequest => ({
  runId: run,
  roomId: "room",
  agentId: run.slice(0, 1),
  workspaceId: "workspace",
  requestedBy: "person",
  role: "member",
});

/**
 * A step of a row. `park` / `resume` / `finish` are what the run does, with its signal delivered at once; `late` holds
 * the signal back and `deliver` sends the oldest held one. `again` delivers a copy of the last signal of that kind the
 * run sent, or the one of its wait number `n`, delivered or not. `terminate` ends the run with no signal: only a child of the
 * schedule's current execution is heard ending; `all` does it to every run working. `continue` is the schedule
 * continuing as new; `tick` is its timer, asking the runs it does not hear whether they are still open.
 */
type Step =
  | `enqueue ${Run}`
  | `park ${Run}`
  | `park ${Run} late`
  | `resume ${Run}`
  | `resume ${Run} late`
  | `finish ${Run}`
  | `finish ${Run} late`
  | `terminate ${Run}`
  | `deliver ${Run}`
  | `again ${Run} ${Signal["kind"]}`
  | `again ${Run} ${"park" | "resume"} ${number}`
  | "finish all"
  | "terminate all"
  | "continue"
  | "tick";

type Signal = { kind: "park" | "resume"; park: number } | { kind: "finish" };

/** What a run really does: queued until started, working, waiting for its approval (decided or not), or ended. */
type Life = "queued" | "working" | "awaiting" | "decided" | "ended";

function play(steps: Step[]) {
  let schedule = new ScheduledRuns({ waiting: [], resuming: [], active: [], parked: [] });
  const life = new Map<string, Life>();
  const parks = new Map<string, number>();
  const held = new Map<string, Signal[]>();
  const sent = new Map<string, Signal[]>();
  // The children of the schedule's current execution still open: the only runs whose end it hears.
  const children = new Set<string>();
  const started: string[] = [];
  const violations: string[] = [];

  const deliver = (run: string, signal: Signal) => {
    if (signal.kind === "park") schedule.park(run, signal.park);
    else if (signal.kind === "resume") schedule.resume(run, signal.park);
    else schedule.release(run);
  };
  const send = (run: string, signal: Signal, late: boolean) => {
    sent.set(run, [...(sent.get(run) ?? []), signal]);
    if (late) held.set(run, [...(held.get(run) ?? []), signal]);
    else deliver(run, signal);
  };
  const end = (run: string) => {
    life.set(run, "ended");
    children.delete(run);
  };
  /** The schedule's loop: it takes every run the rules allow; a resumed run gets `slotGranted`, if still open. */
  const drain = () => {
    for (let next = schedule.next(MAX_ACTIVE); next; next = schedule.next(MAX_ACTIVE)) {
      schedule.take(next);
      if ("start" in next) {
        const run = next.start.request.runId;
        started.push(run);
        // ADR-0034: a run started once is not started again; the schedule lets it go.
        if (life.get(run) !== "queued") schedule.release(run);
        else {
          life.set(run, "working");
          children.add(run);
        }
      } else {
        const run = next.resume.runId;
        if (life.get(run) === "decided") life.set(run, "working");
        // A place for a run still waiting for its decision: held by no one working.
        else if (life.get(run) === "awaiting") violations.push(`${run} got a place before its decision`);
        else schedule.release(run);
      }
    }
  };
  const check = (step: string) => {
    const working = RUNS.filter((run) => life.get(run) === "working");
    if (working.length > MAX_ACTIVE) violations.push(`${step}: ${working.length} working in the Room`);
    const agents = working.map((run) => run.slice(0, 1));
    if (new Set(agents).size !== agents.length) violations.push(`${step}: two runs of an agent working`);
    const scheduled = new Set(schedule.ids());
    for (const run of working) if (!scheduled.has(run)) violations.push(`${step}: ${run} works unscheduled`);
  };

  const apply = (step: Step): void => {
    if (step === "finish all" || step === "terminate all") {
      const verb = step === "finish all" ? "finish" : "terminate";
      for (const run of RUNS) if (life.get(run) === "working") apply(`${verb} ${run}`);
      return;
    }
    const [verb, name = "", option, number] = step.split(" ");
    const late = option === "late";
    switch (verb) {
      case "enqueue":
        if (!life.has(name)) life.set(name, "queued");
        schedule.enqueue({ request: requestOf(name) });
        break;
      case "park": {
        if (life.get(name) !== "working") throw new Error(`${step}: the run is not working`);
        const park = (parks.get(name) ?? 0) + 1;
        parks.set(name, park);
        life.set(name, "awaiting");
        send(name, { kind: "park", park }, late);
        break;
      }
      case "resume":
        if (life.get(name) !== "awaiting") throw new Error(`${step}: the run is not awaiting`);
        life.set(name, "decided");
        send(name, { kind: "resume", park: parks.get(name) ?? 0 }, late);
        break;
      case "finish":
        if (life.get(name) !== "working") throw new Error(`${step}: the run is not working`);
        // The schedule hears its child's end and the run's signal, in either order.
        if (children.has(name)) schedule.release(name);
        end(name);
        send(name, { kind: "finish" }, late);
        break;
      case "terminate":
        if (children.has(name)) schedule.release(name);
        end(name);
        break;
      case "deliver": {
        const signal = held.get(name)?.shift();
        if (!signal) throw new Error(`${step}: nothing to deliver`);
        deliver(name, signal);
        break;
      }
      case "again": {
        const signal = (sent.get(name) ?? [])
          .filter(
            (one) => one.kind === option && (number === undefined || ("park" in one && one.park === Number(number))),
          )
          .at(-1);
        if (!signal) throw new Error(`${step}: nothing sent`);
        deliver(name, signal);
        break;
      }
      case "continue": {
        // The state crosses as JSON, as Temporal carries it; the new execution has no children.
        const carried: ScheduleState = JSON.parse(JSON.stringify(schedule.state()));
        schedule = new ScheduledRuns(carried);
        children.clear();
        break;
      }
      case "tick":
        for (const run of schedule.unheard(MAX_ACTIVE, children)) {
          if (life.get(run) === "ended") schedule.release(run);
        }
        break;
      default:
        throw new Error(`unknown step ${step}`);
    }
  };

  for (const step of steps) {
    apply(step);
    drain();
    check(step);
  }
  // Then every held signal arrives, every run working ends and every decided run gets its place, the timer firing
  // between rounds: nothing may stay held.
  for (const [run, signals] of held) for (const signal of signals.splice(0)) deliver(run, signal);
  for (let round = 0; round < RUNS.length * 2; round++) {
    drain();
    for (const run of RUNS) if (life.get(run) === "working") apply(`finish ${run}`);
    apply("tick");
    drain();
    check(`end, round ${round}`);
  }
  const stuck = RUNS.filter((run) => life.has(run) && !["ended", "awaiting"].includes(life.get(run) ?? ""));
  // A parked run holds no place; a parked run terminated after continue-as-new stays parked (the pull request's
  // "O que não foi feito").
  const { waiting, resuming, active } = schedule.state();
  const holding = [
    ...waiting.map(({ request }) => request.runId),
    ...[...resuming, ...active].map(({ runId }) => runId),
  ];
  return { violations, stuck, holding, started };
}

// fails if: a duplicate or late signal frees a place a run still works in, a resume that comes before its park is
// lost, or a run the schedule no longer hears keeps its place after it ended
describe("whatever order the signals come in, at most 3 runs work in a Room, one per agent, and no place stays held", () => {
  const rows: Array<[string, Step[]]> = [
    // The review's first round, its three scripts.
    [
      "a park sent twice, the second after the run got its place back",
      [
        "enqueue a1",
        "enqueue b1",
        "enqueue c1",
        "enqueue a2",
        "enqueue d1",
        "park a1",
        "resume a1",
        "finish a2",
        "again a1 park",
      ],
    ],
    [
      "a run carried as active across continue-as-new, then terminated",
      ["enqueue a1", "enqueue a2", "continue", "terminate a1", "tick"],
    ],
    ["a resume that arrives before its park", ["enqueue a1", "enqueue a2", "park a1 late", "resume a1", "deliver a1"]],
    // Duplicates and late ones.
    ["a park sent twice while parked", ["enqueue a1", "enqueue a2", "park a1", "again a1 park", "resume a1"]],
    ["a park's copy arriving before it", ["enqueue a1", "enqueue a2", "park a1 late", "again a1 park", "deliver a1"]],
    [
      "a resume sent twice, the second after the run got its place back",
      ["enqueue a1", "park a1", "resume a1", "again a1 resume", "enqueue a2", "again a1 resume"],
    ],
    [
      "a second park of the same run, its signals out of order",
      ["enqueue a1", "enqueue b1", "park a1", "resume a1", "park a1 late", "resume a1", "enqueue a2", "deliver a1"],
    ],
    [
      "the first park's copy arriving after the run's second park",
      ["enqueue a1", "enqueue a2", "park a1", "resume a1", "finish a2", "park a1", "again a1 park 1", "resume a1"],
    ],
    [
      "the first park's copy arriving after the run got its place back from the second",
      ["enqueue a1", "enqueue a2", "park a1", "resume a1", "finish a2", "park a1", "resume a1", "again a1 park 1"],
    ],
    [
      "the first resume's copy arriving while the run waits for its second decision",
      ["enqueue a1", "park a1", "resume a1", "park a1", "again a1 resume 1", "resume a1"],
    ],
    ["a finish sent twice", ["enqueue a1", "enqueue a2", "finish a1", "again a1 finish", "enqueue b1"]],
    ["a finish that arrives late, after the child's end", ["enqueue a1", "enqueue a2", "finish a1 late", "deliver a1"]],
    [
      "a park's copy arriving after the run finished",
      ["enqueue a1", "park a1", "resume a1", "finish a1", "again a1 park", "enqueue a2", "again a1 resume"],
    ],
    ["a run enqueued again while it works", ["enqueue a1", "enqueue a1", "enqueue a2", "finish a1"]],
    ["a run enqueued again after it ended", ["enqueue a1", "finish a1", "enqueue a1", "enqueue a2"]],
    // Forced ends, before and after continue-as-new.
    ["a child terminated", ["enqueue a1", "enqueue a2", "terminate a1"]],
    ["a child terminated with the Room full", ["enqueue a1", "enqueue b1", "enqueue c1", "enqueue d1", "terminate b1"]],
    [
      "a run carried as active, terminated with the Room full",
      ["enqueue a1", "enqueue b1", "enqueue c1", "enqueue d1", "continue", "terminate b1", "tick"],
    ],
    [
      "a run carried as active, terminated before the next request",
      ["enqueue a1", "continue", "terminate a1", "enqueue a2", "tick"],
    ],
    [
      "a run resumed after continue-as-new, then terminated",
      [
        "enqueue a1",
        "enqueue a2",
        "park a1",
        "continue",
        "finish a2",
        "resume a1",
        "terminate a1",
        "enqueue a2",
        "tick",
      ],
    ],
    [
      "a resumed run carried across a second continue-as-new, then terminated",
      ["enqueue a1", "park a1", "continue", "resume a1", "continue", "terminate a1", "enqueue a2", "tick"],
    ],
    [
      "a parked run terminated keeps no place",
      ["enqueue a1", "enqueue a2", "park a1", "continue", "terminate a1", "tick"],
    ],
    [
      "continue-as-new between a park and its late resume",
      ["enqueue a1", "enqueue b1", "park a1 late", "continue", "resume a1", "continue", "deliver a1"],
    ],
    [
      "continue-as-new between an early resume and its park",
      ["enqueue a1", "enqueue a2", "park a1 late", "resume a1", "continue", "deliver a1"],
    ],
  ];

  it.each(rows)("%s", (_name, steps) => {
    const { violations, stuck, holding } = play(steps);

    expect(violations).toEqual([]);
    expect(stuck).toEqual([]);
    expect(holding).toEqual([]);
  });

  // Every order of a run's park, a copy of it, its resume and the schedule continuing as new, then the runs working
  // finished or terminated, with agent A's second run and two other agents waiting.
  const moves: Step[] = ["deliver a1", "again a1 park", "resume a1", "continue"];
  const orders = permutations(moves).flatMap((order) =>
    (["finish all", "terminate all"] as const).map((ending): [string, Step[]] => [
      `${order.join(", ")}, ${ending}`,
      ["enqueue a1", "enqueue b1", "enqueue c1", "enqueue a2", "enqueue d1", "park a1 late", ...order, ending, "tick"],
    ]),
  );
  it.each(orders)("%s", (_name, steps) => {
    const { violations, stuck, holding } = play(steps);

    expect(violations).toEqual([]);
    expect(stuck).toEqual([]);
    expect(holding).toEqual([]);
  });
});

it("the state the schedule continues with keeps each run's last park and an early resume, as plain ids", () => {
  const schedule = new ScheduledRuns({ waiting: [], resuming: [], active: [], parked: [] });
  schedule.enqueue({ request: requestOf("a1") });
  schedule.enqueue({ request: requestOf("b1") });
  for (let next = schedule.next(MAX_ACTIVE); next; next = schedule.next(MAX_ACTIVE)) schedule.take(next);
  schedule.park("a1", 1);
  schedule.resume("b1", 1);

  expect(schedule.state()).toEqual({
    waiting: [],
    resuming: [],
    active: [{ runId: "b1", agentId: "b", resumed: 1 }],
    parked: [{ runId: "a1", agentId: "a", park: 1 }],
  });
});

function permutations<T>(items: T[]): T[][] {
  if (items.length <= 1) return [items];
  return items.flatMap((item, index) =>
    permutations([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [item, ...rest]),
  );
}
