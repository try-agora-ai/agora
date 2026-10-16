import { Badge } from "@/components/ui/badge";

/** The small "Agent" mark that goes beside an agent's name wherever it shows (#16); people get none. */
export function AgentBadge() {
  return (
    <Badge variant="secondary" className="h-4.5 rounded-md px-1.5 text-[11px] leading-4 font-medium">
      Agent
    </Badge>
  );
}
