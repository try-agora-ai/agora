import type { DirectMessagePeopleResponse } from "@agora/contracts";
import { MessageCircle, Plus } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SidebarGroup, SidebarGroupLabel, SidebarMenu } from "@/components/ui/sidebar";
import type { useDirectMessages } from "@/hooks/use-direct-messages.ts";
import type { Pins } from "@/hooks/use-pinned-rooms.ts";
import { type ApiClient, fetchPeopleToMessage } from "@/lib/api.ts";
import { roomPath } from "@/lib/route.ts";
import { AreaLoading } from "./area-loading.tsx";
import { Avatar } from "./avatar.tsx";
import { Item } from "./item.tsx";
import { LoadError } from "./load-error.tsx";
import { PinMenu } from "./pinned-list.tsx";

type Person = DirectMessagePeopleResponse["people"][number];

type DialogProps = {
  client: ApiClient;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Opens the direct message with the person; resolves with what to show when it did not open, or `null`. */
  onPick: (person: Person) => Promise<string | null>;
};

/** ADR-0135: "New direct message": the other people of the workspace, by name; picking one opens the conversation. */
function NewDirectMessageDialog({ client, open, onOpenChange, onPick }: DialogProps) {
  const [people, setPeople] = useState<Person[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [filter, setFilter] = useState("");
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const reading = new AbortController();
    setPeople(null);
    setFailed(false);
    setFilter("");
    setRefusal(null);
    void fetchPeopleToMessage(client, reading.signal).then((result) => {
      if (reading.signal.aborted) return;
      if (result.ok) setPeople(result.value.people);
      else setFailed(true);
    });
    return () => reading.abort();
  }, [client, open]);

  const shown = people?.filter((person) => person.name.toLowerCase().includes(filter.trim().toLowerCase())) ?? null;

  async function pick(person: Person) {
    setBusy(true);
    const failure = await onPick(person);
    setBusy(false);
    if (failure === null) onOpenChange(false);
    else setRefusal(failure);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>New direct message</DialogTitle>
          <DialogDescription>Only the two of you can read it.</DialogDescription>
        </DialogHeader>
        <input
          type="search"
          aria-label="Find a person"
          placeholder="Find a person"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          className="h-9 rounded-md border border-input bg-background px-3 text-sm"
        />
        {failed && <p className="text-sm text-destructive">Couldn't load the people. Try again.</p>}
        {refusal !== null && (
          <p role="alert" className="text-sm text-destructive">
            {refusal}
          </p>
        )}
        {shown === null && !failed && <AreaLoading className="h-9 animate-pulse rounded-md bg-muted" />}
        {shown?.length === 0 && (
          <p className="text-sm text-muted-foreground">
            {people?.length === 0 ? "No one else is in this workspace yet." : "No one matches."}
          </p>
        )}
        {shown !== null && shown.length > 0 && (
          <ul aria-label="People" className="flex max-h-80 flex-col gap-1 overflow-y-auto">
            {shown.map((person) => (
              <li key={person.id}>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void pick(person)}
                  className="flex h-11 w-full items-center gap-3 rounded-md px-2 text-left text-sm hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50"
                >
                  <Avatar
                    kind="person"
                    name={person.name}
                    photo={{ userId: person.id, version: person.photoVersion }}
                  />
                  <span className="truncate font-medium">{person.name}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}

type Props = {
  client: ApiClient;
  list: ReturnType<typeof useDirectMessages>;
  selectedId: string | null;
  onOpen: (id: string) => void;
  /** #1234: "Pin to top" in each row's "…"; the pinned ones show in "Pinned" instead. */
  pins?: Pins;
};

/**
 * ADR-0135: the person's direct messages in Work's sidebar, the most recent first, each by the other person's name and
 * with what they wrote unread; "New direct message" opens one with anyone else of the workspace.
 */
export function DirectMessageList({ client, list, selectedId, onOpen, pins }: Props) {
  const { directMessages, error } = list;
  const [picking, setPicking] = useState(false);
  // #1161: the section's badge: what the other people wrote and the person has not read, in all their direct messages.
  const unread = directMessages?.reduce((sum, each) => sum + each.unread, 0) ?? 0;

  return (
    <SidebarGroup className="gap-1 p-0 pt-4">
      <div className="flex items-center justify-between gap-2">
        <SidebarGroupLabel
          id="direct-messages-label"
          className="h-auto px-2 text-xs leading-normal font-normal text-sidebar-foreground"
        >
          Direct messages
        </SidebarGroupLabel>
        {/* Beside the label, not in it: the label names the list, which keeps its name. */}
        {unread > 0 && (
          <span className="mr-auto min-w-5 rounded-full bg-(--sidebar-approval) px-1.5 text-center text-11 leading-4.25 font-medium text-sidebar">
            {unread > 99 ? "99+" : unread}
            <span className="sr-only"> unread direct messages</span>
          </span>
        )}
        <Button
          variant="ghost"
          size="icon"
          aria-label="New direct message"
          className="size-6 text-sidebar-foreground"
          onClick={() => setPicking(true)}
        >
          <Plus className="size-4" />
        </Button>
      </div>
      {error !== null && (
        <LoadError
          message={error}
          onRetry={list.retry}
          pending={list.pending}
          className="px-2 text-sidebar-foreground [&_button]:text-sidebar-foreground"
        />
      )}
      {directMessages === null && error === null && (
        <AreaLoading className="h-9 animate-pulse rounded-md bg-sidebar-accent" />
      )}
      {directMessages?.length === 0 && (
        <p className="px-2 text-xs leading-normal text-sidebar-foreground/64">No direct messages yet</p>
      )}
      {directMessages !== null && directMessages.length > 0 && (
        <SidebarMenu aria-labelledby="direct-messages-label" className="gap-1">
          {directMessages
            .filter((each) => !pins?.has(each.id))
            .map((each) => (
              <Item
                key={each.id}
                state={each.id === selectedId ? "active" : undefined}
                icon={MessageCircle}
                // ADR-0137: the other person's face in the icon's place: their photo, or their initials without one.
                face={
                  <Avatar
                    kind="person"
                    name={each.with.name}
                    photo={{ userId: each.with.id, version: each.with.photoVersion }}
                    className="size-5"
                  />
                }
                label={each.with.name}
                href={roomPath(each.id)}
                onOpen={() => onOpen(each.id)}
                count={each.unread}
                actionRoom={pins !== undefined}
              >
                {pins && <PinMenu id={each.id} label={each.with.name} pins={pins} />}
              </Item>
            ))}
        </SidebarMenu>
      )}
      <NewDirectMessageDialog
        client={client}
        open={picking}
        onOpenChange={setPicking}
        onPick={async (person) => {
          const opened = await list.open(person.id);
          if (!opened.ok) return opened.message;
          onOpen(opened.value.id);
          return null;
        }}
      />
    </SidebarGroup>
  );
}
