import { RealtimeAttention, RoomListResponse, toPublicId } from "@agora/contracts";
import { changeRunState, createRoom, postRunReply, queueRuns } from "@agora/domain";
import { makeTestDeps, memberOfRoom, roomWithAgent, signIn } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";
import { openSse } from "../testing/read-sse.ts";

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };

// fails if: the DTO drops working, the stream hardcodes approvals, or only the Room open receives a working notice.
it("another Room's working mark arrives over SSE and its current value is readable through HTTP", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada);
  const member = await memberOfRoom(deps, owner, roomId, bea);
  const away = await createRoom(deps, member, { name: "Other Room" });
  if (!away.ok) throw new Error(away.error.code);
  const app = createApp(deps);
  const headers = await signIn(deps, "google", bea);
  const id = toPublicId("room", roomId);
  const stream = openSse(await app.request(`/realtime?room=${toPublicId("room", away.value.id)}`, { headers }));
  const listed = async () =>
    (await expectJson(await app.request("/rooms", { headers }), 200, RoomListResponse)).rooms.find(
      (room) => room.id === id,
    );
  const nextAttention = async () => {
    for (;;) {
      const [frame] = await stream.events(1);
      if (frame?.event === "room.attention") {
        expect(frame.id).toBeUndefined();
        return RealtimeAttention.parse(JSON.parse(frame.data ?? ""));
      }
    }
  };
  try {
    expect((await stream.events(1))[0]?.event).toBe("ready");
    expect(await listed()).toMatchObject({ agentWorking: false });
    const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
    if (!run) throw new Error("Missing run");
    expect(await changeRunState(deps, owner, { runId: run.runId, status: "working" })).toMatchObject({ ok: true });
    expect(await nextAttention()).toEqual({ roomId: id, kind: "working" });
    expect(await listed()).toMatchObject({ agentWorking: true });
    expect(await postRunReply(deps, owner, { runId: run.runId, text: "Private answer" })).toMatchObject({ ok: true });
    expect(await nextAttention()).toEqual({ roomId: id, kind: "working" });
    expect(await listed()).toMatchObject({ agentWorking: false });
  } finally {
    await stream.close();
  }
});
