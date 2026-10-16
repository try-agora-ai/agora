import type { AgentResponse } from "@agora/contracts";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { AgentBadge } from "./agent-badge.tsx";

type Props = {
  /** The agent whose card is open; `null` closes it. */
  agent: AgentResponse | null;
  onClose: () => void;
};

const nameOf = (author: AgentResponse["createdBy"]) => author.name ?? "A former member";

/**
 * The agent card (#16): name, badge, description, model, current version, who created it and who edited it last.
 * Built from the library's Sheet; the design is pending (founder's decision of 2026-10-15).
 */
export function AgentCard({ agent, onClose }: Props) {
  return (
    <Sheet open={agent !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetContent className="gap-0 p-6">
        {agent !== null && (
          <>
            <SheetHeader className="gap-2 p-0">
              <div className="flex items-center gap-2 pr-8">
                <SheetTitle className="truncate text-lg leading-6 font-semibold">{agent.name}</SheetTitle>
                <AgentBadge />
              </div>
              <SheetDescription className="text-sm leading-[21px]">
                {agent.description === "" ? "No description." : agent.description}
              </SheetDescription>
            </SheetHeader>
            <dl className="mt-6 grid grid-cols-[auto_1fr] gap-x-6 gap-y-3 text-sm leading-[21px]">
              <dt className="text-muted-foreground">Model</dt>
              <dd>{agent.model.name}</dd>
              <dt className="text-muted-foreground">Current version</dt>
              <dd>{`Version ${agent.version}`}</dd>
              <dt className="text-muted-foreground">Created by</dt>
              <dd>{nameOf(agent.createdBy)}</dd>
              <dt className="text-muted-foreground">Last edited by</dt>
              <dd>{nameOf(agent.editedBy)}</dd>
              {agent.archived && (
                <>
                  <dt className="text-muted-foreground">Status</dt>
                  <dd>Archived</dd>
                </>
              )}
            </dl>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}
