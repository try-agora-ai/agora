import type { AgentTool } from "../../ports/agent-runtime.ts";
import { AGORA_HELP, BUILD_AGENTS_AND_SKILLS } from "../library/index.ts";
import { type AgoraHelpPages, agoraHelpTool } from "./agora-help.ts";

/** ADR-0083, #848: one registry equips Metis in the personal chat and editors with Agora-owned Skills. */
export const METIS_PLATFORM_SKILLS = [
  { skill: AGORA_HELP, tools: (pages: AgoraHelpPages): AgentTool[] => [agoraHelpTool(pages)] },
  // #914: drafting instructions only; #932 registers the proposal tool with its visible approval card.
  { skill: BUILD_AGENTS_AND_SKILLS, tools: (): AgentTool[] => [] },
];
