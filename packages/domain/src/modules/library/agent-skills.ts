import type { AgentSkills } from "../agents/index.ts";
import { findSkillRecords, insertVersionSkills, listVersionSkillIds } from "./skills.repo.ts";

/** #644: the Skills of the agent versions, as the agents' use cases take them (`AgentSkills`). */
export const agentSkills: AgentSkills = {
  skillNames: async (db, auth, skillIds) =>
    new Map(
      (await findSkillRecords(db, auth, skillIds)).map((record) => [
        record.id,
        { name: record.name, archived: record.status === "archived" },
      ]),
    ),
  versionSkillIds: listVersionSkillIds,
  giveVersionSkills: insertVersionSkills,
};
