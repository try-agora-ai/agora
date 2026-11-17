import { fakeCallServices, makeTestDeps } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createCallActivitiesIfConfigured } from "./calls.ts";

// fails if: a worker without the meeting bot registers the steps of a call, which only a call's workflow runs (#1070)
it("registers the steps of a call only where the meeting bot is configured", () => {
  expect(Object.keys(createCallActivitiesIfConfigured(makeTestDeps()))).toEqual([]);
  expect(Object.keys(createCallActivitiesIfConfigured(makeTestDeps({ calls: fakeCallServices() })))).toEqual([
    "abandonUnjoinedBots",
    "reconcileCall",
    "writeCallNotes",
    "takeCallTurn",
    "speakCallReply",
  ]);
});
