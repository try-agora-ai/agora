import type { RoomAccessFacts } from "./can-read-room.ts";

/** #387: who would stop a run: a person, or an agent, which never may. */
export type StopActor = { type: "user"; userId: string } | { type: "agent"; agentId: string };

/**
 * #387 (P10 of epic #4): whether the actor stops a run of the Room, or removes one from its queue: any active member of
 * the Room, whoever asked for the run; an agent never, and neither an Owner who only reads the Room nor a suspended
 * member. Whether the run may still be stopped is its state's, under the Room's lock.
 */
export function canStopRun(actor: StopActor, facts: RoomAccessFacts): boolean {
  return actor.type === "user" && facts.membership?.status === "active";
}
