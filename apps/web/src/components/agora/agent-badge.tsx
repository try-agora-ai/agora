import { Badge } from "@/components/ui/badge";

/**
 * pen.dev: Agents / Agent badge (Kind=Agent|Archived, #17). The small "Agent" mark that goes beside an agent's name
 * wherever it shows (#16), people get none; and "Archived" beside an agent archived in Library.
 */
export function AgentBadge({ kind = "agent" }: { kind?: "agent" | "archived" }) {
  return (
    <Badge
      variant={kind === "agent" ? "secondary" : "outline"}
      className="h-4.5 rounded-md px-1.5 text-[11px] leading-4 font-medium"
    >
      {kind === "agent" ? "Agent" : "Archived"}
    </Badge>
  );
}
