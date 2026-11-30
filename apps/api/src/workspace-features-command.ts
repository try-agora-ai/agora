import { fromPublicId } from "@agora/contracts";
import {
  type Deps,
  disableWorkspaceFeature,
  enableWorkspaceFeature,
  findWorkspaceFeatures,
  isWorkspaceFeature,
} from "@agora/domain";

// #1159 (ADR-0132): the operator turns a feature of the closed list on and off for one workspace, without a deploy:
// `bun run ops:feature <command>` here, `node dist/workspace-features.mjs <command>` in the API's container.

export const USAGE = [
  "Usage: workspace-features <command>",
  "  on <workspace_…> <feature>    turn <feature> on for the workspace",
  "  off <workspace_…> <feature>   turn <feature> off for the workspace",
  "  list <workspace_…>            the features turned on for the workspace",
  "Features: subscription_models, operation_search",
].join("\n");

type CommandDeps = Pick<Deps, "db" | "clock" | "logger">;

/** Runs one command and says what to print and whether it worked; nothing is printed here. */
export async function runWorkspaceFeaturesCommand(
  deps: CommandDeps,
  args: string[],
): Promise<{ ok: boolean; output: string }> {
  const [command, publicId = "", feature = "", ...rest] = args;
  const workspaceId = fromPublicId("workspace", publicId);
  if (!workspaceId || rest.length > 0) return { ok: false, output: USAGE };
  const scope = { workspaceId };
  switch (command) {
    case "on": {
      if (!isWorkspaceFeature(feature)) return { ok: false, output: USAGE };
      const enabled = await enableWorkspaceFeature(deps, scope, feature);
      if (!enabled.ok) return { ok: false, output: `no workspace ${publicId}` };
      const verb = enabled.value.changed ? "on for" : "was already on for";
      return { ok: true, output: `${feature} ${verb} ${publicId}` };
    }
    case "off": {
      if (!isWorkspaceFeature(feature)) return { ok: false, output: USAGE };
      const disabled = await disableWorkspaceFeature(deps, scope, feature);
      if (!disabled.ok) return { ok: false, output: `no workspace ${publicId}` };
      const verb = disabled.value.changed ? "off for" : "was already off for";
      return { ok: true, output: `${feature} ${verb} ${publicId}` };
    }
    case "list": {
      if (feature !== "") return { ok: false, output: USAGE };
      const facts = await findWorkspaceFeatures(deps, scope);
      if (!facts) return { ok: false, output: `no workspace ${publicId}` };
      return { ok: true, output: facts.enabledFeatures.join("\n") };
    }
    default:
      return { ok: false, output: USAGE };
  }
}
