import { cn } from "@/lib/utils.ts";
import { AgentBadge } from "./agent-badge.tsx";
import { Avatar } from "./avatar.tsx";

type Props = {
  /** Figma: Kind=Person|Agent. An agent shows the Agent badge beside its name (#17). */
  kind: "person" | "agent";
  /** Active: the row the arrows are on in the mention list, Enter or Tab chooses it. */
  state: "default" | "active";
  name: string;
  agentId?: string | undefined;
  /** The secondary line: the email for a person, their role in a Room, or what an agent does. */
  detail?: string;
};

/**
 * pen.dev: Agents / Mention option (Kind=Agent|Person, State=Default|Active, #17). One row: avatar, name and a
 * secondary line.
 */
export function MentionOption({ agentId, kind, state, name, detail }: Props) {
  return (
    <span
      data-state={state}
      className={cn(
        "flex h-13 min-w-0 flex-1 items-center gap-3 px-3 py-2",
        state === "active" && "rounded-md bg-muted",
      )}
    >
      <Avatar kind={kind} agentId={agentId} name={name} />
      <span className="flex min-w-0 flex-col">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="truncate text-sm leading-normal font-medium">{name}</span>
          {kind === "agent" && <AgentBadge />}
        </span>
        {detail && <span className="truncate text-xs leading-normal text-muted-foreground">{detail}</span>}
      </span>
    </span>
  );
}
