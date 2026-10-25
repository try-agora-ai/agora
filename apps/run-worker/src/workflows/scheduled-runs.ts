import type { RunRequest } from "@agora/contracts";

/** A run waiting for its first start, with the W3C traceparent of the request that sent it (#196). */
type Waiting = { request: RunRequest; traceparent?: string };

/**
 * A run the schedule already started, by its id and its agent's. `park` is the number of its last wait for an approval
 * the schedule heard of (none, 0, left out); `resumed`, the wait whose decision came before the run's `runParked`.
 */
type Held = { runId: string; agentId: string; park?: number; resumed?: number };

/**
 * What the schedule continues as new with: ids and each waiting request's traceparent, nothing else. `resuming` are
 * parked runs whose decision came, ahead of `waiting`; `active` hold a place; `parked` wait for an approval.
 */
export type ScheduleState = { waiting: Waiting[]; resuming: Held[]; active: Held[]; parked: Held[] };

type Phase = "resuming" | "active" | "parked";
type Started = { agentId: string; phase: Phase; park: number; resumed?: number };
type Next = { resume: Held } | { start: Waiting };

/**
 * The runs of one Room's schedule (#383, ADR-0064), each in one state: waiting for its first start, then active,
 * parked or resuming, until it ends and leaves. A signal moves a run only from the state it is a transition of, so a
 * copy or a late one changes nothing: a run's waits for an approval are numbered, a park the schedule heard already is
 * not heard again, and a decision that comes before its park waits on the run until the park arrives.
 */
export class ScheduledRuns {
  private readonly waiting: Waiting[];
  // In the order each run entered its state: the resuming ones get their places back in the order their decisions came.
  private readonly started = new Map<string, Started>();

  constructor(state: ScheduleState) {
    this.waiting = [...state.waiting];
    for (const phase of ["resuming", "active", "parked"] as const) {
      for (const { runId, agentId, park = 0, resumed } of state[phase]) {
        this.started.set(runId, { agentId, phase, park, ...(resumed !== undefined && { resumed }) });
      }
    }
  }

  /** A new request; one the schedule holds already is not added twice (ADR-0034). */
  enqueue(waiting: Waiting): void {
    const { runId } = waiting.request;
    if (this.started.has(runId) || this.waiting.some(({ request }) => request.runId === runId)) return;
    this.waiting.push(waiting);
  }

  /** `runParked`: the run's wait number `park` began, freeing its agent and its place. */
  park(runId: string, park: number): void {
    const run = this.started.get(runId);
    if (run?.phase !== "active" || park <= run.park) return;
    this.move(runId, { agentId: run.agentId, phase: run.resumed === park ? "resuming" : "parked", park });
  }

  /** `runResume`: the decision of the run's wait number `park` came. */
  resume(runId: string, park: number): void {
    const run = this.started.get(runId);
    if (run?.phase === "parked" && park === run.park) this.move(runId, { ...run, phase: "resuming" });
    else if (run?.phase === "active" && park > run.park) run.resumed = park;
  }

  /** The run ended, however it ended: it leaves the schedule. */
  release(runId: string): void {
    this.started.delete(runId);
  }

  /** The next run the rules allow: a resuming one first, then the waiting ones in order. */
  next(maxActive: number): Next | undefined {
    const active = this.inPhase("active");
    if (active.length >= maxActive) return undefined;
    const busy = new Set(active.map(({ agentId }) => agentId));
    const resume = this.inPhase("resuming").find(({ agentId }) => !busy.has(agentId));
    if (resume) return { resume };
    const start = this.waiting.find(({ request }) => !busy.has(request.agentId));
    return start ? { start } : undefined;
  }

  take(next: Next): void {
    if ("resume" in next) {
      const run = this.started.get(next.resume.runId);
      if (run) this.move(next.resume.runId, { ...run, phase: "active" });
    } else {
      const { runId, agentId } = next.start.request;
      this.waiting.splice(this.waiting.indexOf(next.start), 1);
      this.started.set(runId, { agentId, phase: "active", park: 0 });
    }
  }

  /**
   * The active runs whose end the schedule may never hear: those that are not `children` of its current execution,
   * which a forced end (a termination, a timeout) closes without a `runFinished`.
   */
  unheard(children: ReadonlySet<string>): string[] {
    return this.inPhase("active")
      .map(({ runId }) => runId)
      .filter((runId) => !children.has(runId));
  }

  /** Whether a run waits for a place and none can take one. */
  blocked(maxActive: number): boolean {
    const pending = this.waiting.length > 0 || this.inPhase("resuming").length > 0;
    return pending && this.next(maxActive) === undefined;
  }

  idle(): boolean {
    return this.waiting.length === 0 && this.started.size === 0;
  }

  /** What the sweep asks before launching a queued run again (ADR-0034). */
  ids(): string[] {
    return [...this.waiting.map(({ request }) => request.runId), ...this.started.keys()];
  }

  state(): ScheduleState {
    return {
      waiting: this.waiting,
      resuming: this.inPhase("resuming"),
      active: this.inPhase("active"),
      parked: this.inPhase("parked"),
    };
  }

  private inPhase(phase: Phase): Held[] {
    return [...this.started].flatMap(([runId, run]) =>
      run.phase === phase
        ? [
            {
              runId,
              agentId: run.agentId,
              ...(run.park > 0 && { park: run.park }),
              ...(run.resumed !== undefined && { resumed: run.resumed }),
            },
          ]
        : [],
    );
  }

  /** Puts the run in its new state, last in the order of that state. */
  private move(runId: string, run: Started): void {
    this.started.delete(runId);
    this.started.set(runId, run);
  }
}
