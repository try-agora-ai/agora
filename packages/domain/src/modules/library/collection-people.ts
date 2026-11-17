import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok } from "../../platform/result.ts";
import { findAgentCreationOfPeople, listMemberRecords, toMemberView } from "../identity/index.ts";
import { canMaintainCollection } from "../policy/index.ts";
import { findVisibleCollection } from "./collection-access.ts";
import { listAgentGroupMembers } from "./governance.repo.ts";

/** ADR-0101: candidates for this Collection's Access, without invites or membership administration. */
export async function listCollectionPeople(deps: Pick<Deps, "db">, auth: AuthContext, collectionId: string) {
  const visible = await findVisibleCollection(deps.db, auth, collectionId);
  if (!visible) return err({ code: "collection_not_found" as const });
  if (!canMaintainCollection({ role: visible.role }, { isMaintainer: visible.isMaintainer }))
    return err({ code: "forbidden" as const });
  const [people, rule] = await Promise.all([
    listMemberRecords(deps.db, auth),
    findAgentCreationOfPeople({ db: deps.db, agentGroupMembers: listAgentGroupMembers }, auth),
  ]);
  return ok(people.map(toMemberView(rule)));
}
