#!/usr/bin/env node
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathsInPatch, protectedReason } from "./protected-paths.mjs";
import { evaluateCommand } from "./rules.mjs";
import { gh, git } from "./run.mjs";
import { stagedSecrets } from "./secrets.mjs";

// ADR-0087: the one guard behind the Claude Code and Codex hooks. Both send the same JSON on stdin and read exit 2 plus
// stderr as a refusal. It must stay startable on any Node the harness has on PATH, hence no `import.meta.main`.

const FILE_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

function evaluate(input) {
  const cwd = input.cwd || process.cwd();
  const toolInput = input.tool_input ?? {};
  const isProtected = (path, options) => protectedReason(path, git, options);
  if (input.tool_name === "Bash") {
    const command = Array.isArray(toolInput.command) ? toolInput.command.join(" ") : String(toolInput.command ?? "");
    return evaluateCommand(command, {
      cwd,
      gh,
      git,
      protectedReason: isProtected,
      stagedSecrets: (directory, options) => stagedSecrets(directory, git, options),
    });
  }
  const paths = FILE_TOOLS.has(input.tool_name)
    ? [toolInput.file_path ?? toolInput.notebook_path].filter(Boolean)
    : input.tool_name === "apply_patch"
      ? pathsInPatch(toolInput.command ?? toolInput.patch ?? "")
      : [];
  for (const path of paths) {
    const block = isProtected(resolve(cwd, path));
    if (block) return block;
  }
  return null;
}

/** One level at a time: a recursive mkdir can spin forever on a path like /proc/nope (review of #817). */
function makeFolders(folder) {
  if (existsSync(folder)) return;
  makeFolders(dirname(folder));
  mkdirSync(folder);
}

/** A bug here must not stop the agent's work, so it lets the command through and leaves a trace of itself. */
function recordInternalError(error) {
  try {
    const home = process.env.XDG_STATE_HOME || join(homedir(), ".local", "state");
    const file = join(home, "agora", "agent-guard-errors.log");
    makeFolders(dirname(file));
    // Only the frames: the message of a parse error can quote the command, which can hold a secret.
    const frames = String(error?.stack ?? "")
      .split("\n")
      .slice(1)
      .join("\n");
    appendFileSync(file, `${new Date().toISOString()} ${error?.name ?? "Error"}\n${frames}\n`);
  } catch (logError) {
    // Still must not stop the agent: stderr with exit 0 is the only place left to say so.
    process.stderr.write(`agent guard: could not record an internal error: ${logError?.code ?? "unknown"}\n`);
  }
}

try {
  const block = evaluate(JSON.parse(readFileSync(0, "utf8")));
  if (block) {
    process.stderr.write(`Blocked by the agent guard: ${block.reason}\nRight way: ${block.fix}\n`);
    process.exitCode = 2;
  }
} catch (error) {
  recordInternalError(error);
}
