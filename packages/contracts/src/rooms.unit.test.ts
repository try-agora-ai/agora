import { describe, expect, it } from "vitest";
import { PostMessageBody } from "./rooms.ts";

const eventId = "0199e5c2-7f3a-7b4c-8d5e-000000000001";
const atlas = "agent_0199e5c2-7f3a-7b4c-8d5e-0000000000a1";
const nova = "agent_0199e5c2-7f3a-7b4c-8d5e-0000000000a2";
const maya = "user_0199e5c2-7f3a-7b4c-8d5e-0000000000b1";

const agent = (id: string) => ({ type: "agent" as const, id });

describe("PostMessageBody mentions", () => {
  // fails if: a message without mentions stops being accepted, or gets no empty lists
  it("a message without mentions is accepted with empty lists", () => {
    expect(PostMessageBody.parse({ eventId, text: "@Atlas hi" })).toEqual({
      eventId,
      text: "@Atlas hi",
      mentions: [],
      mentionSpans: [],
    });
  });

  // fails if: the positions of a mention are not kept as sent
  it("two agents and a person, each with the place of its mention in the text", () => {
    const body = {
      eventId,
      text: "@Atlas and @Nova, ask @Maya",
      mentions: [agent(atlas), agent(nova), { type: "user", id: maya }],
      mentionSpans: [
        { start: 0, end: 6, ...agent(atlas) },
        { start: 11, end: 16, ...agent(nova) },
        { start: 22, end: 27, type: "user", id: maya },
      ],
    };
    expect(PostMessageBody.parse(body)).toEqual(body);
  });

  // fails if: one of the broken shapes is accepted
  it.each([
    [
      "the same mention twice in the list",
      { mentions: [agent(atlas), agent(atlas)], mentionSpans: [{ start: 0, end: 6, ...agent(atlas) }] },
    ],
    ["a mention without its place in the text", { mentions: [agent(atlas)], mentionSpans: [] }],
    ["a place for a mention not in the list", { mentions: [], mentionSpans: [{ start: 0, end: 6, ...agent(atlas) }] }],
    [
      "a place past the end of the text",
      { mentions: [agent(atlas)], mentionSpans: [{ start: 8, end: 30, ...agent(atlas) }] },
    ],
    [
      "two places that overlap",
      {
        mentions: [agent(atlas), agent(nova)],
        mentionSpans: [
          { start: 0, end: 6, ...agent(atlas) },
          { start: 4, end: 9, ...agent(nova) },
        ],
      },
    ],
    [
      "the list out of the order of the text",
      {
        mentions: [agent(nova), agent(atlas)],
        mentionSpans: [
          { start: 0, end: 6, ...agent(atlas) },
          { start: 11, end: 16, ...agent(nova) },
        ],
      },
    ],
    ["an agent id given as a person", { mentions: [{ type: "user", id: atlas }], mentionSpans: [] }],
  ])("%s is refused", (_case, mentions) => {
    expect(PostMessageBody.safeParse({ eventId, text: "@Atlas and @Nova, ask @Maya", ...mentions }).success).toBe(
      false,
    );
  });
});
