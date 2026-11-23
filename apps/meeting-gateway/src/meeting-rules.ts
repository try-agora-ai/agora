import type { MeetingPerson } from "./ports/meeting-browser.ts";

// #1243: what the gateway reads in the meeting to know when to go. Names are read here and nowhere else, and never
// logged.

/**
 * A participant shown as a bot or an AI notetaker: "Atlas (Ágora IA)", "Otter.ai", "Fireflies.ai Notetaker", "Read.ai
 * meeting notes", "Zoom bot". A name that only looks like one leaves the gateway with real people at worst for as long
 * as it stays alone with them: it never makes the gateway stay.
 */
const BOT_NAME = /\b(?:bot|notetaker|note taker|recorder|ai|ia)\b|\.ai\b/iu;

export function isBotName(name: string): boolean {
  return BOT_NAME.test(name);
}

/** Nobody but bots is in the meeting with the gateway's own guest: it has no one left to listen to. */
export function onlyBotsBesides(people: MeetingPerson[]): boolean {
  return people.filter((one) => !one.self).every((one) => isBotName(one.name));
}

/**
 * Someone wrote in the chat that the agents should go, as the notice tells them: "leave" or "sair", alone or after a
 * name ("Atlas, leave").
 */
export function asksToLeave(text: string): boolean {
  const words = text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[.!?]+$/u, "")
    .trim();
  return /^(?:[^,:]{1,80}[,:]\s*)?(?:leave|sair|saia)$/u.test(words);
}
