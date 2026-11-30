import type { AgentReplyRatingsResponse, AgentResponse, AgentRoomsResponse } from "@agora/contracts";
import { BookOpen, ChevronLeft, Repeat, Sparkles, Wrench } from "lucide-react";
import { type ReactNode, useCallback, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useReadRetry } from "@/hooks/use-read-retry.ts";
import { type ApiClient, type ApiFailure, fetchAgent, fetchAgentRooms, requestAgentAccess } from "@/lib/api.ts";
import { fetchAgentReplyRatings } from "@/lib/reply-ratings.ts";
import { AgentBadge } from "./agent-badge.tsx";
import { AgentTalkAudience } from "./agent-talk-audience.tsx";
import { ApprovalRuleList } from "./approval-rule-list.tsx";
import { Avatar } from "./avatar.tsx";
import { LibraryHeading } from "./library-heading.tsx";
import { LibraryListContent } from "./library-list-content.tsx";
import { LibraryNotFound } from "./library-not-found.tsx";
import { Notice } from "./notice.tsx";
import { RoomsUsedBy, roomCount } from "./rooms-used-by.tsx";

type Props = {
  client: ApiClient;
  agentId: string;
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
  onBack: () => void;
  onEdit: () => void;
  /** Opens a Room of Used by. */
  onOpenRoom: (roomId: string) => void;
  /** ADR-0123: Library → Routines, narrowed to this agent's. */
  onOpenRoutines?: () => void;
  /** The connection band, under the header (#121). */
  banner?: ReactNode;
};

const nameOf = (author: AgentResponse["createdBy"]) => author.name ?? "A former member";

/** #1309: who saved the current version; Agora itself, when it moved the agent off a retired model. */
const editorOf = (agent: AgentResponse) =>
  agent.editedBy === null ? "Agora, when the agent's model was retired" : nameOf(agent.editedBy);

const collectionsText = (count: number) => (count === 1 ? "1 Collection" : `${count} Collections`);

/**
 * #429: an agent's page, in place of its profile's Sheet, as a Skill's (#645): "All agents", the agent's name and
 * description, Edit for who may manage it, and the tabs Info and Used by. Used by names the Rooms the agent is in that
 * the person is a member of and counts the others (#17), which the person learns only as a number.
 */
export function AgentPage({
  client,
  agentId,
  failureText,
  onSignedOut,
  onBack,
  onEdit,
  onOpenRoom,
  onOpenRoutines,
  banner,
}: Props) {
  const [agent, setAgent] = useState<AgentResponse | null>(null);
  /** Why the agent is not on the page: still reading (`null`), not found, or the failure's text. */
  const [state, setState] = useState<"missing" | string | null>(null);
  const [rooms, setRooms] = useState<AgentRoomsResponse | null>(null);
  const [roomsError, setRoomsError] = useState<string | null>(null);
  // #756 (ADR-0082): Request access, for who does not read every Collection the agent knows. The `eventId` stays while
  // the answer is unknown, so trying again emails nobody twice (ADR-0030).
  const eventId = useRef<string | null>(null);
  const [requesting, setRequesting] = useState(false);
  const [requested, setRequested] = useState<number | null>(null);
  const [requestError, setRequestError] = useState<string | null>(null);

  async function requestAccess() {
    eventId.current ??= crypto.randomUUID();
    setRequesting(true);
    setRequestError(null);
    const result = await requestAgentAccess(client, agentId, { eventId: eventId.current });
    setRequesting(false);
    if (result.ok) {
      eventId.current = null;
      setRequested(result.value.hiddenCollectionCount);
    } else if (result.failure === "unauthenticated") onSignedOut();
    else if (result.failure === "refused") {
      eventId.current = null;
      setRequestError(result.message);
    } else setRequestError(failureText(result.failure));
  }

  const reading = useReadRetry(
    useCallback((signal: AbortSignal) => fetchAgent(client, agentId, signal), [client, agentId]),
    (result) => {
      if (result.ok) setAgent(result.value);
      else if (result.failure === "unauthenticated") onSignedOut();
      else if (result.failure === "refused") setState("missing");
      else setState(failureText(result.failure));
    },
  );
  const roomsReading = useReadRetry(
    useCallback((signal: AbortSignal) => fetchAgentRooms(client, agentId, signal), [client, agentId]),
    (result) => {
      if (result.ok) {
        setRooms(result.value);
        setRoomsError(null);
      } else if (result.failure === "unauthenticated") onSignedOut();
      else setRoomsError(failureText(result.failure));
    },
  );

  // Launch pack: the counts of the agent's reply ratings, only for who sees Usage; anyone else is answered 404.
  const [ratings, setRatings] = useState<AgentReplyRatingsResponse | null>(null);
  useReadRetry(
    useCallback((signal: AbortSignal) => fetchAgentReplyRatings(client, agentId, signal), [client, agentId]),
    (result) => {
      if (result.ok) setRatings(result.value);
      else if (result.failure === "unauthenticated") onSignedOut();
    },
  );

  const back = (
    <Button variant="ghost" className="self-start" onClick={onBack}>
      <ChevronLeft aria-hidden />
      All agents
    </Button>
  );
  if (state === "missing") return <LibraryNotFound destination="Agents" onBack={onBack} />;
  if (agent === null) {
    return (
      <div className="flex h-svh flex-col overflow-y-auto px-7 pt-12 pb-8">
        <div className="mx-auto flex w-full max-w-230 flex-col gap-6">
          {back}
          <LibraryListContent noun="the agent" error={state} pending={reading.pending} onRetry={reading.retry} />
        </div>
      </div>
    );
  }

  const section = (title: string, children: ReactNode) => (
    <section className="flex flex-col gap-2">
      <h2 className="text-sm leading-normal font-semibold">{title}</h2>
      {children}
    </section>
  );
  const named = (icon: ReactNode, items: Array<{ id: string; name: string }>) => (
    <ul className="flex flex-col gap-1.5">
      {items.map((item) => (
        <li key={item.id} className="flex items-center gap-2 text-sm">
          {icon}
          {item.name}
        </li>
      ))}
    </ul>
  );
  const usedBy = roomCount(rooms);

  return (
    <div className="flex h-svh flex-col overflow-y-auto px-7 pt-12 pb-8">
      <div className="mx-auto flex w-full max-w-230 flex-col gap-6">
        {back}
        <div className="flex items-start gap-4">
          <Avatar kind="agent" agentId={agent.id} name={agent.name} />
          <div className="min-w-0 flex-1">
            <LibraryHeading
              title={agent.name}
              description={agent.description === "" ? "No description." : agent.description}
              action={
                <div className="flex items-center gap-2">
                  {onOpenRoutines && (
                    <Button variant="outline" onClick={onOpenRoutines}>
                      <Repeat aria-hidden />
                      Routines
                    </Button>
                  )}
                  {agent.canManage && !agent.archived && (
                    <Button variant="outline" onClick={onEdit}>
                      Edit
                    </Button>
                  )}
                </div>
              }
            />
          </div>
        </div>
        {banner}
        <div className="flex items-center gap-2">
          <AgentBadge />
          {agent.archived && <AgentBadge kind="archived" />}
        </div>
        <Tabs defaultValue="info">
          <TabsList aria-label="Agent details" className="h-10">
            <TabsTrigger value="info" className="px-3 text-muted-foreground">
              Info
            </TabsTrigger>
            <TabsTrigger value="used-by" className="px-3 text-muted-foreground">
              {usedBy === null ? "Used by" : `Used by · ${usedBy}`}
            </TabsTrigger>
            {/* ADR-0119: what the agent may do without asking, read only when the tab opens. */}
            {agent.tools.length > 0 && (
              <TabsTrigger value="always-allowed" className="px-3 text-muted-foreground">
                Always allowed
              </TabsTrigger>
            )}
          </TabsList>
          <TabsContent value="info" className="flex flex-col gap-6 pt-4">
            <dl className="grid grid-cols-[--spacing(35)_1fr] gap-x-6 gap-y-3 text-sm leading-normal">
              <dt className="text-muted-foreground">Model</dt>
              <dd>{agent.model.name}</dd>
              {/* Finding 13 of the consistency audit: "v3", as Runs and the reply's tag say it. */}
              <dt className="text-muted-foreground">Version</dt>
              <dd>{`v${agent.version}`}</dd>
              <dt className="text-muted-foreground">Created by</dt>
              <dd>{nameOf(agent.createdBy)}</dd>
              <dt className="text-muted-foreground">Last edited by</dt>
              <dd>{editorOf(agent)}</dd>
              {/* #1043 (F8): invited to a Google Calendar event at this address, the agent joins its Meet. */}
              {agent.inviteEmail ? (
                <>
                  <dt className="text-muted-foreground">Calendar invites</dt>
                  <dd className="break-all">
                    <span className="font-mono text-xs">{agent.inviteEmail}</span>
                    <span className="block text-muted-foreground">
                      Invite this address to a Google Calendar event to have {agent.name} join its Meet.
                    </span>
                  </dd>
                </>
              ) : null}
            </dl>
            {ratings &&
              section(
                "Reply ratings",
                <div className="flex flex-col gap-1 text-sm">
                  <p>{`👍 ${ratings.up} · 👎 ${ratings.down}`}</p>
                  {ratings.down > 0 && (
                    <p className="text-muted-foreground">
                      {`Wrong facts ${ratings.reasons.wrong_facts} · Missed context ${ratings.reasons.missed_context} · Tone ${ratings.reasons.tone} · Other ${ratings.reasons.other} · Redone ${ratings.corrections}`}
                    </p>
                  )}
                </div>,
              )}
            {/* ADR-0169: who may open a conversation of the personal chat with it; the Rooms are in Used by. */}
            {section(
              "Who can talk to this agent",
              <AgentTalkAudience
                client={client}
                agentId={agent.id}
                agentName={agent.name}
                failureText={failureText}
                onSignedOut={onSignedOut}
              />,
            )}
            {section("Instructions", <p className="text-sm whitespace-pre-line">{agent.instructions}</p>)}
            {agent.tools.length > 0 &&
              section("Tools", named(<Wrench aria-hidden className="size-4 text-muted-foreground" />, agent.tools))}
            {agent.skills.length > 0 &&
              section("Skills", named(<Sparkles aria-hidden className="size-4 text-muted-foreground" />, agent.skills))}
            {(agent.collections.length > 0 || agent.hiddenCollectionCount > 0) &&
              section(
                "Knowledge",
                <>
                  {named(<BookOpen aria-hidden className="size-4 text-muted-foreground" />, agent.collections)}
                  {agent.hiddenCollectionCount > 0 && (
                    <div className="flex flex-col items-start gap-2">
                      <p className="text-sm text-muted-foreground">
                        {`${collectionsText(agent.hiddenCollectionCount)} you can't read. Ask the Owners for access to use ${agent.name} in your Rooms.`}
                      </p>
                      {requested === null ? (
                        <Button variant="outline" size="sm" disabled={requesting} onClick={() => void requestAccess()}>
                          Request access
                        </Button>
                      ) : (
                        <p role="status" className="text-sm">
                          {`Requested. We emailed the Owners about the ${collectionsText(requested)} you can't read.`}
                        </p>
                      )}
                      {requestError !== null && <Notice>{requestError}</Notice>}
                    </div>
                  )}
                </>,
              )}
          </TabsContent>
          <TabsContent value="used-by" className="flex flex-col gap-3 pt-4">
            <RoomsUsedBy
              rooms={rooms}
              error={roomsError}
              pending={roomsReading.pending}
              onRetry={roomsReading.retry}
              label="Rooms with this agent"
              empty={{ title: "Not in a Room yet", description: "Add it to a Room from the Room." }}
              onOpenRoom={onOpenRoom}
            />
          </TabsContent>
          {agent.tools.length > 0 && (
            <TabsContent value="always-allowed" className="flex flex-col gap-3 pt-4">
              <ApprovalRuleList
                client={client}
                agentId={agent.id}
                failureText={failureText}
                onSignedOut={onSignedOut}
              />
            </TabsContent>
          )}
        </Tabs>
      </div>
    </div>
  );
}
