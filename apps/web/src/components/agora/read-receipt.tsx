import { CheckCheck } from "lucide-react";

/**
 * ADR-0122: under a message an agent's run read while it worked (a steer), subtle as the queued label: "Read by
 * Atlas". From the Room's `run.messages_read`, so everyone in the Room sees it, once per agent.
 */
export function ReadReceipt({ agents }: { agents: string[] }) {
  if (agents.length === 0) return null;
  return (
    <p className="flex flex-wrap items-center gap-x-1.5 text-xs leading-normal text-muted-foreground">
      <CheckCheck aria-hidden="true" className="size-3" />
      <span>Read by {agents.join(", ")}</span>
    </p>
  );
}
