import { RoomMemorySettingsBody } from "@agora/contracts";
import { makeTestDeps, ownerOfNewWorkspace, personIn } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

// fails if: the workspace control requires a Room context, crosses workspaces or is available to ordinary members
it("an Owner manages only their workspace's Room memory independently of a Room", async () => {
  const deps = makeTestDeps();
  const app = createApp(deps);
  const ada = await ownerOfNewWorkspace(deps, { subject: "ada", email: "ada@acme.test", name: "Ada" });
  const eve = await ownerOfNewWorkspace(deps, { subject: "eve", email: "eve@globex.test", name: "Eve" }, "Globex");
  const member = await personIn(
    deps,
    ada.auth.workspaceId,
    { subject: "bea", email: "bea@acme.test", name: "Bea" },
    "member",
  );
  const send = (person: typeof ada, method: string, enabled?: boolean) =>
    app.request("/room-memory/settings", {
      method,
      headers: new Headers({
        cookie: person.headers.get("cookie") ?? "",
        origin: deps.webOrigin,
        "content-type": "application/json",
      }),
      ...(enabled !== undefined && { body: JSON.stringify({ enabled }) }),
    });
  const first = await send(ada, "GET");
  expect(first.status).toBe(200);
  expect(await expectJson(first, 200, RoomMemorySettingsBody)).toEqual({ enabled: true });
  expect(await expectJson(await send(ada, "PUT", false), 200, RoomMemorySettingsBody)).toEqual({ enabled: false });
  expect(await expectJson(await send(eve, "GET"), 200, RoomMemorySettingsBody)).toEqual({ enabled: true });
  expect(await expectJson(await send(ada, "GET"), 200, RoomMemorySettingsBody)).toEqual({ enabled: false });
  expect((await send(member, "GET")).status).toBe(403);
  expect((await send(member, "PUT", true)).status).toBe(403);
});
