import { context } from "@opentelemetry/api";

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
