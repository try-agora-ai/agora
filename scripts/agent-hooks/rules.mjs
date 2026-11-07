import { resolve } from "node:path";
import { checkDeploy } from "./rules-deploy.mjs";
import { checkGh, checkHttpClient, checkInlineCode, checkPublish } from "./rules-gh.mjs";
import { checkGit } from "./rules-git.mjs";
import { expandHome } from "./rules-shared.mjs";
import { checkProtectedWrites } from "./rules-write.mjs";
import { commandsIn } from "./shell.mjs";

// ADR-0087: the gates of epic #816. Each refusal says why and what to do instead, because the reader is an agent that
// will otherwise look for a way around.

/** The first refusal for a shell command line, or null when every command in it may run. */
export function evaluateCommand(line, ctx) {
  let cwd = ctx.cwd;
  for (const command of commandsIn(line)) {
    const { words } = command;
    const into = words[0]?.value === "cd" && words[1] ? expandHome(words[1].value, ctx.env) : undefined;
    if (into !== undefined && !into.includes("$")) cwd = resolve(cwd, into);
    const block =
      checkGit(command, cwd, ctx) ??
      checkGh(command, cwd, ctx) ??
      checkPublish(command) ??
      checkHttpClient(command) ??
      checkInlineCode(command) ??
      checkDeploy(command) ??
      checkProtectedWrites(command, cwd, ctx);
    if (block) return block;
  }
  return null;
}
