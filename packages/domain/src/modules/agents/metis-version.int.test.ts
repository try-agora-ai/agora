import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace } from "../../testing/people.ts";
import { ATLAS } from "../../testing/runs.ts";
import { createConversation } from "../rooms/index.ts";
import { postMessageAndRequestRuns } from "../runs/index.ts";
import { ensureMetisRecord, findAgentRecord, findAgentVersionById } from "./agents.repo.ts";

// fails if: a code deployment cannot upgrade an existing Metis's instructions without changing its identity
it("existing workspaces adopt the current Metis instructions in one new version under concurrent requests", async () => {
  const deps = makeTestDeps();
  const { auth } = await ownerOfNewWorkspace(deps, { subject: "ada", email: "ada@test.dev", name: "Ada" });
  const now = deps.clock.now();
  const legacy = await deps.db.transaction((tx) =>
    ensureMetisRecord(tx, auth, {
      agentId: randomUUID(),
      versionId: randomUUID(),
      now,
      fields: {
        ...ATLAS,
        name: "Metis",
        description: "Your personal assistant in Agora.",
        instructions: "Legacy Metis instructions",
      },
    }),
  );
  const conversations = await Promise.all([createConversation(deps, auth, {}), createConversation(deps, auth, {})]);
  await Promise.all(
    conversations.map((conversation) => {
      if (!conversation.ok) throw new Error(conversation.error.code);
      return postMessageAndRequestRuns(deps, auth, {
        roomId: conversation.value.id,
        eventId: randomUUID(),
        text: "Hi",
      });
    }),
  );
  const current = await findAgentRecord(deps.db, auth, legacy.id);
  expect(current?.current.number).toBe(2);
  expect(current?.current.instructions).toContain("You are Metis, Agora's personal assistant.");
  expect(deps.runLauncher.launched.map((request) => request.agentId)).toEqual([legacy.id, legacy.id]);
  expect((await findAgentVersionById(deps.db, auth, legacy.current.id))?.instructions).toBe(
    "Legacy Metis instructions",
  );
});
