import { afterEach, expect, it } from "vitest";
import { openReadChannel } from "./read-across-tabs.ts";

const ADA = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4";
const GRACE = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b6";
const ACME = "workspace_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b5";
const GLOBEX = "workspace_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b7";
const ROOM = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1";
const OTHER_ROOM = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c2";

const opened: Array<{ close: () => void }> = [];
afterEach(() => {
  for (const channel of opened.splice(0)) channel.close();
});

/** A tab of `userId` in `workspaceId`, with the Rooms it heard read elsewhere. */
function tab(userId: string, workspaceId: string) {
  const heard: string[] = [];
  let wake: () => void = () => undefined;
  const channel = openReadChannel(userId, workspaceId, (roomId) => {
    heard.push(roomId);
    wake();
  });
  opened.push(channel);
  const hears = (count: number) =>
    new Promise<string[]>((resolve) => {
      wake = () => {
        if (heard.length >= count) resolve(heard);
      };
      wake();
    });
  return { ...channel, heard, hears };
}

/** Another sender on the channel `name`, which is not a tab of the app. */
function stranger(name: string) {
  const channel = new BroadcastChannel(name);
  opened.push(channel);
  return channel;
}

// fails if: a read in one tab of the person is not heard in their other tab of the same workspace
it("a read told by a tab of the same person and workspace is heard with its Room", async () => {
  const listening = tab(ADA, ACME);
  tab(ADA, ACME).tell(ROOM);

  expect(await listening.hears(1)).toEqual([ROOM]);
});

// fails if: every person and workspace of the browser share one channel, which is then heard by whoever opens it
it("the channel is named after the workspace and the person", async () => {
  const listening = tab(ADA, ACME);
  stranger(`agora:room-read:${ACME}:${ADA}`).postMessage({ userId: ADA, workspaceId: ACME, roomId: ROOM });

  expect(await listening.hears(1)).toEqual([ROOM]);
});

// fails if: a read of another person signed in on the same browser clears this person's mention
it("a read told by another person of the same workspace is not heard", async () => {
  const listening = tab(ADA, ACME);
  const witness = tab(GRACE, ACME);
  tab(GRACE, ACME).tell(ROOM);

  expect(await witness.hears(1)).toEqual([ROOM]);
  expect(listening.heard).toEqual([]);
});

// fails if: a read the same person made in another workspace clears a mention in this one
it("a read told by the same person in another workspace is not heard", async () => {
  const listening = tab(ADA, ACME);
  const witness = tab(ADA, GLOBEX);
  tab(ADA, GLOBEX).tell(ROOM);

  expect(await witness.hears(1)).toEqual([ROOM]);
  expect(listening.heard).toEqual([]);
});

// fails if: a message on the person's channel that the app did not tell, or told for someone else, makes the list read
it("a malformed message, or one for another person, workspace or kind of id, is ignored", async () => {
  const listening = tab(ADA, ACME);
  const sender = stranger(`agora:room-read:${ACME}:${ADA}`);
  for (const message of [
    null,
    "read",
    ROOM,
    {},
    { roomId: ROOM },
    { userId: ADA, workspaceId: ACME },
    { userId: ADA, workspaceId: ACME, roomId: 42 },
    { userId: ADA, workspaceId: ACME, roomId: "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1" },
    { userId: GRACE, workspaceId: ACME, roomId: ROOM },
    { userId: ADA, workspaceId: GLOBEX, roomId: ROOM },
  ]) {
    sender.postMessage(message);
  }
  // One sender's messages arrive in the order it posted them: once this one is heard, the ones before were not.
  sender.postMessage({ userId: ADA, workspaceId: ACME, roomId: OTHER_ROOM });

  expect(await listening.hears(1)).toEqual([OTHER_ROOM]);
});
