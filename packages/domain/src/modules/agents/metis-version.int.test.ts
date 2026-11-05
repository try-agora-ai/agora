import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace } from "../../testing/people.ts";
import { ATLAS } from "../../testing/runs.ts";
import { createConversation } from "../rooms/index.ts";
import { postMessageAndRequestRuns } from "../runs/index.ts";
import { ensureMetisRecord, findAgentRecord, findAgentVersionById } from "./agents.repo.ts";
import { ensureMetis } from "./metis.ts";

// fails if: a code deployment cannot upgrade an existing Metis's instructions without changing its identity
it.each(["instructions", "name", "description"] as const)(
  "existing workspaces adopt the current Metis %s in one new version under concurrent requests",
  async (field) => {
    const deps = makeTestDeps();
    const { auth } = await ownerOfNewWorkspace(deps, { subject: "ada", email: "ada@test.dev", name: "Ada" });
    const { auth: other } = await ownerOfNewWorkspace(deps, { subject: "cy", email: "cy@test.dev", name: "Cy" });
    const code = await ensureMetis(deps, other);
    if (!code.ok) throw new Error(code.error.code);
    const now = deps.clock.now();
    const legacy = await deps.db.transaction((tx) =>
      ensureMetisRecord(tx, auth, {
        agentId: randomUUID(),
        versionId: randomUUID(),
        now,
        fields: {
          ...ATLAS,
          name: code.value.current.name,
          description: code.value.current.description,
          instructions: code.value.current.instructions,
          [field]: "Legacy Metis configuration",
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
    expect(current).toMatchObject({
      name: "Metis",
      current: { number: 2, name: "Metis", description: "Your personal assistant in Agora." },
    });
    expect((await findAgentRecord(deps.db, other, code.value.id))?.current.number).toBe(1);
    expect(await findAgentRecord(deps.db, other, legacy.id)).toBeUndefined();
    expect(current?.current.instructions).toContain("You are Metis, Agora's personal assistant.");
    expect(deps.runLauncher.launched.map((request) => request.agentId)).toEqual([legacy.id, legacy.id]);
    expect((await findAgentVersionById(deps.db, auth, legacy.current.id))?.[field]).toBe("Legacy Metis configuration");
  },
);
