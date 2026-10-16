import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace } from "../../testing/people.ts";
import { archiveAgent } from "./archive-agent.ts";
import { createAgent } from "./create-agent.ts";
import { editAgent } from "./edit-agent.ts";
import { getAgent } from "./get-agent.ts";
import { listAgents } from "./list-agents.ts";
import { restoreAgent } from "./restore-agent.ts";

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };
const fields = (name: string) => ({ name, description: "", instructions: "Be brief.", model: "test-small" });

// fails if: an Owner of another workspace lists, reads or changes this workspace's agents
it("an Owner of another workspace neither lists, opens nor changes the agents of this one", async () => {
  const deps = makeTestDeps();
  const acme = await ownerOfNewWorkspace(deps, ada);
  const globex = await ownerOfNewWorkspace(deps, linus, "Globex");
  const atlas = await createAgent(deps, acme.auth, fields("Atlas"));
  if (!atlas.ok) throw new Error(atlas.error.code);
  // The same name is free in another workspace.
  expect((await createAgent(deps, globex.auth, fields("Atlas"))).ok).toBe(true);

  const notFound = { ok: false, error: { code: "agent_not_found" } };
  expect((await listAgents(deps, globex.auth)).agents.map((agent) => agent.id)).not.toContain(atlas.value.id);
  expect(await getAgent(deps, globex.auth, atlas.value.id)).toEqual(notFound);
  expect(await editAgent(deps, globex.auth, atlas.value.id, fields("Taken"))).toEqual(notFound);
  expect(await archiveAgent(deps, globex.auth, atlas.value.id)).toEqual(notFound);
  expect(await restoreAgent(deps, globex.auth, atlas.value.id, {})).toEqual(notFound);

  const untouched = await getAgent(deps, acme.auth, atlas.value.id);
  expect(
    untouched.ok && {
      name: untouched.value.name,
      version: untouched.value.version,
      archived: untouched.value.archived,
    },
  ).toEqual({
    name: "Atlas",
    version: 1,
    archived: false,
  });
});
