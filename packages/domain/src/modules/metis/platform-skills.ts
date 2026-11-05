import type { AgentTool } from "../../ports/agent-runtime.ts";
import { AGORA_HELP } from "../library/index.ts";
import { type AgoraHelpPages, agoraHelpTool } from "./agora-help.ts";

/** ADR-0083, #848: one registry equips Metis in the personal chat and editors with Agora-owned Skills. */
export const METIS_PLATFORM_SKILLS = [
  { skill: AGORA_HELP, tools: (pages: AgoraHelpPages): AgentTool[] => [agoraHelpTool(pages)] },
];
