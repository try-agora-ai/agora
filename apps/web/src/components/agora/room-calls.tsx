import type { RoomCallListing, RoomCallResponse, RoomEvent } from "@agora/contracts";
import { ArrowLeft, Phone, Search } from "lucide-react";
import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { type ApiClient, fetchRoomCall, fetchRoomCalls } from "@/lib/api.ts";
import { formatDateTime, formatTime } from "@/lib/date-format.ts";
import { CallPlatformIcon } from "./call-platform-icon.tsx";
import { LoadError } from "./load-error.tsx";
import { MessageMarkdown } from "./message-markdown.tsx";

type Props = {
  client: ApiClient;
  roomId: string;
  /** The Room's log: an event of a call, or an agent's reply (the summary), reads the panel again. */
  events: RoomEvent[];
  /** The call whose page is open; null shows the list. */
  callId: string | null;
  onOpenCall: (callId: string | null) => void;
  onSignedOut: () => void;
  now?: Date;
};

type Load<T> = { state: "loading" } | { state: "failed" } | { state: "loaded"; value: T };

const NO_CITATIONS: never[] = [];

/** How long a call lasted, as the list reads it; nothing while it goes on or before it starts. */
function durationOf(call: RoomCallListing): string | null {
  if (call.endedAt === null) return null;
  const minutes = Math.round((new Date(call.endedAt).getTime() - new Date(call.startedAt).getTime()) / 60_000);
  if (minutes < 1) return "Under a minute";
  if (minutes < 60) return `${minutes} min`;
  const rest = minutes % 60;
  return rest === 0 ? `${Math.floor(minutes / 60)} h` : `${Math.floor(minutes / 60)} h ${rest} min`;
}

/** When the call is or was: its calendar event's start for a scheduled one, else when it started. */
const whenOf = (call: RoomCallListing, now: Date) => formatDateTime(new Date(call.scheduledFor ?? call.startedAt), now);

const linesText = (lines: number) => (lines === 1 ? "1 line" : `${lines} lines`);

function CallState({ call }: { call: RoomCallListing }) {
  if (call.state === "active") return <Badge>Live</Badge>;
  if (call.state === "scheduled") return <Badge variant="secondary">Scheduled</Badge>;
  return null;
}

/** The facts under a call's title: when, how long, how many lines and with which agents. */
function CallFacts({ call, now }: { call: RoomCallListing; now: Date }) {
  const duration = durationOf(call);
  const agents = call.agents.map((agent) => agent.name).join(", ");
  return (
    <p className="text-xs leading-normal text-muted-foreground">
      {[whenOf(call, now), duration, linesText(call.lines), agents].filter(Boolean).join(" · ")}
    </p>
  );
}

/**
 * #1043, #1294: the Calls section of Room details: each call of the Room, inside it or in an external meeting (#1293),
 * and a call's page with its summary (the agent's reply to the call's end) and its whole transcript, which a search
 * narrows. The chat shows a call as one card that opens its page here.
 */
export function RoomCalls({ client, roomId, events, callId, onOpenCall, onSignedOut, now = new Date() }: Props) {
  const lastCallEvent = events.findLast((event) => event.type.startsWith("call."))?.seq;
  const lastAgentReply = events.findLast(
    (event) => event.type === "message.posted" && event.author.type === "agent",
  )?.seq;
  return callId === null ? (
    <>
      <h3 className="min-w-0 text-sm leading-normal font-semibold">Calls</h3>
      <CallList
        client={client}
        roomId={roomId}
        changed={lastCallEvent}
        now={now}
        onOpenCall={onOpenCall}
        onSignedOut={onSignedOut}
      />
    </>
  ) : (
    <CallPage
      key={callId}
      client={client}
      roomId={roomId}
      callId={callId}
      changed={`${lastCallEvent}:${lastAgentReply}`}
      now={now}
      onBack={() => onOpenCall(null)}
      onSignedOut={onSignedOut}
    />
  );
}

function CallList({
  client,
  roomId,
  changed,
  now,
  onOpenCall,
  onSignedOut,
}: {
  client: ApiClient;
  roomId: string;
  changed: unknown;
  now: Date;
  onOpenCall: (callId: string) => void;
  onSignedOut: () => void;
}) {
  const [load, setLoad] = useState<Load<RoomCallListing[]>>({ state: "loading" });
  const [reloads, setReloads] = useState(0);
  useEffect(() => {
    void changed;
    void reloads;
    const controller = new AbortController();
    void fetchRoomCalls(client, roomId, controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      if (result.ok) setLoad({ state: "loaded", value: result.value.calls });
      else if (result.failure === "unauthenticated") onSignedOut();
      else setLoad({ state: "failed" });
    });
    return () => controller.abort();
  }, [client, roomId, changed, reloads, onSignedOut]);

  if (load.state === "loading")
    return (
      <div role="status" aria-label="Loading calls" className="flex flex-col gap-3">
        <Skeleton className="h-14 w-full" />
        <Skeleton className="h-14 w-full" />
      </div>
    );
  if (load.state === "failed")
    return <LoadError message="Could not load calls." onRetry={() => setReloads((count) => count + 1)} />;
  if (load.value.length === 0)
    return (
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <Phone aria-hidden />
          </EmptyMedia>
          <EmptyTitle>No calls yet.</EmptyTitle>
          <EmptyDescription>When a call of this Room ends, its summary and transcript are kept here.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  return (
    <ul aria-label="Calls of the Room" className="flex flex-col gap-2">
      {load.value.map((call) => (
        <li key={call.callId}>
          <button
            type="button"
            onClick={() => onOpenCall(call.callId)}
            className="flex w-full flex-col gap-1 rounded-lg border border-border bg-background px-3 py-2 text-left outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            <span className="flex items-center gap-2">
              <CallPlatformIcon platform={call.platform} />
              <span className="min-w-0 flex-1 truncate text-sm font-medium">{call.title}</span>
              <CallState call={call} />
            </span>
            <CallFacts call={call} now={now} />
          </button>
        </li>
      ))}
    </ul>
  );
}

function CallPage({
  client,
  roomId,
  callId,
  changed,
  now,
  onBack,
  onSignedOut,
}: {
  client: ApiClient;
  roomId: string;
  callId: string;
  changed: unknown;
  now: Date;
  onBack: () => void;
  onSignedOut: () => void;
}) {
  const [load, setLoad] = useState<Load<RoomCallResponse>>({ state: "loading" });
  const [reloads, setReloads] = useState(0);
  const [query, setQuery] = useState("");
  useEffect(() => {
    void changed;
    void reloads;
    const controller = new AbortController();
    void fetchRoomCall(client, roomId, callId, controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      if (result.ok) setLoad({ state: "loaded", value: result.value });
      else if (result.failure === "unauthenticated") onSignedOut();
      else setLoad({ state: "failed" });
    });
    return () => controller.abort();
  }, [client, roomId, callId, changed, reloads, onSignedOut]);

  const back = (
    <Button variant="ghost" size="sm" className="self-start" onClick={onBack}>
      <ArrowLeft aria-hidden data-icon="inline-start" />
      All calls
    </Button>
  );
  if (load.state !== "loaded")
    return (
      <>
        {back}
        {load.state === "loading" ? (
          <div role="status" aria-label="Loading call" className="flex flex-col gap-3">
            <Skeleton className="h-4 w-2/3" />
            <Skeleton className="h-24 w-full" />
          </div>
        ) : (
          <LoadError message="Could not load this call." onRetry={() => setReloads((count) => count + 1)} />
        )}
      </>
    );

  const call = load.value;
  const words = query.trim().toLowerCase();
  const lines =
    words === ""
      ? call.transcript
      : call.transcript.filter((line) => `${line.speaker.name} ${line.text}`.toLowerCase().includes(words));
  return (
    <>
      {back}
      <section aria-label={call.title} className="flex flex-col gap-1">
        <h3 className="flex items-center gap-2 text-base leading-6 font-semibold">
          <CallPlatformIcon platform={call.platform} />
          <span className="min-w-0 flex-1 truncate">{call.title}</span>
          <CallState call={call} />
        </h3>
        <CallFacts call={call} now={now} />
      </section>
      <Tabs defaultValue="summary" className="flex flex-col gap-3">
        <TabsList aria-label="Call">
          <TabsTrigger value="summary">Summary</TabsTrigger>
          <TabsTrigger value="transcript">{`Transcript · ${call.transcript.length}`}</TabsTrigger>
        </TabsList>
        <TabsContent value="summary" className="flex flex-col gap-4">
          <CallSummary call={call} />
        </TabsContent>
        <TabsContent value="transcript" className="flex flex-col gap-2">
          {call.transcript.length === 0 ? (
            <p className="text-muted-foreground">Nothing was said in this call yet.</p>
          ) : (
            <>
              <div className="relative">
                <Search
                  aria-hidden
                  className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
                />
                <Input
                  type="search"
                  aria-label="Search transcript"
                  placeholder="Search transcript"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  className="bg-background pl-8"
                />
              </div>
              {lines.length === 0 ? (
                <p className="text-muted-foreground">No lines match “{query.trim()}”.</p>
              ) : (
                <ul aria-label="Lines" className="flex flex-col gap-2">
                  {lines.map((line) => (
                    <li key={line.seq} className="flex gap-2 text-sm leading-normal">
                      <time dateTime={line.createdAt} className="w-16 shrink-0 text-xs leading-5 text-muted-foreground">
                        {formatTime(new Date(line.createdAt))}
                      </time>
                      <p className="min-w-0 flex-1 break-words">
                        <span className="font-medium">{line.speaker.name}:</span> {line.text}
                      </p>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </TabsContent>
      </Tabs>
    </>
  );
}

/**
 * #1043: what came out of the call: the notes written from its transcript when it ended (summary, decisions, tasks
 * with owner and deadline, open questions); before them, the summary its agent posted in the Room.
 */
function CallSummary({ call }: { call: RoomCallResponse }) {
  const notes = call.notes;
  if (notes === null) {
    if (call.summary)
      return (
        <div className="flex min-w-0 flex-col gap-2 rounded-lg bg-background p-3 text-sm leading-normal break-words whitespace-pre-line">
          <MessageMarkdown text={call.summary.text} citations={NO_CITATIONS} />
        </div>
      );
    return (
      <p className="text-muted-foreground">
        {call.state === "ended"
          ? "No summary was written for this call."
          : "The summary is written when the call ends."}
      </p>
    );
  }
  return (
    <>
      <p className="text-sm leading-normal break-words">{notes.summary}</p>
      <NotesList
        title="Decisions"
        empty="No decisions."
        items={notes.decisions.map((text) => ({ key: text, body: text }))}
      />
      <section aria-label="Tasks" className="flex flex-col gap-2">
        <h4 className="text-sm font-semibold">{`Tasks · ${notes.tasks.length}`}</h4>
        {notes.tasks.length === 0 ? (
          <p className="text-sm text-muted-foreground">No tasks.</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {notes.tasks.map((task) => (
              <li
                key={`${task.title}-${task.owner ?? ""}`}
                className="flex flex-col gap-0.5 rounded-lg bg-background p-2.5 text-sm"
              >
                <span className="break-words">{task.title}</span>
                <span className="text-xs text-muted-foreground">
                  {[task.owner ?? "No owner", task.due ? `Due ${task.due}` : null].filter(Boolean).join(" · ")}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
      <NotesList
        title="Open questions"
        empty="No open questions."
        items={notes.openQuestions.map((text) => ({ key: text, body: text }))}
      />
    </>
  );
}

function NotesList({
  title,
  empty,
  items,
}: {
  title: string;
  empty: string;
  items: Array<{ key: string; body: string }>;
}) {
  return (
    <section aria-label={title} className="flex flex-col gap-2">
      <h4 className="text-sm font-semibold">{title}</h4>
      {items.length === 0 ? (
        <p className="text-sm text-muted-foreground">{empty}</p>
      ) : (
        <ul className="flex list-disc flex-col gap-1 pl-5 text-sm leading-normal">
          {items.map((item) => (
            <li key={item.key} className="break-words">
              {item.body}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
