// The skills installed from third parties with `npx skills add`, as listed in `skills-lock.json`. They are
// third-party text: nobody edits them by hand, and the checks that judge our own text skip them.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const SKILLS_DIR = ".agents/skills";
export const LOCK_FILE = "skills-lock.json";

/** Names of the installed skills; empty when the repository has no lock. */
export function readInstalledSkills(root) {
  const lock = join(root, LOCK_FILE);
  return existsSync(lock) ? Object.keys(JSON.parse(readFileSync(lock, "utf8")).skills ?? {}) : [];
}

/** Whether a repository path belongs to one of the installed skills. */
export const isInstalledSkillFile = (path, installed) =>
  installed.some((skill) => path.startsWith(`${SKILLS_DIR}/${skill}/`));
