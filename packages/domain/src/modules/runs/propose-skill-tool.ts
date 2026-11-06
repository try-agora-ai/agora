import { createHash } from "node:crypto";
import { fromPublicId, toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { nameBasedUuid } from "../../platform/ids.ts";
import type { AgentTool } from "../../ports/agent-runtime.ts";
import { listSkillMetisTools } from "../library/index.ts";
import { proposeCreation } from "./post-run-reply.ts";

/** What the tool needs of the run it serves: the conversation, Metis as the proposal's author, and the run's steps. */
type ProposeSkillInput = { runId: string; permissionsVersion: number; step: () => boolean };

const stringField = (description: string) => ({ type: "string", description });

/**
 * #848, the ADR that amends ADR-0083: Metis proposes a Skill in the conversation of the person it answers, offered only
 * to who may create one, with their Tools as its list. It writes the proposal and nothing else: only the person's click
 * on the card creates. The arguments and what the model reads back hold no id of another workspace.
 */
export async function proposeSkillTools(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger">,
  auth: AuthContext,
  input: ProposeSkillInput,
): Promise<AgentTool[]> {
  const tools = await listSkillMetisTools(deps, auth);
  if (!tools) return [];
  const list = tools.map((tool) => ({ id: toPublicId("tool", tool.id), name: tool.name }));
  return [
    {
      name: "propose_skill",
      description: `Shows the person a whole Skill on a card, with Create, Edit and Decline. It creates nothing. The Tools you may choose, by id: ${JSON.stringify(list)}.`,
      inputSchema: {
        type: "object",
        properties: {
          name: stringField("At most 60 characters, with no line break."),
          description: stringField("What it helps with, at most 180 characters. May be empty."),
          whenToUse: stringField("When an agent follows it, at most 2,000 characters."),
          instructions: stringField("The steps, the output and the limits, at most 20,000 characters."),
          toolIds: {
            type: "array",
            items: { type: "string" },
            description: "The ids of the Tools it needs, from the list. May be empty.",
          },
        },
        required: ["name", "description", "whenToUse", "instructions", "toolIds"],
      },
      async execute(args: Record<string, unknown>) {
        if (!input.step()) return { content: "The run reached its step limit.", resultCount: 0 };
        const asked = Array.isArray(args.toolIds) ? args.toolIds : [];
        const toolIds = asked.map((id: unknown) => (typeof id === "string" ? (fromPublicId("tool", id) ?? id) : ""));
        // The same configuration in the same run is the same proposal: a repeated step finds it.
        const said = createHash("sha256").update(JSON.stringify(args)).digest("hex");
        const made = await proposeCreation(deps, auth, {
          runId: input.runId,
          permissionsVersion: input.permissionsVersion,
          eventId: nameBasedUuid(`creation.proposed:${input.runId}:${said}`),
          draft: { ...args, kind: "skill", toolIds },
        });
        if (made.ok) {
          const left =
            made.value.dropped === 0 ? "" : ` ${made.value.dropped} Tool ids were not in your list and were left out.`;
          return {
            content: `The person now sees the proposal and decides on it. Nothing was created.${left}`,
            resultCount: 1,
          };
        }
        return {
          content:
            made.error.code === "permissions_changed"
              ? "Nothing was proposed: permissions changed. Generate a new proposal from the current permissions."
              : made.error.code === "invalid_proposal"
                ? `Nothing was proposed. Fix these fields and call again: ${made.error.fields.join(", ")}.`
                : "Nothing was proposed: this person may not create Skills here.",
          resultCount: 0,
        };
      },
    },
  ];
}
