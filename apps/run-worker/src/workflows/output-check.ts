// #302: how the Output Checker's step runs, shared by the workflow that schedules it and the activity that knows its
// own attempt. Pure values, so the workflow imports them.

/** The step's time limit, per attempt (E11 of #3); the classifier's own, OUTPUT_CHECKER_TIMEOUT_MS, is shorter. */
export const OUTPUT_CHECK_TIMEOUT = "10 seconds";

/** One attempt and one more (E11 of #3). The last one records the failure; the first leaves it to the second. */
export const OUTPUT_CHECK_ATTEMPTS = 2;

/** The classifier failed on an attempt before the last: retried, nothing recorded yet. */
export const OUTPUT_CHECK_FAILED = "OutputCheckFailed";
