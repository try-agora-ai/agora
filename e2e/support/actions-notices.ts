import { expect } from "@playwright/test";
import { api, bodyOf, type Person } from "./collaboration.ts";

export const NOTICE_CHECKPOINT_TEXT = "Ana Bruno Helena: notice delivery checkpoint.";
export const OWNER_CHECKPOINT_TEXT = "Helena: notice delivery checkpoint.";

type Notices = {
  ready: number;
  attention: Array<{ roomId: string; kind: string; keys: string[] }>;
  mentioned: string[];
  leaks: number;
};
declare global {
  interface Window {
    actionsNotices: Notices;
  }
}

/** Watches the real SSE transport without replacing any response, keeping only notice metadata and a canary count. */
export function recordNotices() {
  window.actionsNotices = { ready: 0, attention: [], mentioned: [], leaks: 0 };
  const NativeSource = window.EventSource;
  window.EventSource = class extends NativeSource {
    constructor(url: string | URL, options?: EventSourceInit) {
      super(url, options);
      super.addEventListener("ready", () => window.actionsNotices.ready++);
      super.addEventListener("room.attention", (event) => {
        const notice = JSON.parse(event.data);
        window.actionsNotices.attention.push({
          roomId: notice.roomId,
          kind: notice.kind,
          keys: Object.keys(notice).sort(),
        });
      });
      super.addEventListener("room.mentioned", (event) =>
        window.actionsNotices.mentioned.push(JSON.parse(event.data).roomId),
      );
      super.addEventListener("room.event", (event) => {
        if (event.data.includes("canary-393-stopped-reply")) window.actionsNotices.leaks++;
      });
    }
  };
  const nativeFetch = window.fetch.bind(window);
  window.fetch = async (...args: Parameters<typeof fetch>) => {
    const response = await nativeFetch(...args);
    void response
      .clone()
      .text()
      .then((body) => {
        if (body.includes("canary-393-stopped-reply")) window.actionsNotices.leaks++;
      });
    return response;
  };
}

export async function deliverNoticeCheckpoint({ ana, bruno, owner }: { ana: Person; bruno: Person; owner: Person }) {
  // A later human mention on each personal channel is a delivery barrier: an unwanted completion notice cannot
  // still be in flight when we assert its absence. The Owner is an active member only in this separate Room.
  const checkpoint = await bodyOf<{ id: string }>(
    await api(owner, "POST", "/rooms", { name: "Notice checkpoint" }),
    201,
  );
  const userIds: string[] = [];
  for (const person of [ana, bruno, owner]) {
    const me = await bodyOf<{ user: { id: string } }>(await api(person, "GET", "/me"), 200);
    userIds.push(me.user.id);
    if (person !== owner)
      expect(
        (
          await api(owner, "POST", `/rooms/${checkpoint.id}/members`, {
            eventId: crypto.randomUUID(),
            userId: me.user.id,
          })
        ).status(),
      ).toBe(201);
  }
  expect(
    (
      await api(owner, "POST", `/rooms/${checkpoint.id}/messages`, {
        eventId: crypto.randomUUID(),
        text: NOTICE_CHECKPOINT_TEXT,
        mentions: userIds.map((id) => ({ type: "user", id })),
        mentionSpans: userIds.map((id, index) => ({
          type: "user",
          id,
          start: [0, 4, 10][index],
          end: [3, 9, 16][index],
        })),
      })
    ).status(),
  ).toBe(201);
  expect(
    (
      await api(ana, "POST", `/rooms/${checkpoint.id}/messages`, {
        eventId: crypto.randomUUID(),
        text: OWNER_CHECKPOINT_TEXT,
        mentions: [{ type: "user", id: userIds[2] }],
        mentionSpans: [{ type: "user", id: userIds[2], start: 0, end: 6 }],
      })
    ).status(),
  ).toBe(201);
  for (const person of [ana, bruno, owner])
    await expect.poll(() => person.page.evaluate(() => window.actionsNotices.mentioned)).toContain(checkpoint.id);
  return checkpoint.id;
}
