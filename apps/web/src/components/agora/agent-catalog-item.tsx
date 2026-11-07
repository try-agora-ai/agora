import type { AgentResponse } from "@agora/contracts";
import { useState } from "react";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Avatar } from "./avatar.tsx";
import { LibraryRow } from "./library-row.tsx";
import { RowMenu } from "./row-menu.tsx";

type Props = {
  agent: AgentResponse;
  onOpen: () => void;
  onEdit: () => void;
  onArchive: () => void;
  onRestore: () => void;
};

/**
 * Prototype: Agents / AgentCatalogItem (agora-design-system#8, #423). The row opens the agent's page (#429); its menu has
 * Edit and Archive for an active agent and Restore for an archived one, and shows only to who may manage the agent.
 */
export function AgentCatalogItem({ agent, onOpen, onEdit, onArchive, onRestore }: Props) {
  const [menuOpen, setMenuOpen] = useState(false);
  return (
    <LibraryRow
      title={agent.name}
      description={agent.description}
      icon={<Avatar kind="agent" agentId={agent.id} name={agent.name} />}
      onOpen={onOpen}
      actions={
        agent.canManage && (
          <RowMenu label={agent.name} open={menuOpen} onOpenChange={setMenuOpen} busy={false}>
            {agent.archived ? (
              <DropdownMenuItem onSelect={onRestore}>Restore</DropdownMenuItem>
            ) : (
              <>
                <DropdownMenuItem onSelect={onEdit}>Edit</DropdownMenuItem>
                <DropdownMenuItem onSelect={onArchive}>Archive</DropdownMenuItem>
              </>
            )}
          </RowMenu>
        )
      }
    />
  );
}
