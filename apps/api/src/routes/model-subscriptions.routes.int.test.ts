import {
  ModelSubscriptionDeviceCode,
  ModelSubscriptionPoll,
  ModelSubscriptionResponse,
  Problem,
} from "@agora/contracts";
import { enableWorkspaceFeature } from "@agora/domain";
import { makeTestDeps, ownerOfNewWorkspace, personIn } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

// #1166: Manage → Models → Subscriptions, the workspace's ChatGPT subscription by device code.

type App = ReturnType<typeof createApp>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const grace = { subject: "google-grace", email: "grace@acme.test", name: "Grace" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };
const alan = { subject: "google-alan", email: "alan@acme.test", name: "Alan" };
const PATH = "/models/subscriptions/openai-codex";

const send = (app: App, session: Headers, method: string, path: string) =>
  app.request(path, { method, headers: session });

// fails if: the Owner cannot connect by device code through the API, or the answers leave the contract
it("an Owner connects the subscription and sees it connected", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOfNewWorkspace(deps, ada);
  await enableWorkspaceFeature(deps, owner.auth, "subscription_models");

  expect(await expectJson(await send(app, owner.headers, "GET", PATH), 200, ModelSubscriptionResponse)).toEqual({
    provider: "openai-codex",
    state: "not_connected",
  });
  expect(
    await expectJson(await send(app, owner.headers, "POST", `${PATH}/connect`), 201, ModelSubscriptionDeviceCode),
  ).toEqual({
    verificationUri: "https://auth.openai.test/codex/device",
    userCode: "CODE-1",
    intervalSeconds: 5,
    expiresAt: "2026-01-01T00:15:00.000Z",
  });
  expect(await expectJson(await send(app, owner.headers, "POST", `${PATH}/poll`), 200, ModelSubscriptionPoll)).toEqual({
    status: "pending",
  });
  deps.connectionCredentials.approveDevice("CODE-1", { id: "chatgpt-ada", name: null, email: "ada@acme.test" });
  const connected = {
    provider: "openai-codex",
    state: "connected",
    account: { id: "chatgpt-ada", email: "ada@acme.test" },
    connectedAt: "2026-01-01T00:00:00.000Z",
    valid: true,
  };
  expect(await expectJson(await send(app, owner.headers, "POST", `${PATH}/poll`), 200, ModelSubscriptionPoll)).toEqual({
    status: "connected",
    subscription: connected,
  });
  expect(await expectJson(await send(app, owner.headers, "GET", PATH), 200, ModelSubscriptionResponse)).toEqual(
    connected,
  );

  expect((await expectJson(await send(app, owner.headers, "POST", `${PATH}/connect`), 409, Problem)).code).toBe(
    "subscription_already_connected",
  );
  expect((await send(app, owner.headers, "DELETE", PATH)).status).toBe(204);
  expect(await expectJson(await send(app, owner.headers, "GET", PATH), 200, ModelSubscriptionResponse)).toEqual({
    provider: "openai-codex",
    state: "not_connected",
  });
});

// fails if: a route answers anything but 404 without the feature, to a Manager or a member, or without a session
it("without the feature, to a Manager or a member, and without a session, every route is a 404 or a 401", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const withoutFeature = await ownerOfNewWorkspace(deps, linus, "Globex");
  const owner = await ownerOfNewWorkspace(deps, ada);
  await enableWorkspaceFeature(deps, owner.auth, "subscription_models");
  const manager = await personIn(deps, owner.auth.workspaceId, grace, "manager");
  const member = await personIn(deps, owner.auth.workspaceId, alan, "member");

  for (const session of [withoutFeature.headers, manager.headers, member.headers]) {
    for (const [method, path] of [
      ["GET", PATH],
      ["POST", `${PATH}/connect`],
      ["POST", `${PATH}/poll`],
      ["DELETE", PATH],
    ] as const) {
      const body = await expectJson(await send(app, session, method, path), 404, Problem);
      expect(body.code).toBe("not_found");
    }
  }
  expect((await app.request(PATH)).status).toBe(401);
  expect(deps.connectionCredentials.deviceAuthorizations).toEqual([]);
});

// fails if: polling with nothing waiting, or a vault that cannot be reached, answers 500 or a guess
it("polling with nothing waiting is a 409, and the vault down a 503", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const owner = await ownerOfNewWorkspace(deps, ada);
  await enableWorkspaceFeature(deps, owner.auth, "subscription_models");

  expect((await expectJson(await send(app, owner.headers, "POST", `${PATH}/poll`), 409, Problem)).code).toBe(
    "subscription_not_connecting",
  );
  deps.connectionCredentials.failNextDeviceCall();
  expect((await expectJson(await send(app, owner.headers, "POST", `${PATH}/connect`), 503, Problem)).code).toBe(
    "provider_unavailable",
  );

  await send(app, owner.headers, "POST", `${PATH}/connect`);
  deps.connectionCredentials.approveDevice("CODE-1", { id: "chatgpt-ada", name: null, email: "ada@acme.test" });
  await send(app, owner.headers, "POST", `${PATH}/poll`);
  deps.connectionCredentials.failNextStatus();
  expect((await expectJson(await send(app, owner.headers, "GET", PATH), 503, Problem)).code).toBe(
    "provider_unavailable",
  );
});
