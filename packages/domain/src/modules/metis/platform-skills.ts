import type { AgentTool } from "../../ports/agent-runtime.ts";
import { AGORA_HELP, BUILD_AGENTS_AND_SKILLS } from "../library/index.ts";
import { type AgoraHelpPages, agoraHelpTool } from "./agora-help.ts";

/** ADR-0083, #848: one registry equips Metis in the personal chat and editors with Agora-owned Skills. */
export const METIS_PLATFORM_SKILLS = [
  { skill: AGORA_HELP, tools: (pages: AgoraHelpPages): AgentTool[] => [agoraHelpTool(pages)] },
  // #848: its tool acts for the person who asks, so `proposeSkillTools` builds it for the run.
  { skill: BUILD_AGENTS_AND_SKILLS, tools: (): AgentTool[] => [] },
];
