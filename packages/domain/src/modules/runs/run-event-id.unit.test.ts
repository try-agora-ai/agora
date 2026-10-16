import { expect, it } from "vitest";
import { replyEventId, stateEventId } from "./run-event-id.ts";

const RUN_A = "0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1";
const RUN_B = "0199e5c2-7f3a-7b4c-8d5e-6f708192a3d2";

// fails if: the reply's event_id is drawn at random, so a repeated post writes a second message (#19, item 4)
it("the event_id of a run's reply comes from the run's id alone: the same run gives the same one", () => {
  expect(replyEventId(RUN_A)).toBe(replyEventId(RUN_A));
  expect(replyEventId(RUN_A)).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});

// fails if: two runs share the event_id of their reply, so the second reply is taken for a resend of the first, or
// the reply takes the id of one of the run's states
it("the event_id of a reply differs from another run's and from the run's own states", () => {
  const ids = [replyEventId(RUN_A), replyEventId(RUN_B), stateEventId(RUN_A, "working"), stateEventId(RUN_A, "done")];

  expect(new Set(ids).size).toBe(4);
});
