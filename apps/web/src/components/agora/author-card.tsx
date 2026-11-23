import type { AgentResponse } from "@agora/contracts";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { type ApiClient, fetchAgent } from "@/lib/api.ts";
import { Avatar, type PersonPhoto } from "./avatar.tsx";
import { Badge } from "./badge.tsx";

/**
 * #1235: who wrote a message, as the Room already knows them. A person's role is the one of the Room, the only one
 * People already shows to every member; the role in the workspace is read only by Owners and Managers.
 */
export type AuthorCardSubject =
  | {
      kind: "person";
      userId: string;
      name: string;
      photo: PersonPhoto;
      role: "admin" | "member" | undefined;
      /** `left`: no longer among the Room's members, so neither role nor "Message". */
      state: "active" | "suspended" | "left";
      self: boolean;
      /** Opens or creates the direct message by the path People uses; resolves with what to show when it did not. */
      onMessage: (() => Promise<string | null>) | undefined;
    }
  | {
      kind: "agent";
      agentId: string;
      name: string;
      client: ApiClient;
      /** Library → the agent's page; offered only once the API showed the agent to this person. */
      onOpen: (() => void) | undefined;
    };

/** What a card shows that can change, for the memo of a conversation item (#467). */
export function authorCardKey(subject: AuthorCardSubject | undefined): string {
  if (subject === undefined) return "";
  return subject.kind === "person"
    ? `person:${subject.name}:${subject.role}:${subject.state}:${subject.photo.version}:${Boolean(subject.onMessage)}`
    : `agent:${subject.name}:${Boolean(subject.onOpen)}`;
}

/**
 * #1235: the name of a message's author, which opens the card of who they are; closing gives the focus back to it.
 * Controlled, so the author's face beside the message opens the same card for the pointer.
 */
export function AuthorCard({
  subject,
  open,
  onOpenChange,
  children,
}: {
  subject: AuthorCardSubject;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}) {
  const name = useRef<HTMLButtonElement>(null);
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverAnchor asChild>
        <button
          ref={name}
          type="button"
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => onOpenChange(!open)}
          className="rounded-sm hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          {children}
        </button>
      </PopoverAnchor>
      <PopoverContent
        align="start"
        aria-label={subject.name}
        role="dialog"
        className="w-72 gap-3 p-3"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          name.current?.focus();
        }}
      >
        {subject.kind === "person" ? (
          <PersonCard subject={subject} onDone={() => onOpenChange(false)} />
        ) : (
          <AgentCard subject={subject} />
        )}
      </PopoverContent>
    </Popover>
  );
}

function PersonCard({
  subject,
  onDone,
}: {
  subject: Extract<AuthorCardSubject, { kind: "person" }>;
  onDone: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const { onMessage } = subject;
  // A suspended person or one who left cannot be written to; nor oneself.
  const canMessage = onMessage !== undefined && subject.state === "active" && !subject.self;
  return (
    <>
      <div className="flex items-center gap-3">
        <Avatar kind="person" name={subject.name} photo={subject.photo} className="size-10" />
        <div className="flex min-w-0 flex-col gap-0.5">
          <p className="truncate text-sm font-medium">
            {subject.name}
            {subject.self && <span className="font-normal text-muted-foreground"> (you)</span>}
          </p>
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            {subject.state === "left"
              ? "No longer in this Room"
              : subject.role === "admin"
                ? "Room admin"
                : "Room member"}
            {subject.state === "suspended" && <Badge variant="outline">Suspended</Badge>}
          </p>
        </div>
      </div>
      {canMessage && (
        <Button
          variant="outline"
          size="sm"
          disabled={opening}
          onClick={() => {
            setOpening(true);
            setError(null);
            void onMessage().then((failure) => {
              setOpening(false);
              if (failure === null) onDone();
              else setError(failure);
            });
          }}
        >
          Message
        </Button>
      )}
      {error !== null && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </>
  );
}

function AgentCard({ subject }: { subject: Extract<AuthorCardSubject, { kind: "agent" }> }) {
  // `null`: the API does not show the agent to this person, or could not be read; the card keeps to the name.
  const [agent, setAgent] = useState<AgentResponse | null | undefined>(undefined);
  const { client, agentId } = subject;
  useEffect(() => {
    const reading = new AbortController();
    void fetchAgent(client, agentId, reading.signal).then((result) => {
      if (!reading.signal.aborted) setAgent(result.ok ? result.value : null);
    });
    return () => reading.abort();
  }, [client, agentId]);
  return (
    <>
      <div className="flex items-center gap-3">
        <Avatar kind="agent" agentId={agentId} name={subject.name} className="size-10" />
        <div className="flex min-w-0 flex-col gap-0.5">
          <p className="truncate text-sm font-medium">{subject.name}</p>
          <Badge variant="agent">Agent</Badge>
        </div>
      </div>
      {agent === undefined && <p className="text-xs text-muted-foreground">Loading…</p>}
      {agent && (
        <>
          {agent.description !== "" && <p className="text-13 leading-5">{agent.description}</p>}
          <p className="text-xs text-muted-foreground">
            {`Created by ${agent.createdBy.name ?? "someone no longer in the workspace"}`}
          </p>
          {subject.onOpen && (
            <Button variant="outline" size="sm" onClick={subject.onOpen}>
              Open agent
            </Button>
          )}
        </>
      )}
    </>
  );
}
