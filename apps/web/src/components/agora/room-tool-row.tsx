import type { RoomToolListResponse } from "@agora/contracts";
import { cn } from "@/lib/utils.ts";

type Tool = RoomToolListResponse["tools"][number];

/** Why the Room filters a Tool, in the words of the approved screen (#419); never the name of the Collection (#422). */
const REASONS: Record<NonNullable<Tool["filtered"]>, (name: string) => string> = {
  needs_reconnecting: (name) => `${name} needs reconnecting.`,
  // The reader may lack access to that Collection, so its name stays out.
  audience_not_in_room: (name) => `${name} serves a Collection none of its agents here knows.`,
};

/**
 * agora-design-system, RoomSettings (#419): a Tool of the Room's agents in the Tools section, read only (#422): the
 * agents that have it, how many of its operations read and need approval, and, dimmed, why the Room filters it.
 */
export function RoomToolRow({ tool }: { tool: Tool }) {
  return (
    <li aria-label={tool.name} className="flex flex-col gap-1 rounded-lg border border-border p-3">
      <div className={cn("flex flex-col gap-1", tool.filtered !== null && "opacity-50")}>
        <span className="text-sm leading-normal font-medium">{tool.name}</span>
        <span className="text-xs leading-normal text-muted-foreground">
          {tool.agents.map((agent) => agent.name).join(", ")}
        </span>
        <span className="flex gap-3 text-xs leading-normal text-muted-foreground">
          <span>{tool.read} Read</span>
          <span>{tool.needsApproval} Needs approval</span>
        </span>
      </div>
      {tool.filtered !== null && <p className="text-muted-foreground">{REASONS[tool.filtered](tool.name)}</p>}
    </li>
  );
}
