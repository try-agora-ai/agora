import { MeResponse, RoomEventsResponse } from "@agora/contracts";
import { expect, it } from "vitest";
import type { createApp } from "./app.ts";
import { seedSampleData } from "./sample-data.ts";
import { expectJson } from "./testing/expect-json.ts";
import { roomsOf, seeded, signInAs } from "./testing/sample-data.ts";

/**
 * What the seed writes, read with `sampleLogOf`. Its event ids are UUIDs version 5, out of version 8, which only the
 * system's events may take (ADR-0040).
 */
const SAMPLE_LOG = {
  "ana@acme.test": [
    ["General", []],
    [
      "Launch plan",
      [
        [1, "03b985df-3cc4-533b-9e37-04c75dd4ca36", "Kicking off the launch plan for the new onboarding."],
        [2, "987b12f2-3457-5bec-a3b5-c87a7719f7d5", "First draft of the timeline is in the doc, comments welcome."],
        [3, "83994bec-10fd-5285-86ee-83ad58853e4d", "Let's freeze the scope by Friday."],
      ],
    ],
    [
      "Weekly sync",
      [
        [1, "d88d46b4-06dd-572a-b279-e8efa92a4c86", "Agenda for Monday: hiring, launch, support backlog."],
        [2, "7e21cb3b-4efc-5789-bb02-247ee21a080a", "Support backlog is down to 12."],
        [3, "80531068-9ab8-52d4-aa12-ada6f5df74e9", "Thanks!"],
      ],
    ],
  ],
  "bruno@acme.test": [
    [
      "Design review",
      [
        [1, "4310af8f-a4b5-5571-91ce-8469b2377e73", "New sign-in screens are ready for review."],
        [2, "8b784da7-b951-5556-8632-352e3240c273", "Two variants of the empty state."],
        [3, "c8ee6048-d78f-5601-96df-d013fd1ece4f", "Ping me here."],
      ],
    ],
  ],
  "carla@globex.test": [
    ["General", []],
    [
      "Hiring",
      [
        [1, "977dd519-000c-5d47-a690-e8801c1f89f4", "Three candidates for the backend role."],
        [2, "e3115d97-e009-5f08-b559-9ac515e92350", "Interviews next Tuesday."],
        [3, "38505ccf-a4f6-5d85-a541-f35fe4b9d6dc", "Scorecards due Wednesday."],
      ],
    ],
  ],
  "davi@globex.test": [
    [
      "Onboarding",
      [
        [1, "d0525673-0d49-53a8-bbaf-b3dbf64cf2f5", "Welcome aboard!"],
        [2, "f307ddd3-9e27-5347-82a2-fd338b2b201e", "Your laptop arrives on Monday."],
        [3, "3a58481e-f2a3-5979-a820-aaa8a06c284f", "Ask anything here."],
      ],
    ],
  ],
};

/**
 * The whole log of every sample Room, as each person reads it, the Rooms sorted by name: a message of the person
 * reading as `[seq, eventId, text]`, any other event as `[seq, type, author]`.
 */
async function sampleLogOf(app: ReturnType<typeof createApp>) {
  const found: Record<string, Array<[string, unknown[][]]>> = {};
  for (const email of Object.keys(SAMPLE_LOG)) {
    const headers = await signInAs(app, email);
    const me = await expectJson(await app.request("/me", { headers }), 200, MeResponse);
    const rooms = await roomsOf(app, headers);
    const logs = await Promise.all(
      rooms.map(async (room): Promise<[string, unknown[][]]> => {
        const { events } = await expectJson(
          await app.request(`/rooms/${room.id}/events`, { headers }),
          200,
          RoomEventsResponse,
        );
        return [
          room.name,
          events.map((event) =>
            event.type === "message.posted" && event.author.id === me.user.id
              ? [event.seq, event.eventId, event.payload.text]
              : [event.seq, event.type, "author" in event ? event.author : null],
          ),
        ];
      }),
    );
    found[email] = logs.sort(([a], [b]) => a.localeCompare(b));
  }
  return found;
}

// fails if: a cheaper seed writes another log than the one it wrote before #215 (another text, id, order or author)
it("seeding once or twice writes the same log in every sample Room", async () => {
  const { deps, app } = await seeded();
  const once = await sampleLogOf(app);

  await seedSampleData(deps);

  expect(once).toEqual(SAMPLE_LOG);
  expect(await sampleLogOf(app)).toEqual(SAMPLE_LOG);
});

// fails if: seeding again sends the Rooms every message they already have, the cost of each run of `bun run dev` (#215)
it("seeding again sends no message the Rooms already have", async () => {
  const { deps } = await seeded();
  const before = deps.logger.lines.length;

  await seedSampleData(deps);

  const writes = deps.logger.lines
    .slice(before)
    .filter((line) => line.msg === "room event appended" || line.msg === "room event resend absorbed");
  expect(writes).toEqual([]);
});
