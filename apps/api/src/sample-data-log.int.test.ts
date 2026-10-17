import { MeResponse, RoomEventsResponse } from "@agora/contracts";
import { expect, it } from "vitest";
import type { createApp } from "./app.ts";
import { seedSampleData } from "./sample-data.ts";
import { expectJson } from "./testing/expect-json.ts";
import { roomsOf, seeded, signInAs } from "./testing/sample-data.ts";

/** What the seed wrote before #215, read with `sampleLogOf`. */
const SAMPLE_LOG = {
  "ana@acme.test": [
    ["General", []],
    [
      "Launch plan",
      [
        [1, "31c74d6b-ddc9-8170-b4d1-b624cbbfa5d3", "Kicking off the launch plan for the new onboarding."],
        [2, "a20dcd8e-48f3-8043-b4d9-86c49fec9193", "First draft of the timeline is in the doc, comments welcome."],
        [3, "af1c3cb4-65ae-82af-a63c-1e338b76e476", "Let's freeze the scope by Friday."],
      ],
    ],
    [
      "Weekly sync",
      [
        [1, "934fbd43-696e-8eb0-94a0-6cccc1368506", "Agenda for Monday: hiring, launch, support backlog."],
        [2, "9efa2a50-0edd-8660-9d7e-35fdb9e93ca3", "Support backlog is down to 12."],
        [3, "ec96d17b-fbf5-803b-97e0-18b843e3b23b", "Thanks!"],
      ],
    ],
  ],
  "bruno@acme.test": [
    [
      "Design review",
      [
        [1, "e46c69f5-38a5-8132-8f93-45dca47fbebe", "New sign-in screens are ready for review."],
        [2, "68e2c18b-750d-8af7-9f2d-919193e6fe44", "Two variants of the empty state."],
        [3, "109c1981-0744-88ab-a9dc-115e07f6675a", "Ping me here."],
      ],
    ],
  ],
  "carla@globex.test": [
    ["General", []],
    [
      "Hiring",
      [
        [1, "3f975600-e6c2-831e-8f52-88a5eb1e0dbd", "Three candidates for the backend role."],
        [2, "7661fd72-fe4b-8a38-b75f-7c37e69aaf1e", "Interviews next Tuesday."],
        [3, "228dd6c6-d4ab-8be8-b641-ffa7fe38f790", "Scorecards due Wednesday."],
      ],
    ],
  ],
  "davi@globex.test": [
    [
      "Onboarding",
      [
        [1, "9a02ceee-2611-8553-8274-e7535c2ff1a6", "Welcome aboard!"],
        [2, "0f66007f-2f66-80f7-aa6a-614a0a2e369e", "Your laptop arrives on Monday."],
        [3, "0881a709-be92-8d50-8f19-1ebb918228cf", "Ask anything here."],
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
