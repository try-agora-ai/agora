import { BotOff, Ellipsis, Info, type LucideIcon } from "lucide-react";
import { Fragment, type ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { AgentBadge } from "./agent-badge.tsx";
import { Avatar } from "./avatar.tsx";

type Props = {
  name: string;
  agentId?: string | undefined;
  /** Archived in the catalog: it stays in the Room and cannot be mentioned until restored (#17). */
  archived: boolean;
  /** Only who the API lets manage the Room's agents removes one; without it, there is no Remove from Room. */
  canRemove: boolean;
  /** The removal is on its way: Remove from Room waits for it. */
  busy: boolean;
  onRemove: () => void;
  /** "About", which opens the agent in Library; without it, the row has no About. */
  onAbout?: () => void;
  suspended?: boolean;
  children?: ReactNode;
};

/**
 * agora-design-system, RoomAgents (#419): an agent in Room settings, with the Agent badge, or Archived for one
 * archived in Library. #887: like a row of People, what the viewer may do sits in the menu at the row's end.
 */
export function AgentRow({ agentId, name, archived, canRemove, busy, onRemove, onAbout, suspended, children }: Props) {
  const items: { label: string; icon: LucideIcon; destructive: boolean; onSelect: () => void }[] = [];
  if (onAbout) items.push({ label: `About ${name}`, icon: Info, destructive: false, onSelect: onAbout });
  if (canRemove) items.push({ label: "Remove from Room", icon: BotOff, destructive: true, onSelect: onRemove });
  return (
    <li
      aria-label={name}
      data-suspended={suspended}
      className="flex items-center gap-3 rounded-md px-3 py-2 has-aria-expanded:bg-muted data-[suspended=true]:items-start"
    >
      <Avatar kind="agent" agentId={agentId} name={name} />
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="truncate text-sm leading-normal font-medium">{name}</span>
          {archived ? <AgentBadge kind="archived" /> : <AgentBadge />}
          {suspended && <Badge variant="outline">Unavailable in this Room</Badge>}
        </div>
        {children}
      </div>
      {items.length > 0 && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={`Actions for ${name}`}
              disabled={busy}
              className="text-muted-foreground aria-expanded:bg-secondary"
            >
              <Ellipsis />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-70">
            {items.map(({ label, icon: Icon, destructive, onSelect }, index) => (
              <Fragment key={label}>
                {index > 0 && <DropdownMenuSeparator />}
                <DropdownMenuItem
                  variant={destructive ? "destructive" : "default"}
                  onSelect={onSelect}
                  className="items-start gap-2 p-2"
                >
                  <Icon aria-hidden className="mt-0.5" />
                  <span className="text-13 leading-5 font-medium">{label}</span>
                </DropdownMenuItem>
              </Fragment>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </li>
  );
}
