import type { AgentResponse } from "@agora/contracts";
import { XIcon } from "lucide-react";
import { Dialog as DialogPrimitive } from "radix-ui";
import { Button } from "@/components/ui/button";
import { DialogOverlay, DialogPortal } from "@/components/ui/dialog";
import { Separator } from "@/components/ui/separator";
import { Sheet, SheetClose, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { AgentBadge } from "./agent-badge.tsx";
import { Badge } from "./badge.tsx";
import { PersonAvatar } from "./person-avatar.tsx";

type Props = {
  /** The agent whose profile is open; `null` closes it. */
  agent: AgentResponse | null;
  onClose: () => void;
  onEdit: (agent: AgentResponse) => void;
  onArchive: (agent: AgentResponse) => void;
  onRestore: (agent: AgentResponse) => void;
};

const nameOf = (author: AgentResponse["createdBy"]) => author.name ?? "A former member";

/**
 * pen.dev: Agents / Agent profile (Kind=Workspace|Archived, #178), in a Sheet from the right, 400 wide (docs/DESIGN.md:
 * the agent's details are a Sheet). What the agent is, its model and version, who made it and who changed it last, and
 * the actions at the foot for a person who may manage it: Archive and Edit, or Restore once archived. Built from the
 * Sheet's parts because its overlay takes no class, and the design's backdrop is color/foreground at 50%, as in
 * DialogSurface.
 */
export function AgentProfile({ agent, onClose, onEdit, onArchive, onRestore }: Props) {
  return (
    <Sheet open={agent !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogPortal>
        <DialogOverlay className="bg-foreground/50 supports-backdrop-filter:backdrop-blur-none" />
        <DialogPrimitive.Content
          data-slot="sheet-content"
          className="fixed inset-y-0 right-0 z-50 flex h-full w-full flex-col gap-6 border-l bg-background p-6 text-sm outline-none duration-200 data-open:animate-in data-open:slide-in-from-right-10 data-closed:animate-out data-closed:slide-out-to-right-10 sm:max-w-100"
        >
          {agent !== null && (
            <>
              <div className="flex gap-3">
                <PersonAvatar name={agent.name} />
                <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                  <div className="flex items-center gap-2">
                    <SheetTitle className="truncate text-lg leading-6 font-semibold">{agent.name}</SheetTitle>
                    <AgentBadge />
                    {agent.archived && <Badge variant="outline">Archived</Badge>}
                  </div>
                  <SheetDescription className="text-sm leading-[21px]">
                    {agent.description === "" ? "No description." : agent.description}
                  </SheetDescription>
                </div>
                <SheetClose asChild>
                  <Button variant="ghost" size="icon-sm" className="text-foreground hover:text-foreground">
                    <XIcon />
                    <span className="sr-only">Close</span>
                  </Button>
                </SheetClose>
              </div>
              <dl className="grid grid-cols-[120px_1fr] gap-x-6 gap-y-3 text-sm leading-[21px]">
                <dt className="text-muted-foreground">Model</dt>
                <dd>{agent.model.name}</dd>
                <dt className="text-muted-foreground">Current version</dt>
                <dd>{`Version ${agent.version}`}</dd>
                <dt className="text-muted-foreground">Created by</dt>
                <dd>{nameOf(agent.createdBy)}</dd>
                <dt className="text-muted-foreground">Last edited by</dt>
                <dd>{nameOf(agent.editedBy)}</dd>
              </dl>
              {agent.canManage && (
                <div className="mt-auto flex flex-col gap-4">
                  <Separator />
                  <div className="flex justify-end gap-2">
                    {agent.archived ? (
                      <Button onClick={() => onRestore(agent)}>Restore</Button>
                    ) : (
                      <>
                        <Button variant="outline" onClick={() => onArchive(agent)}>
                          Archive
                        </Button>
                        <Button onClick={() => onEdit(agent)}>Edit</Button>
                      </>
                    )}
                  </div>
                </div>
              )}
            </>
          )}
        </DialogPrimitive.Content>
      </DialogPortal>
    </Sheet>
  );
}
