import { context, propagation, ROOT_CONTEXT } from "@opentelemetry/api";

export { recordRunPhase } from "./run-phases.ts";

// What a workflow may take from the telemetry: it runs in Temporal's sandbox, so this entry imports only the
// OpenTelemetry API, whose context there is the one Temporal's interceptor keeps (ADR-0033). It records nothing and
// changes no command of the workflow, only the trace a later call goes on in.

/**
 * `fn`, bound to the trace active now: called later, from anywhere in the workflow, it runs in that trace. A signal's
 * handler runs in the trace of whoever sent the signal; what it leaves for later would otherwise run in the trace of
 * the workflow's start.
 */
export function inCurrentTrace<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  return context.bind(context.active(), fn);
}

/**
 * The trace active now, as the W3C `traceparent`: the trace's and the span's ids and the sampling flag, nothing else.
 * Undefined when no trace is active or the workflow runs without Temporal's interceptor, which sets the W3C propagator.
 */
export function currentTraceparent(): string | undefined {
  const carrier: Record<string, string> = {};
  propagation.inject(context.active(), carrier);
  return carrier.traceparent;
}

/**
 * `fn`, bound to the trace `traceparent` names (from `currentTraceparent`), or `fn` as it is when there is none. For a
 * trace that has to outlive the workflow's execution, in the state it continues as new with.
 */
export function inTraceparent<A extends unknown[], R>(
  traceparent: string | undefined,
  fn: (...args: A) => R,
): (...args: A) => R {
  if (traceparent === undefined) return fn;
  return context.bind(propagation.extract(ROOT_CONTEXT, { traceparent }), fn);
}
