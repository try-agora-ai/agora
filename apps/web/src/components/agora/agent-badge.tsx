import { Badge as BadgePrimitive } from "@/components/ui/badge";
import { Badge } from "./badge.tsx";

/**
 * pen.dev: Agents / Agent badge (Kind=Agent|Archived, #17). The small "Agent" mark that goes beside an agent's name
 * wherever it shows (#16), people get none; and "Archived" beside an agent archived in Library. #482: the "Agent" mark
 * is the one of an agent's reply (`Badge` Variant=Agent), the same everywhere.
 */
export function AgentBadge({ kind = "agent" }: { kind?: "agent" | "archived" }) {
  if (kind === "agent") return <Badge variant="agent">Agent</Badge>;
  return (
    <BadgePrimitive variant="outline" className="h-4.5 rounded-md px-1.5 text-11 leading-4 font-medium">
      Archived
    </BadgePrimitive>
  );
}
