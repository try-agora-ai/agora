import { z } from "zod";
import { AgentId, UserId } from "./ids.ts";

// #949: Manage → Usage, what the workspace's runs of a month cost (ADR-0038's estimate), read only.

/** An IANA time zone the runtime knows ("America/Sao_Paulo"); any other would reach the database and answer 500. */
const TimeZone = z.string().refine(
  (name) => {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: name });
    } catch {
      return false;
    }
    return true;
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

// #1340: Manage → Usage in credits, from the usage events (ADR-0148) and what each one cost in credits (ADR-0151).

const CreditSum = {
  /** The uses (today, calls to the model) of the period. */
  count: z.number().int().nonnegative(),
  /** What they cost in millicredits, refunds taken out (1 credit = 1,000, ADR-0146). */
  millicredits: z.number().int().nonnegative(),
};

/**
 * Response of `GET /usage/credits` (the query of `GET /usage`): the period's total, each day with use, the five agents
 * and people that spent the most and each source of use. What it cost in dollars, and the profile of each model, only
 * for whoever sees billing (an Owner); a Manager sees credits, never money.
 */
export const CreditUsageResponse = z.strictObject({
  total: z.strictObject(CreditSum),
  /**
   * #1348 (ADR-0156): the part of `total` estimated from the Runs from before the usage events, by what each Run spent;
   * `count` is those Runs, one use each. Zero when every use of the period was recorded call by call.
   */
  estimated: z.strictObject(CreditSum),
  /** `YYYY-MM-DD` in the query's time zone, oldest first; a day without use is left out. */
  days: z.array(z.strictObject({ day: z.iso.date(), ...CreditSum })),
  agents: z.array(z.strictObject({ agentId: AgentId, agentName: z.string(), ...CreditSum })),
  people: z.array(z.strictObject({ userId: UserId, name: z.string(), ...CreditSum })),
  /** `run` today; the uses outside a Run (#1338, #1339) come with their own sources. */
  sources: z.array(z.strictObject({ source: z.string(), ...CreditSum })),
  /** The provider's cost of the period's uses, by Agora's price table (ADR-0145). Only for an Owner. */
  costMicroUsd: z.number().int().nonnegative().optional(),
  /** The "typical Run" by model (ADR-0148): Runs, calls and each call's average of tokens. Only for an Owner. */
  models: z
    .array(
      z.strictObject({
        model: z.string(),
        runs: z.number().int().nonnegative(),
        calls: z.number().int().nonnegative(),
        unknownCalls: z.number().int().nonnegative(),
        avgInputTokens: z.number().int().nonnegative(),
        avgCacheReadTokens: z.number().int().nonnegative(),
        avgCacheWriteTokens: z.number().int().nonnegative(),
        avgOutputTokens: z.number().int().nonnegative(),
        avgReasoningTokens: z.number().int().nonnegative(),
      }),
    )
    .optional(),
});
export type CreditUsageResponse = z.infer<typeof CreditUsageResponse>;
