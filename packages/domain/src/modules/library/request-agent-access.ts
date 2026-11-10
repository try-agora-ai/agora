import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findAgentSummaries } from "../agents/index.ts";
import { findActiveRole, findPeopleNames, listOwners, sendEmail } from "../identity/index.ts";
import { canSeeCollection } from "../policy/index.ts";
import { holdAccessRequest, holdOpenAccessRequests, insertAccessRequest } from "../rooms/index.ts";
import { type AccessRequestLimited, limitAccessRequests } from "./access-request-limit.ts";
import { holdGrantedCollectionIds } from "./grants.repo.ts";
import { holdCollectionStates, listAgentCurrentCollectionIds } from "./library.repo.ts";

type RequestAgentAccessError =
  | { code: "agent_not_found" }
  | { code: "nothing_to_request" }
  | { code: "event_id_conflict" }
  | AccessRequestLimited;

/** What the email to the Owners says: names of the person, the agent and the Collections, which every Owner reads. */
type Request = {
  personName: string | undefined;
  agentName: string;
  collections: Array<{ collectionId: string; name: string }>;
};

/** A resend answers as the request did; a new request goes on to the Owners' email. */
type Decided = { requested: number; resent: true } | { requested: number; request: Request | undefined };

/**
 * #756 (ADR-0082): a person asks the Owners, for themself, for the access to the Collections of an agent's current
 * version they do not read, so the agent can join a Room they are in, or they can use it. Whoever sees the agent may
 * ask (any active person of its workspace); anyone else, and an agent of another workspace, get `agent_not_found`.
 * Each Owner gets an email naming the person, the agent and each Collection with the link to its Access; the person
 * learns only how many were asked for, since they do not read them. The request is written to the log of audit, one
 * `access.requested` per Collection, with the agent and without a Room. A resend of the same `eventId`, even at once,
 * emails nobody again: it finds the request under the lock of the `eventId` in the workspace; the `eventId` of another
 * request, of a Room's entry or of another agent or person, is a conflict. #968: the email names only the Collections
 * no open request asked for the person yet, and none goes when there are none; past `limitAccessRequests`, the person
 * gets `rate_limited`.
 */
export async function requestAgentAccess(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger" | "mailer" | "webOrigin">,
  auth: AuthContext,
  input: { agentId: string; eventId: string },
): Promise<Result<{ requested: number; resent: boolean }, RequestAgentAccessError>> {
  const limited = await limitAccessRequests(deps, auth);
  if (limited) {
    deps.logger.info("agent access request refused", { ...logFields(auth, input), reason: limited.code });
    return err(limited);
  }
  const now = deps.clock.now();
  const decided = await deps.db.transaction(async (tx): Promise<Result<Decided, RequestAgentAccessError>> => {
    const role = await findActiveRole(tx, auth, auth.userId);
    const agent = (await findAgentSummaries(tx, auth, [input.agentId])).get(input.agentId);
    if (!role || agent?.origin !== "workspace") return err({ code: "agent_not_found" });
    // ADR-0053: an `eventId` is unique in the workspace; two sends of it take turns, and the second finds the first.
    const stored = await holdAccessRequest(tx, auth, input.eventId);
    // The entries of one eventId are one request's: the first says whose and of what.
    const [previous] = stored;
    if (previous) {
      // #968: an admin's request for a member names the agent too; it is the admin's, never the member's own. A
      // request of the person's own is never of a Room: an admin who asks reads the agent, so lacks nothing.
      if (
        previous.agentId !== input.agentId ||
        previous.subjectId !== auth.userId ||
        previous.actorId !== auth.userId
      ) {
        return err({ code: "event_id_conflict" });
      }
      return ok({ requested: stored.length, resent: true });
    }
    // ADR-0026: the Collections' rows, by id, before the grants to them.
    const states = await holdCollectionStates(tx, auth, await listAgentCurrentCollectionIds(tx, auth, input.agentId));
    const granted = new Set(await holdGrantedCollectionIds(tx, auth, auth.userId));
    // A Collection an agent knows is never removed (#754): every one of them is active.
    const missing = states.filter(
      (state) => !canSeeCollection({ role }, { hasActiveGrant: granted.has(state.id), audience: state.audience }),
    );
    if (missing.length === 0) return err({ code: "nothing_to_request" });
    // #968, #1019: the Owners hear once until the request is answered or expires; this one is written anyway.
    const open = await holdOpenAccessRequests(
      tx,
      auth,
      auth.userId,
      missing.map((state) => state.id),
      now,
    );
    await insertAccessRequest(tx, auth, {
      eventId: input.eventId,
      agentId: input.agentId,
      subjectId: auth.userId,
      collectionIds: missing.map((state) => state.id),
      ids: missing.map(() => uuidv7(now)),
      createdAt: now,
    });
    const news = missing.filter((state) => !open.has(state.id));
    if (news.length === 0) return ok({ requested: missing.length, request: undefined });
    const names = await findPeopleNames(tx, auth, [auth.userId]);
    return ok({
      requested: missing.length,
      request: {
        personName: names.get(auth.userId),
        agentName: agent.name,
        collections: news.map((state) => ({ collectionId: state.id, name: state.name })),
      },
    });
  });
  if (!decided.ok) {
    deps.logger.info("agent access request refused", { ...logFields(auth, input), reason: decided.error.code });
    return decided;
  }
  if ("resent" in decided.value) return ok(decided.value);
  const { requested, request } = decided.value;
  if (!request) return ok({ requested, resent: false });

  // After the commit (no I/O in the transaction): the request stays written when an email fails.
  const owners = await listOwners(deps.db, auth);
  let sent = 0;
  for (const owner of owners) if (await sendEmail(deps, agentAccessEmail(deps, owner.email, request))) sent += 1;
  // Ids and counts only (ADR-0014).
  deps.logger.info("agent access requested", {
    ...logFields(auth, input),
    collectionCount: requested,
    ownerCount: owners.length,
    emailsSent: sent,
  });
  return ok({ requested, resent: false });
}

const logFields = (auth: AuthContext, input: { agentId: string }) => ({
  agentId: toPublicId("agent", input.agentId),
  actorId: toPublicId("user", auth.userId),
  workspaceId: toPublicId("workspace", auth.workspaceId),
});

function agentAccessEmail(deps: Pick<Deps, "webOrigin">, to: string, request: Request) {
  const { personName, agentName, collections } = request;
  return {
    kind: "access_request" as const,
    to,
    subject: `${personName} asks you for access to what ${agentName} knows`,
    text: [
      `${personName} wants to use the agent ${agentName} on Ágora, and can't read all it knows.`,
      `${personName} needs access to:`,
      "",
      ...collections.map(
        (collection) =>
          `- ${collection.name}: ${deps.webOrigin}/library/collections/${toPublicId("collection", collection.collectionId)}`,
      ),
      "",
      "Open each Collection and give access in Access.",
    ].join("\n"),
  };
}
