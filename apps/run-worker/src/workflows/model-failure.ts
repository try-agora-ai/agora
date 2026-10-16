// #20: the types of the failures of the model's turn, as the activity throws them and the workflow tells them apart.
// Pure values, so the workflow imports them; it imports nothing else of its activities but their types.

/** A failure for now (429, 5xx, the network): retried, up to the maximum of attempts. */
export const MODEL_UNAVAILABLE = "ModelUnavailable";

/** A refusal of the provider (400, 401, 404…): never retried. */
export const MODEL_REFUSED = "ModelRefused";

/** #37: the model's stream said nothing for too long and the call was aborted: retried, as a failure for now. */
export const MODEL_STALLED = "ModelStalled";
