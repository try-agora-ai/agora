import { Info } from "lucide-react";
import { Button } from "@/components/ui/button";
import { AgentBadge } from "./agent-badge.tsx";
import { Avatar } from "./avatar.tsx";

type Props = {
  name: string;
  /** Archived in the catalog: it stays in the Room and cannot be mentioned until restored (#17). */
  archived: boolean;
  /** Only who the API lets manage the Room's agents removes one; without it, there is no Remove from Room. */
  canRemove: boolean;
  /** The removal is on its way: Remove from Room waits for it. */
  busy: boolean;
  onRemove: () => void;
  /** "About", which opens the agent in Library; without it, the row has no About. */
  onAbout?: () => void;
};

/**
 * agora-design-system, RoomAgents (#419): an agent in Room settings, with the Agent badge, or Archived for one
 * archived in Library, "About" and, for who may, "Remove from Room" in the row, without a menu (#635).
 */
export function AgentRow({ name, archived, canRemove, busy, onRemove, onAbout }: Props) {
  return (
    <li aria-label={name} className="flex items-center gap-3 rounded-md py-2">
      <Avatar kind="agent" name={name} />
      <span className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
        <span className="truncate text-sm leading-normal font-medium">{name}</span>
        {archived ? <AgentBadge kind="archived" /> : <AgentBadge />}
      </span>
      {onAbout && (
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={`About ${name}`}
          title={`About ${name}`}
          onClick={onAbout}
          className="text-muted-foreground"
        >
          <Info />
        </Button>
      )}
      {canRemove && (
        <Button
          variant="ghost"
          size="sm"
          aria-label={`Remove ${name} from Room`}
          disabled={busy}
          onClick={onRemove}
          className="text-muted-foreground"
        >
          Remove from Room
        </Button>
      )}
    </li>
  );
}
