import { expect, it } from "vitest";
import { asksToLeave, isBotName, onlyBotsBesides } from "./meeting-rules.ts";

// fails if: a person is taken for a bot (the gateway would leave people), or a common notetaker is taken for a person
it.each([
  ["Atlas (Ágora IA)", true],
  ["Otter.ai", true],
  ["Fireflies.ai Notetaker", true],
  ["Read.ai meeting notes", true],
  ["Zoom bot", true],
  ["Ada Lovelace", false],
  ["Aiko Tanaka", false],
  ["Iara Souza", false],
  ["Robotics Team", false],
])("%s is a bot: %s", (name, bot) => {
  expect(isBotName(name)).toBe(bot);
});

// fails if: the gateway counts itself, or an empty meeting keeps it in
it.each([
  [[{ name: "Atlas (Ágora IA)", self: true }], true],
  [
    [
      { name: "Atlas (Ágora IA)", self: true },
      { name: "Otter.ai", self: false },
    ],
    true,
  ],
  [
    [
      { name: "Atlas (Ágora IA)", self: true },
      { name: "Ada", self: false },
    ],
    false,
  ],
])("only bots besides the guest in %j: %s", (people, alone) => {
  expect(onlyBotsBesides(people)).toBe(alone);
});

// fails if: the chat command is missed, or an ordinary message about leaving takes the agents out
it.each([
  ["leave", true],
  ["Leave.", true],
  ["Atlas, leave", true],
  ["@Atlas: sair", true],
  ["saia!", true],
  ["I have to leave early", false],
  ["leave the doc open", false],
  ["please don't leave", false],
])("%s asks to leave: %s", (text, asks) => {
  expect(asksToLeave(text)).toBe(asks);
});
