import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const ROOMS = fileURLToPath(new URL(".", import.meta.url));
const TEST = /\.test\.ts$/;

// fails if: a use case puts a person in a Room without asking canJoin, so a later entry rule (the Room's
// Collections) would not cover it (#14)
it("every use case that inserts a Room member asks canJoin first", () => {
  const entries = readdirSync(ROOMS)
    .filter((name) => name.endsWith(".ts") && !TEST.test(name) && name !== "rooms.repo.ts")
    .filter((name) => /\binsertMember\(/.test(readFileSync(join(ROOMS, name), "utf8")));

  expect(entries).toEqual([
    "accept-invite-into-default-room.ts",
    "add-room-member.ts",
    "conversations.ts",
    "create-room.ts",
    "create-workspace-with-default-room.ts",
    "direct-messages.ts",
    "join-room.ts",
    "leave-rooms-of-workspace.ts",
    "team-room.ts",
  ]);
  expect(entries.filter((name) => !/\bcanJoin\(/.test(readFileSync(join(ROOMS, name), "utf8")))).toEqual([]);
});
