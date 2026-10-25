import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { findAgentManager } from "../identity/index.ts";
import { canManageAgents } from "../policy/index.ts";
import { findCollectionNames } from "./library.repo.ts";
import { listToolRecords } from "./tools.repo.ts";

/** A Tool of the workspace as the agent's editor offers it: its name, its server and who it is for. */
type AgentToolChoice = { id: string; name: string; serverUrl: string; audience: { name: string } | null };

/**
 * #390 (P8): the active Tools of the workspace, the oldest first, for whoever creates agents, an Owner or a member
 * allowed to (#10), to pick an agent's Tools. Only what the choice needs: never the token, the account nor the
 * operations, which only an Owner manages (#382).
 */
export async function listAgentToolChoices(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
): Promise<Result<AgentToolChoice[], { code: "forbidden" }>> {
  const person = await findAgentManager(deps.db, auth);
  if (!person || !canManageAgents(person)) return err({ code: "forbidden" });
  const records = await listToolRecords(deps.db, auth);
  const names = await findCollectionNames(
    deps.db,
    auth,
    records.flatMap((each) => (each.audienceCollectionId === null ? [] : [each.audienceCollectionId])),
  );
  return ok(
    records.map((record) => ({
      id: record.id,
      name: record.name,
      serverUrl: record.serverUrl,
      audience: record.audienceCollectionId === null ? null : { name: names.get(record.audienceCollectionId) ?? "" },
    })),
  );
}
