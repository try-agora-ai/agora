import { RenameConversationBody } from "@agora/contracts";
import { MessageSquare, SquarePen } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { SidebarGroup, SidebarGroupLabel, SidebarMenu } from "@/components/ui/sidebar";
import type { useConversations } from "@/hooks/use-conversations.ts";
import { conversationPath, NEW_CONVERSATION_PATH } from "@/lib/route.ts";
import { AreaLoading } from "./area-loading.tsx";
import { ConfirmDialog } from "./confirm-dialog.tsx";
import { Item } from "./item.tsx";
import { LoadError } from "./load-error.tsx";
import { RoomNameDialog } from "./room-name-dialog.tsx";
import { RowMenu } from "./row-menu.tsx";

/** What a conversation reads as in the history and in its header until it has a title. */
export const UNTITLED_CONVERSATION = "New conversation";

// The limit of the contract, so the counter and the API never disagree.
// Stryker disable next-line LogicalOperator: the contract sets the limit, 80, and both `80 ?? 80` and `80 && 80` read 80.
const MAX_TITLE = RenameConversationBody.shape.title.maxLength ?? 80;

function checkTitle(title: string) {
  const checked = RenameConversationBody.safeParse({ title });
  if (checked.success) return null;
  // Stryker disable next-line OptionalChaining: a failed parse always has an issue, so the first one is never missing.
  // Stryker disable next-line StringLiteral: the same: this default is only for the type, and no parse reaches it.
  return checked.error.issues[0]?.message ?? "Check the title.";
}

/** #801: where a new conversation starts, the first link of Work: its home. */
export function NewConversationItem({ active, onOpen }: { active: boolean; onOpen: () => void }) {
  return (
    <SidebarMenu aria-label="Personal chat" className="pb-4">
      <Item
        state={active ? "active" : undefined}
        icon={SquarePen}
        label={UNTITLED_CONVERSATION}
        href={NEW_CONVERSATION_PATH}
        onOpen={onOpen}
      />
    </SidebarMenu>
  );
}

type Row = { id: string; title: string };

type Props = {
  history: ReturnType<typeof useConversations>;
  selectedId: string | null;
  onOpen: (id: string) => void;
  /** The open conversation was deleted: Work leaves it. */
  onDeleted: (id: string) => void;
};

/**
 * ADR-0086, #801: the history of the personal chat in Work's sidebar, as in the Dust's capture: a Navigation / Item for
 * each conversation with Rename and Delete in its "…", in pages. Only the person's own conversations reach it.
 */
export function ConversationList({ history, selectedId, onOpen, onDeleted }: Props) {
  const { conversations, error } = history;
  const [menuOf, setMenuOf] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<Row | null>(null);
  const [deleting, setDeleting] = useState<Row | null>(null);
  // Apart from the row, which stays for the dialog's title while it animates out.
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deletingBusy, setDeletingBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  async function confirmDelete(id: string) {
    setDeletingBusy(true);
    const failure = await history.remove(id);
    setDeletingBusy(false);
    if (failure !== null) {
      setDeleteError(failure);
      return;
    }
    setDeleteOpen(false);
    if (id === selectedId) onDeleted(id);
    else {
      // The row that opened the menu is gone: the focus goes to the link above the history, after the dialog gives it
      // back to nothing (Radix returns it on the next task).
      // None when the person left Work while the Delete was on its way: the focus stays where it is.
      const links = document.querySelectorAll<HTMLElement>(`a[href="${NEW_CONVERSATION_PATH}"]`);
      setTimeout(() => {
        for (const link of links) link.focus();
      }, 0);
    }
  }

  return (
    <SidebarGroup className="gap-1 p-0 pt-4">
      <SidebarGroupLabel
        id="conversations-label"
        className="h-auto px-2 text-xs leading-normal font-normal text-sidebar-foreground"
      >
        Conversations
      </SidebarGroupLabel>
      {error !== null && (
        <LoadError
          message={error}
          onRetry={history.retry}
          pending={history.pending}
          className="px-2 text-sidebar-foreground [&_button]:text-sidebar-foreground"
        />
      )}
      {conversations === null && error === null && (
        <AreaLoading className="h-9 animate-pulse rounded-md bg-sidebar-accent" />
      )}
      {conversations?.length === 0 && (
        <p className="px-2 text-xs leading-normal text-sidebar-foreground/64">No conversations yet</p>
      )}
      {conversations !== null && (
        <SidebarMenu aria-labelledby="conversations-label" className="gap-1">
          {conversations.map((conversation) => {
            const title = conversation.title ?? UNTITLED_CONVERSATION;
            return (
              <Item
                key={conversation.id}
                state={conversation.id === selectedId ? "active" : undefined}
                icon={MessageSquare}
                label={title}
                href={conversationPath(conversation.id)}
                onOpen={() => onOpen(conversation.id)}
                actionRoom
              >
                {/* Over the end of the link; shown with the row, and always on a touch screen, which has no hover. */}
                <div className="absolute top-1 right-1 opacity-0 group-hover/menu-item:opacity-100 focus-within:opacity-100 has-aria-expanded:opacity-100 [@media(pointer:coarse)]:opacity-100">
                  <RowMenu
                    label={title}
                    open={menuOf === conversation.id}
                    onOpenChange={(open) => setMenuOf(open ? conversation.id : null)}
                    busy={false}
                    contentClassName="w-40"
                  >
                    <DropdownMenuItem onSelect={() => setRenaming({ id: conversation.id, title })}>
                      Rename
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      variant="destructive"
                      onSelect={() => {
                        setDeleteError(null);
                        setDeleting({ id: conversation.id, title });
                        setDeleteOpen(true);
                      }}
                    >
                      Delete
                    </DropdownMenuItem>
                  </RowMenu>
                </div>
              </Item>
            );
          })}
        </SidebarMenu>
      )}
      {history.moreError !== null && (
        <LoadError
          message={history.moreError}
          onRetry={history.loadMore}
          pending={history.loadingMore}
          className="px-2 text-sidebar-foreground [&_button]:text-sidebar-foreground"
        />
      )}
      {history.hasMore && history.moreError === null && (
        <Button
          variant="ghost"
          size="sm"
          aria-label="Show more conversations"
          disabled={history.loadingMore}
          onClick={() => void history.loadMore()}
          className="justify-start text-13 font-normal text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground"
        >
          Show more
        </Button>
      )}
      {renaming && (
        <RoomNameDialog
          key={renaming.id}
          open
          onClose={() => setRenaming(null)}
          title="Rename conversation"
          description="The new title shows in your history. Only you can see it."
          submitLabel="Rename"
          submittingText="Renaming…"
          initialName={renaming.title}
          onSubmit={(title) => history.rename(renaming.id, title)}
          field={{ label: "Title", placeholder: "e.g. Launch notes", maxLength: MAX_TITLE, check: checkTitle }}
        />
      )}
      <ConfirmDialog
        open={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        title={`Delete ${deleting?.title}?`}
        description="The conversation and its messages are deleted for you right away, and removed for good later. This can't be undone."
        confirmLabel="Delete"
        submittingLabel="Deleting…"
        submittingText="Deleting the conversation…"
        onConfirm={() => deleting && void confirmDelete(deleting.id)}
        submitting={deletingBusy}
        submitError={deleteError}
      />
    </SidebarGroup>
  );
}
