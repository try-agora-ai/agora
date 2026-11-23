import { makeTestDeps } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createCallActivitiesIfConfigured } from "./calls.ts";

// fails if: a worker with the calls off registers the steps of a call, which only a call's workflow runs (#1070, #1217)
it("registers the steps of a call only where the calls are on", () => {
  expect(Object.keys(createCallActivitiesIfConfigured(makeTestDeps()))).toEqual([]);
  expect(Object.keys(createCallActivitiesIfConfigured(makeTestDeps({ calls: {} })))).toEqual([
    "writeCallNotes",
    "takeCallTurn",
    "speakCallReply",
    "giveUpCallRun",
  ]);
});
