import { proxySinks, type Sinks, type WorkflowInterceptorsFactory } from "@temporalio/workflow";

/** What the probe tells the test: each timer the workflow asks for, by its duration in milliseconds. */
export interface TimerProbeSinks extends Sinks {
  probe: { timer(durationMs: number): void };
}

const { probe } = proxySinks<TimerProbeSinks>();

/**
 * A workflow interceptor for the tests only: it tells the test of every timer the workflow asks for, in a replay too.
 * A replay alone does not show one: Temporal drops a timer started and cancelled before it fires, so a history recorded
 * with no timer replays the same with or without it.
 */
export const interceptors: WorkflowInterceptorsFactory = () => ({
  outbound: [
    {
      async startTimer(input, next) {
        probe.timer(input.durationMs);
        return next(input);
      },
    },
  ],
});
