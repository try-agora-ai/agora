// #387: the type of the failure of `markRunWorking` for a run a person removed from the queue before it started, as
// the activity throws it and the workflow tells it apart. A pure value, so the workflow imports it.

/** The run was removed from the queue: it never works, and its workflow ends at once. */
export const RUN_REMOVED_FROM_QUEUE = "RunRemovedFromQueue";
