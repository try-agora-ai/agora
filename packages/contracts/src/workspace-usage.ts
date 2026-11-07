import { z } from "zod";
import { AgentId, UserId } from "./ids.ts";

// #949: Manage → Usage, what the workspace's runs of a month cost (ADR-0038's estimate), read only.

/** An IANA time zone the runtime knows ("America/Sao_Paulo"); any other would reach the database and answer 500. */
const TimeZone = z.string().refine(
  (name) => {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: name });
      return true;
      // Stryker disable next-line BlockStatement: an empty catch returns undefined, which refine refuses as it does false.
    } catch {
      return false;
    }
  },
  { error: "Expected an IANA time zone" },
);

/** Query of `GET /usage`: the runs asked for from `from` (included) to `to` (not), each day cut in `timeZone`. */
export const WorkspaceUsageQuery = z.strictObject({
  from: z.iso.datetime(),
  to: z.iso.datetime(),
  timeZone: TimeZone,
});
export type WorkspaceUsageQuery = z.infer<typeof WorkspaceUsageQuery>;

const UsageSum = { count: z.number().int().nonnegative(), costMicroUsd: z.number().int().nonnegative() };

/** Response of `GET /usage`: the period's total, the five agents and people that spent the most, and each day with runs. */
export const WorkspaceUsageResponse = z.strictObject({
  total: z.strictObject(UsageSum),
  agents: z.array(z.strictObject({ agentId: AgentId, agentName: z.string(), ...UsageSum })),
  people: z.array(z.strictObject({ userId: UserId, name: z.string(), ...UsageSum })),
  /** `YYYY-MM-DD` in the query's time zone, oldest first; a day without runs is left out. */
  days: z.array(z.strictObject({ day: z.iso.date(), ...UsageSum })),
});
export type WorkspaceUsageResponse = z.infer<typeof WorkspaceUsageResponse>;
