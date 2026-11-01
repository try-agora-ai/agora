import type { AgentTool } from "../../ports/agent-runtime.ts";

// #766, ADR-0083: the tool of the "Agora help" Skill, which reads Agora's usage guide and nothing else. Its pages come
// from whoever builds it (the Run Worker reads them from its own `help/` folder, from disk, without the network); it
// holds no deps, so it cannot reach a Collection, a Room or anything else of a workspace.

/** The guide's pages by name ("knowledge" for `knowledge.md`); "README" is its start. */
export type AgoraHelpPages = ReadonlyMap<string, string>;

export const AGORA_HELP_TOOL = "read_agora_help";

/** The page the guide starts with: what Agora is and the list of the other pages. */
const START = "README";

/**
 * Reads a page of the guide: without a page, its start and the names of the others; a name that is not one says so,
 * with the names, and gives nothing of the guide.
 */
export function agoraHelpTool(pages: AgoraHelpPages): AgentTool {
  const names = [...pages.keys()].filter((name) => name !== START).sort();
  const list = `The pages of the guide: ${names.join(", ")}.`;
  return {
    name: AGORA_HELP_TOOL,
    description:
      "Reads a page of Agora's usage guide, which describes what Agora does today with the names on screen. Without a page, gives the guide's start and the names of its pages.",
    parameters: { page: { description: `The page's name: ${names.join(", ")}.`, optional: true } },
    async execute(args: Record<string, string>) {
      const name = args.page?.trim() || START;
      const page = pages.get(name);
      if (page === undefined) return { content: `There is no page named "${name}". ${list}`, resultCount: 0 };
      return { content: name === START ? `${page}\n\n${list}` : page, resultCount: 1 };
    },
  };
}
