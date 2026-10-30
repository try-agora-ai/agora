import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { SupportedModel } from "../../ports/model-provider.ts";

/**
 * The models an agent can use: those of every provider (#16). The one place the catalog learns them, so adding a
 * provider changes nothing here.
 */
export async function listSupportedModels(
  deps: Pick<Deps, "modelProviders">,
  auth?: Pick<AuthContext, "workspaceId">,
): Promise<SupportedModel[]> {
  const lists = await Promise.all(deps.modelProviders.map((provider) => provider.listModels(auth)));
  return lists.flat();
}
