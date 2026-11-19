import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok } from "../../platform/result.ts";
import { holdWorkspace } from "../identity/index.ts";
import { ensureMetisRecord, findModelChoice } from "./agents.repo.ts";
import { allowedModelsOf, chosenDefaultOf, listSupportedModels } from "./models.ts";

/** ADR-0083/0086: the personal assistant configuration is maintained in code. */
const INSTRUCTIONS = `You are Metis, Agora's personal assistant. Help the person with their day-to-day work in this private conversation.
Act only with the permissions of the person asking. Never claim to access data or tools that were not provided.
You suggest and explain; you never save configuration, publish in a Room, install tools, connect accounts or grant access.
Answer in the person's language. For questions about Agora, follow your Agora help Skill and read the usage guide.`;

/** Model discovery stays outside the transaction; the pinned configuration is synchronized before a new run. */
export async function ensureMetis(deps: Pick<Deps, "db" | "clock" | "modelProviders">, auth: AuthContext) {
  const catalog = await listSupportedModels(deps, auth);
  const now = deps.clock.now();
  return deps.db.transaction(async (tx) => {
    // ADR-0026: read the model choice under the workspace hold, before locking the agent.
    await holdWorkspace(tx, auth);
    const choice = await findModelChoice(tx, auth);
    // #1155 left Metis's model out of scope: the Owner's choice, else the first model on, not the workspace's default.
    const model = chosenDefaultOf(catalog, choice) ?? allowedModelsOf(catalog, choice).models[0]?.id;
    if (model === undefined) return err({ code: "agent_assist_unavailable" as const });
    const identity = await ensureMetisRecord(tx, auth, {
      agentId: uuidv7(now),
      versionId: uuidv7(now),
      now,
      fields: {
        name: "Metis",
        description: "Your personal assistant in Agora.",
        instructions: INSTRUCTIONS,
        model,
      },
    });
    return ok(identity);
  });
}
