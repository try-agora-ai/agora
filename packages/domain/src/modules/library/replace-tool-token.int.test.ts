import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { FakeToolServer } from "../../testing/fakes/tool-server.ts";
import { lockWaiters, startAndWait } from "../../testing/locks.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { listToolEntries } from "../rooms/index.ts";
import { changeWorkspaceRole } from "./change-workspace-role.ts";
import { createTool } from "./create-tool.ts";
import { getTool } from "./get-tool.ts";
import { replaceToolToken } from "./replace-tool-token.ts";

// #382, the 1st round of review: a replacement of a Tool's token racing a demotion or another replacement.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const grace = { subject: "google-grace", email: "grace@acme.test", name: "Grace" };
const LINEAR = "https://mcp.linear.test/mcp";
const TOKEN = "lin_api_dedicated-account";

function withLinear() {
  const toolServer = new FakeToolServer();
  toolServer.serve(LINEAR, TOKEN, [
    { name: "list_issues", description: null, inputSchema: { type: "object" }, readOnlyHint: true },
  ]);
  return { deps: makeTestDeps({ toolServer }), toolServer };
}

async function createdLinear(deps: ReturnType<typeof makeTestDeps>, owner: AuthContext) {
  const created = await createTool(deps, owner, {
    name: "Linear",
    serverUrl: LINEAR,
    token: TOKEN,
    accountName: "agora-bot@acme.test",
    audienceCollectionId: null,
  });
  if (!created.ok) throw new Error(created.error.code);
  return created.value;
}

/** The token the vault holds for the workspace's only Tool, and the account the API shows for it. */
async function keptAndShown(deps: ReturnType<typeof makeTestDeps>, owner: AuthContext, toolId: string) {
  const [credential] = deps.connectionCredentials.credentials.filter((each) => each.workspaceId === owner.workspaceId);
  const read = await getTool(deps, owner, { toolId });
  if (!read.ok) throw new Error(read.error.code);
  return { token: credential && deps.connectionCredentials.tokenOf(credential.id), account: read.value.accountName };
}

// fails if: the vault takes the new token before the role is read again, so an Owner demoted meanwhile changes it
it("an Owner demoted while the server lists gets tool_not_found, and the vault keeps the old token", async () => {
  const { deps, toolServer } = withLinear();
  toolServer.alsoTakes(LINEAR, "lin_api_new-token");
  const owner = await ownerOfNewWorkspace(deps, ada);
  const other = await personIn(deps, owner.auth.workspaceId, grace, "owner");
  const tool = await createdLinear(deps, owner.auth);
  const held = toolServer.holdNextList();

  const replacing = replaceToolToken(deps, owner.auth, {
    toolId: tool.id,
    token: "lin_api_new-token",
    accountName: "new-bot@acme.test",
  });
  await held.arrived;
  const demoted = await changeWorkspaceRole(deps, other.auth, { userId: owner.auth.userId, role: "member" });
  if (!demoted.ok) throw new Error(demoted.error.code);
  held.release();

  expect(await replacing).toEqual({ ok: false, error: { code: "tool_not_found" } });
  expect(await keptAndShown(deps, other.auth, tool.id)).toEqual({ token: TOKEN, account: "agora-bot@acme.test" });
  expect(await listToolEntries(deps.db, other.auth, tool.id)).toEqual([
    { type: "tool.created", actorId: owner.auth.userId },
  ]);
});

// fails if: two replacements write the vault and the Tool's row apart, so the vault keeps one's token and the API
// shows the other's account
it("two replacements whose answers cross leave the vault and the Tool with the same one", async () => {
  const { deps, toolServer } = withLinear();
  toolServer.alsoTakes(LINEAR, "lin_api_a");
  toolServer.alsoTakes(LINEAR, "lin_api_b");
  const owner = await ownerOfNewWorkspace(deps, ada);
  const tool = await createdLinear(deps, owner.auth);
  const held = deps.connectionCredentials.holdNextAnswer();

  const first = replaceToolToken(deps, owner.auth, { toolId: tool.id, token: "lin_api_a", accountName: "a@acme.test" });
  await held.arrived;
  const second = await startAndWait((await lockWaiters()) + 1, () =>
    replaceToolToken(deps, owner.auth, { toolId: tool.id, token: "lin_api_b", accountName: "b@acme.test" }),
  );
  held.release();

  expect((await first).ok).toBe(true);
  expect((await second.pending).ok).toBe(true);
  expect(await keptAndShown(deps, owner.auth, tool.id)).toEqual({ token: "lin_api_b", account: "b@acme.test" });
});

// fails if: a write to the vault that outlives the API's deadline lands after a newer replacement, so the vault keeps
// the late token and the Tool shows the newer account, as the 2nd round of review reproduced
it("a replacement whose write outlives the deadline is refused after a newer one, and the vault and the Tool keep the newer", async () => {
  const { deps, toolServer } = withLinear();
  toolServer.alsoTakes(LINEAR, "lin_api_a");
  toolServer.alsoTakes(LINEAR, "lin_api_b");
  const owner = await ownerOfNewWorkspace(deps, ada);
  const tool = await createdLinear(deps, owner.auth);
  const held = deps.connectionCredentials.holdNextWrite();

  const first = replaceToolToken(deps, owner.auth, { toolId: tool.id, token: "lin_api_a", accountName: "a@acme.test" });
  await held.arrived;
  held.giveUp();
  expect(await first).toEqual({ ok: false, error: { code: "provider_unavailable" } });
  const second = await replaceToolToken(deps, owner.auth, {
    toolId: tool.id,
    token: "lin_api_b",
    accountName: "b@acme.test",
  });
  const late = await held.release();

  expect(second.ok).toBe(true);
  expect(late).toEqual({ ok: false, error: { code: "credential_superseded", grant: 2 } });
  expect(await keptAndShown(deps, owner.auth, tool.id)).toEqual({ token: "lin_api_b", account: "b@acme.test" });
});

// fails if: a write that landed after its replacement gave up leaves the vault ahead of the Tool, so every replacement
// after it is refused and the Tool keeps showing an account whose token the vault no longer holds
it("a replacement after a late write that landed takes the Tool, and the vault and the Tool keep it", async () => {
  const { deps, toolServer } = withLinear();
  toolServer.alsoTakes(LINEAR, "lin_api_a");
  toolServer.alsoTakes(LINEAR, "lin_api_b");
  const owner = await ownerOfNewWorkspace(deps, ada);
  const tool = await createdLinear(deps, owner.auth);
  const held = deps.connectionCredentials.holdNextWrite();

  const first = replaceToolToken(deps, owner.auth, { toolId: tool.id, token: "lin_api_a", accountName: "a@acme.test" });
  await held.arrived;
  held.giveUp();
  expect(await first).toEqual({ ok: false, error: { code: "provider_unavailable" } });
  expect(await held.release()).toEqual({ ok: true, value: { grant: 2 } });
  const second = await replaceToolToken(deps, owner.auth, {
    toolId: tool.id,
    token: "lin_api_b",
    accountName: "b@acme.test",
  });

  expect(second.ok).toBe(true);
  expect(await keptAndShown(deps, owner.auth, tool.id)).toEqual({ token: "lin_api_b", account: "b@acme.test" });
});

// fails if: a replacement that waited for the Tool's lock reads its Connection as it was before the wait, so it keeps
// an account, and names a grant, the one it waited behind has replaced
it("a replacement that waited for another reads the Connection that one left", async () => {
  const { deps, toolServer } = withLinear();
  toolServer.alsoTakes(LINEAR, "lin_api_a");
  toolServer.alsoTakes(LINEAR, "lin_api_b");
  const owner = await ownerOfNewWorkspace(deps, ada);
  const tool = await createdLinear(deps, owner.auth);
  const held = deps.connectionCredentials.holdNextAnswer();

  const first = replaceToolToken(deps, owner.auth, { toolId: tool.id, token: "lin_api_a", accountName: "a@acme.test" });
  await held.arrived;
  const second = await startAndWait((await lockWaiters()) + 1, () =>
    replaceToolToken(deps, owner.auth, { toolId: tool.id, token: "lin_api_b" }),
  );
  held.release();

  expect((await first).ok).toBe(true);
  expect((await second.pending).ok).toBe(true);
  expect(await keptAndShown(deps, owner.auth, tool.id)).toEqual({ token: "lin_api_b", account: "a@acme.test" });
});
