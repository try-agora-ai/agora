import { fromPublicId, RealtimeRoomEvent, RoomCreatedResponse, RoomEvent, WorkspaceResponse } from "@agora/contracts";
import { joinRoom, joinWorkspace, type makeTestDeps, signIn } from "@agora/domain/testing";
import { expect } from "vitest";
import type { createApp } from "../app.ts";
import { expectJson } from "./expect-json.ts";
import type { SseFrame } from "./read-sse.ts";

// The people, workspaces and Rooms of the realtime tests, prepared through the API itself.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
export const carl = { subject: "google-carl", email: "carl@globex.test", name: "Carl" };

type App = ReturnType<typeof createApp>;
type TestDeps = ReturnType<typeof makeTestDeps>;

const json = (session: Headers) => ({ ...Object.fromEntries(session), "content-type": "application/json" });
const eventIdOf = (n: number) => `0199e5c2-7f3a-7b4c-8d5e-${n.toString().padStart(12, "0")}`;

/** Ada's workspace and Room. */
export async function acmeRoom(app: App, deps: TestDeps, account = ada, workspaceName = "Acme") {
  const session = await signIn(deps, "google", account);
  const created = await app.request("/workspaces", {
    method: "POST",
    headers: json(session),
    body: JSON.stringify({ name: workspaceName }),
  });
  const workspace = await expectJson(created, 201, WorkspaceResponse);
  return { session, workspace, room: await newRoom(app, session, "Product launch") };
}

export async function newRoom(app: App, session: Headers, name: string) {
  const res = await app.request("/rooms", { method: "POST", headers: json(session), body: JSON.stringify({ name }) });
  return expectJson(res, 201, RoomCreatedResponse);
}

/** Bea, a person of Ada's workspace; in the Room only when `inRoom`. */
export async function beaIn(deps: TestDeps, workspaceId: string, roomId: string, inRoom: boolean) {
  const session = await signIn(deps, "google", bea);
  await joinWorkspace(deps, session, fromPublicId("workspace", workspaceId) ?? "", "member");
  if (inRoom) await joinRoom(deps, session, fromPublicId("room", roomId) ?? "");
  return session;
}

export async function post(app: App, session: Headers, roomId: string, n: number) {
  const res = await app.request(`/rooms/${roomId}/messages`, {
    method: "POST",
    headers: json(session),
    body: JSON.stringify({ eventId: eventIdOf(n), text: `message ${n}` }),
  });
  return expectJson(res, 201, RoomEvent);
}

export const stream = (app: App, session: Headers, query: string, headers: Record<string, string> = {}) =>
  app.request(`/realtime?${query}`, { headers: { ...Object.fromEntries(session), ...headers } });

/** `[seq, text]` of each Room event frame, checking that the SSE id is the seq. */
export function seqsAndTexts(frames: SseFrame[]) {
  return frames.map((frame) => {
    expect(frame.event).toBe("room.event");
    const { event } = RealtimeRoomEvent.parse(JSON.parse(frame.data ?? ""));
    expect(frame.id).toBe(String(event.seq));
    return [event.seq, "text" in event.payload ? event.payload.text : event.type];
  });
}
