import { AgentBadge } from "./agent-badge.tsx";
import { PersonAvatar } from "./person-avatar.tsx";

type Props = {
  /** Figma: Kind=Person|Agent. An agent shows the Agent badge beside its name (#17). */
  kind: "person" | "agent";
  name: string;
  /** The secondary line: the email for a person, their role in a Room, or what an agent does. */
  detail?: string;
};

/** Figma: Agents / Mention option (Kind=Person|Agent, State=Default). One row: avatar, name and a secondary line. */
export function MentionOption({ kind, name, detail }: Props) {
  return (
    <span className="flex h-13 min-w-0 flex-1 items-center gap-3 px-3 py-2">
      <PersonAvatar name={name} />
      <span className="flex min-w-0 flex-col">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="truncate text-sm leading-[21px] font-medium">{name}</span>
          {kind === "agent" && <AgentBadge />}
        </span>
        {detail && <span className="truncate text-xs leading-[18px] text-muted-foreground">{detail}</span>}
      </span>
    </span>
  );
}
