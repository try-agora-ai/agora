import type { Problem, ProblemCode } from "@agora/contracts";
import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { AppEnv } from "./factory.ts";

export type ProblemInput<S extends ContentfulStatusCode> = {
  status: S;
  code: ProblemCode;
  title: string;
  detail?: string;
  /** Only with `mention_not_available` (#17) and `agent_queue_full` (#383): which mention, with its public id. */
  mention?: { type: "agent" | "user"; id: string };
  /**
   * Only with `collection_in_use` (#248): how many Rooms the Collection is linked to; and with `source_in_use` (#316):
   * how many Rooms use a Collection the Connection or the file feeds.
   */
  roomCount?: number;
  /** Only with `agent_queue_full` (#392): the configured waiting-request cap. */
  queueLimit?: number;
  /** Only with `source_in_use` (#316): how many of those Collections are linked to a Room. */
  collectionCount?: number;
  /** #754: extension members the caller already shaped, as `agentCount` of `collection_in_use`. */
  extensions?: Pick<Problem, "agentCount" | "hiddenCollectionCount" | "similar">;
  /** Only with `members_without_access` (#301): who lacks access, with their public ids. */
  userIds?: string[];
  /** Only with `missing_access` (#303): the Collections the person lacks, with their public ids. */
  collections?: Array<{ collectionId: string; name: string }>;
};

/** The only way to answer an error: RFC 9457, with a `code` from the closed list in `@agora/contracts`. */
export function problem<S extends ContentfulStatusCode, E extends AppEnv>(c: Context<E>, input: ProblemInput<S>) {
  const body: Problem = {
    type: "about:blank",
    title: input.title,
    status: input.status,
    code: input.code,
    ...(input.detail === undefined ? {} : { detail: input.detail }),
    ...(input.mention === undefined ? {} : { mention: input.mention }),
    ...(input.queueLimit === undefined ? {} : { queueLimit: input.queueLimit }),
    ...(input.roomCount === undefined ? {} : { roomCount: input.roomCount }),
    ...(input.collectionCount === undefined ? {} : { collectionCount: input.collectionCount }),
    ...input.extensions,
    ...(input.userIds === undefined ? {} : { userIds: input.userIds }),
    ...(input.collections === undefined ? {} : { collections: input.collections }),
    requestId: c.get("requestId"),
  };
  return c.json(body, input.status, { "content-type": "application/problem+json" });
}

export function clientErrorProblem(status: ContentfulStatusCode): ProblemInput<ContentfulStatusCode> {
  switch (status) {
    case 400:
      return { status, code: "validation_failed", title: "Invalid request" };
    case 401:
      return { status, code: "unauthorized", title: "Unauthorized" };
    case 404:
      return { status, code: "not_found", title: "Not found" };
    case 413:
      return { status, code: "payload_too_large", title: "Payload too large" };
    default:
      return { status, code: "bad_request", title: "Bad request" };
  }
}
