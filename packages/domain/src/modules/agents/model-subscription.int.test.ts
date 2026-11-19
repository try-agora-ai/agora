import { expect, it } from "vitest";
import { makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace, personIn } from "../../testing/people.ts";
import { enableWorkspaceFeature } from "../identity/index.ts";
import {
  connectModelSubscription,
  disconnectModelSubscription,
  getModelSubscription,
  pollModelSubscription,
} from "./model-subscription.ts";

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const grace = { subject: "google-grace", email: "grace@acme.test", name: "Grace" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };
const chatgpt = { id: "chatgpt-account-ada", name: null, email: "ada@acme.test" };

async function ownerWithFeature(deps: ReturnType<typeof makeTestDeps>, account = ada, name = "Acme") {
  const owner = await ownerOfNewWorkspace(deps, account, name);
  await enableWorkspaceFeature(deps, owner.auth, "subscription_models");
  return owner;
}

// fails if: the Owner cannot connect the subscription by device code, or the screen does not learn the account
it("an Owner connects the subscription by device code and sees the account", async () => {
  const deps = makeTestDeps();
  const owner = await ownerWithFeature(deps);

  expect(await getModelSubscription(deps, owner.auth)).toEqual({
    ok: true,
    value: { provider: "openai-codex", state: "not_connected" },
  });
  const started = await connectModelSubscription(deps, owner.auth);
  expect(started).toEqual({
    ok: true,
    value: {
      verificationUri: "https://auth.openai.test/codex/device",
      userCode: "CODE-1",
      intervalSeconds: 5,
      expiresAt: new Date("2026-01-01T00:15:00.000Z"),
    },
  });
  expect(await pollModelSubscription(deps, owner.auth)).toEqual({ ok: true, value: { status: "pending" } });
  expect(await getModelSubscription(deps, owner.auth)).toEqual({
    ok: true,
    value: { provider: "openai-codex", state: "connecting" },
  });

  deps.connectionCredentials.approveDevice("CODE-1", chatgpt);
  const connected = {
    provider: "openai-codex",
    state: "connected",
    account: { id: "chatgpt-account-ada", email: "ada@acme.test" },
    connectedAt: new Date("2026-01-01T00:00:00.000Z"),
    valid: true,
  };
  expect(await pollModelSubscription(deps, owner.auth)).toEqual({
    ok: true,
    value: { status: "connected", subscription: connected },
  });
  expect(await getModelSubscription(deps, owner.auth)).toEqual({ ok: true, value: connected });
  expect(deps.connectionCredentials.credentials.map((each) => each.provider)).toEqual(["openai_codex"]);
});

// fails if: the subscription is reachable without the feature, by someone other than an Owner, or from another
// workspace (#1166: a 404 for all of them)
it("without the feature, for a Manager or a member, and across workspaces, there is no subscription", async () => {
  const deps = makeTestDeps();
  const withoutFeature = await ownerOfNewWorkspace(deps, linus, "Globex");
  const owner = await ownerWithFeature(deps);
  const manager = await personIn(deps, owner.auth.workspaceId, grace, "manager");
  await connectModelSubscription(deps, owner.auth);

  for (const auth of [withoutFeature.auth, manager.auth]) {
    expect(await getModelSubscription(deps, auth)).toEqual({ ok: false, error: { code: "not_found" } });
    expect(await connectModelSubscription(deps, auth)).toEqual({ ok: false, error: { code: "not_found" } });
    expect(await pollModelSubscription(deps, auth)).toEqual({ ok: false, error: { code: "not_found" } });
    expect(await disconnectModelSubscription(deps, auth)).toEqual({ ok: false, error: { code: "not_found" } });
  }
  expect(deps.connectionCredentials.deviceAuthorizations.map((each) => each.workspaceId)).toEqual([
    owner.auth.workspaceId,
  ]);

  const other = await ownerWithFeature(deps, { ...linus, subject: "google-linus-2", email: "l2@globex.test" }, "G2");
  expect(await getModelSubscription(deps, other.auth)).toEqual({
    ok: true,
    value: { provider: "openai-codex", state: "not_connected" },
  });
  expect(await pollModelSubscription(deps, other.auth)).toEqual({
    ok: false,
    error: { code: "subscription_not_connecting" },
  });
});

// fails if: a denied or expired device code leaves the subscription waiting, or connecting again reuses it
it("a denied or expired device code ends the attempt, and connecting again starts another", async () => {
  const deps = makeTestDeps();
  const owner = await ownerWithFeature(deps);

  await connectModelSubscription(deps, owner.auth);
  deps.connectionCredentials.denyDevice("CODE-1");
  expect(await pollModelSubscription(deps, owner.auth)).toEqual({ ok: true, value: { status: "denied" } });
  expect(await getModelSubscription(deps, owner.auth)).toEqual({
    ok: true,
    value: { provider: "openai-codex", state: "not_connected" },
  });

  await connectModelSubscription(deps, owner.auth);
  deps.connectionCredentials.expireDevice("CODE-2");
  expect(await pollModelSubscription(deps, owner.auth)).toEqual({ ok: true, value: { status: "expired" } });

  const again = await connectModelSubscription(deps, owner.auth);
  expect(again.ok && again.value.userCode).toBe("CODE-3");
});

// fails if: connecting over a connected subscription replaces it, or disconnecting leaves the credential in the vault
it("a connected subscription is disconnected before another is connected, and disconnecting retires it", async () => {
  const deps = makeTestDeps();
  const owner = await ownerWithFeature(deps);
  await connectModelSubscription(deps, owner.auth);
  deps.connectionCredentials.approveDevice("CODE-1", chatgpt);
  await pollModelSubscription(deps, owner.auth);

  expect(await connectModelSubscription(deps, owner.auth)).toEqual({
    ok: false,
    error: { code: "subscription_already_connected" },
  });
  expect(await disconnectModelSubscription(deps, owner.auth)).toEqual({ ok: true, value: null });

  expect(deps.connectionCredentials.credentials).toEqual([]);
  expect(await getModelSubscription(deps, owner.auth)).toEqual({
    ok: true,
    value: { provider: "openai-codex", state: "not_connected" },
  });
});

// fails if: a subscription the provider stopped taking still shows as valid
it("a subscription the provider stopped taking shows as not valid", async () => {
  const deps = makeTestDeps();
  const owner = await ownerWithFeature(deps);
  await connectModelSubscription(deps, owner.auth);
  deps.connectionCredentials.approveDevice("CODE-1", chatgpt);
  await pollModelSubscription(deps, owner.auth);
  const [credential] = deps.connectionCredentials.credentials;
  deps.connectionCredentials.invalidateCredential(credential?.id ?? "");

  const result = await getModelSubscription(deps, owner.auth);

  expect(result.ok && result.value.state === "connected" && result.value.valid).toBe(false);
});

// fails if: the user code or a token reaches the log, or the steps are not logged
it("the steps are logged with the workspace and the provider, never the code", async () => {
  const deps = makeTestDeps();
  const owner = await ownerWithFeature(deps);
  await connectModelSubscription(deps, owner.auth);
  deps.connectionCredentials.approveDevice("CODE-1", chatgpt);
  await pollModelSubscription(deps, owner.auth);
  await disconnectModelSubscription(deps, owner.auth);

  const lines = deps.logger.lines.filter((line) => String(line.msg).startsWith("model subscription"));
  expect(lines.map((line) => [line.msg, line.provider, line.workspaceId])).toEqual([
    ["model subscription connecting", "openai-codex", `workspace_${owner.auth.workspaceId}`],
    ["model subscription connected", "openai-codex", `workspace_${owner.auth.workspaceId}`],
    ["model subscription disconnected", "openai-codex", `workspace_${owner.auth.workspaceId}`],
  ]);
  expect(JSON.stringify(deps.logger.lines)).not.toContain("CODE-1");
});

// fails if: a disconnection while the vault finishes the sign-in leaves a credential active in the vault
it("disconnecting while the sign-in completes leaves no credential behind", async () => {
  const deps = makeTestDeps();
  const owner = await ownerWithFeature(deps);
  await connectModelSubscription(deps, owner.auth);
  deps.connectionCredentials.approveDevice("CODE-1", chatgpt);
  const held = deps.connectionCredentials.holdNextDevicePoll();

  const polling = pollModelSubscription(deps, owner.auth);
  await held.arrived;
  expect(await disconnectModelSubscription(deps, owner.auth)).toEqual({ ok: true, value: null });
  held.release();

  expect(await polling).toEqual({ ok: false, error: { code: "subscription_not_connecting" } });
  expect(deps.connectionCredentials.credentials).toEqual([]);
  expect(await getModelSubscription(deps, owner.auth)).toEqual({
    ok: true,
    value: { provider: "openai-codex", state: "not_connected" },
  });
});

// fails if: the vault down makes a subscription read as valid
it("the vault down when reading a connected subscription is said, not read as valid", async () => {
  const deps = makeTestDeps();
  const owner = await ownerWithFeature(deps);
  await connectModelSubscription(deps, owner.auth);
  deps.connectionCredentials.approveDevice("CODE-1", chatgpt);
  await pollModelSubscription(deps, owner.auth);
  deps.connectionCredentials.failNextStatus();

  expect(await getModelSubscription(deps, owner.auth)).toEqual({ ok: false, error: { code: "provider_unavailable" } });
});

// fails if: a second page's poll of the same sign-in, answered after the first connected it, retires the credential
it("two pages polling the same sign-in keep the subscription connected", async () => {
  const deps = makeTestDeps();
  const owner = await ownerWithFeature(deps);
  await connectModelSubscription(deps, owner.auth);
  deps.connectionCredentials.approveDevice("CODE-1", chatgpt);
  const held = deps.connectionCredentials.holdNextDevicePoll();

  const first = pollModelSubscription(deps, owner.auth);
  await held.arrived;
  const second = await pollModelSubscription(deps, owner.auth);
  held.release();

  expect(second.ok && second.value.status).toBe("connected");
  expect((await first).ok && (await first).ok && second.ok).toBe(true);
  expect(deps.connectionCredentials.credentials.map((each) => each.status)).toEqual(["active"]);
  const read = await getModelSubscription(deps, owner.auth);
  expect(read.ok && read.value.state === "connected" && read.value.valid).toBe(true);
});

// fails if: a retirement the vault failed is forgotten, so disconnecting again leaves the credential active
it("a retirement the vault failed is tried again by the next disconnection", async () => {
  const deps = makeTestDeps();
  const owner = await ownerWithFeature(deps);
  await connectModelSubscription(deps, owner.auth);
  deps.connectionCredentials.approveDevice("CODE-1", chatgpt);
  await pollModelSubscription(deps, owner.auth);
  deps.connectionCredentials.failNextRetire();
  expect(await disconnectModelSubscription(deps, owner.auth)).toEqual({
    ok: false,
    error: { code: "provider_unavailable" },
  });
  expect(deps.connectionCredentials.credentials.map((each) => each.status)).toEqual(["active"]);

  expect(await disconnectModelSubscription(deps, owner.auth)).toEqual({ ok: true, value: null });

  expect(deps.connectionCredentials.credentials).toEqual([]);
});

// fails if: a sign-in the vault completed, whose answer was lost, leaves a credential active after disconnecting
it("disconnecting an attempt whose completion was lost retires the credential the vault kept", async () => {
  const deps = makeTestDeps();
  const owner = await ownerWithFeature(deps);
  await connectModelSubscription(deps, owner.auth);
  deps.connectionCredentials.approveDevice("CODE-1", chatgpt);
  deps.connectionCredentials.loseNextDevicePollAnswer();
  expect(await pollModelSubscription(deps, owner.auth)).toEqual({ ok: false, error: { code: "provider_unavailable" } });
  expect(deps.connectionCredentials.credentials.map((each) => each.status)).toEqual(["active"]);

  expect(await disconnectModelSubscription(deps, owner.auth)).toEqual({ ok: true, value: null });

  expect(deps.connectionCredentials.credentials).toEqual([]);
});

// fails if: after a retirement the vault failed, reading the subscription again hides it instead of finishing it
it("reading the subscription finishes a retirement the vault failed", async () => {
  const deps = makeTestDeps();
  const owner = await ownerWithFeature(deps);
  await connectModelSubscription(deps, owner.auth);
  deps.connectionCredentials.approveDevice("CODE-1", chatgpt);
  await pollModelSubscription(deps, owner.auth);
  deps.connectionCredentials.failNextRetire();
  expect(await disconnectModelSubscription(deps, owner.auth)).toEqual({
    ok: false,
    error: { code: "provider_unavailable" },
  });

  expect(await getModelSubscription(deps, owner.auth)).toEqual({
    ok: true,
    value: { provider: "openai-codex", state: "not_connected" },
  });
  expect(deps.connectionCredentials.credentials).toEqual([]);
});

// fails if: settling an attempt the vault still has pending forgets it, and its later completion stays active
it("an ended attempt still pending at the vault is settled again until it ends", async () => {
  const deps = makeTestDeps();
  const owner = await ownerWithFeature(deps);
  await connectModelSubscription(deps, owner.auth);
  const held = deps.connectionCredentials.holdNextDevicePoll();
  const polling = pollModelSubscription(deps, owner.auth);
  await held.arrived;
  expect(await disconnectModelSubscription(deps, owner.auth)).toEqual({ ok: true, value: null });
  deps.connectionCredentials.approveDevice("CODE-1", chatgpt);
  deps.connectionCredentials.loseNextDevicePollAnswer();
  held.release();
  await polling;
  expect(deps.connectionCredentials.credentials.map((each) => each.status)).toEqual(["active"]);

  expect(await getModelSubscription(deps, owner.auth)).toEqual({
    ok: true,
    value: { provider: "openai-codex", state: "not_connected" },
  });

  expect(deps.connectionCredentials.credentials).toEqual([]);
});
