import type { AgentResponse, AgentRoomsResponse } from "@agora/contracts";
import { ChevronLeft, Hash, Sparkles, Wrench } from "lucide-react";
import { type ReactNode, useCallback, useState } from "react";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useReadRetry } from "@/hooks/use-read-retry.ts";
import { type ApiClient, type ApiFailure, fetchAgent, fetchAgentRooms } from "@/lib/api.ts";
import { roomPath } from "@/lib/route.ts";
import { AgentBadge } from "./agent-badge.tsx";
import { Avatar } from "./avatar.tsx";
import { LibraryEmpty } from "./library-empty.tsx";
import { LibraryHeading } from "./library-heading.tsx";
import { LibraryListContent } from "./library-list-content.tsx";
import { LibraryNotFound } from "./library-not-found.tsx";
import { LoadError } from "./load-error.tsx";

type Props = {
  client: ApiClient;
  agentId: string;
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
  onBack: () => void;
  onEdit: () => void;
  /** Opens a Room of Used by. */
  onOpenRoom: (roomId: string) => void;
  /** The connection band, under the header (#121). */
  banner?: ReactNode;
};

const nameOf = (author: AgentResponse["createdBy"]) => author.name ?? "A former member";

/** "1 other Room you're not in", "3 other Rooms you're not in": what Used by counts without naming. */
const othersText = (count: number) => `${count} other ${count === 1 ? "Room" : "Rooms"} you're not in`;

/**
 * #429: an agent's page, in place of its profile's Sheet, as a Skill's (#645): "All agents", the agent's name and
 * description, Edit for who may manage it, and the tabs Info and Used by. Used by names the Rooms the agent is in that
 * the person is a member of and counts the others (#17), which the person learns only as a number.
 */
export function AgentPage({ client, agentId, failureText, onSignedOut, onBack, onEdit, onOpenRoom, banner }: Props) {
  const [agent, setAgent] = useState<AgentResponse | null>(null);
  const [state, setState] = useState<"reading" | "missing" | string>("reading");
  const [rooms, setRooms] = useState<AgentRoomsResponse | null>(null);
  const [roomsError, setRoomsError] = useState<string | null>(null);

  const reading = useReadRetry(
    useCallback((signal: AbortSignal) => fetchAgent(client, agentId, signal), [client, agentId]),
    (result) => {
      if (result.ok) {
        setAgent(result.value);
        setState("read");
      } else if (result.failure === "unauthenticated") onSignedOut();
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
          <LibraryListContent
            noun="the agent"
            error={state === "reading" ? null : state}
            pending={reading.pending}
            onRetry={reading.retry}
          />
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
  const iconClass = "size-4 text-muted-foreground";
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
  const usedBy = rooms === null ? null : rooms.rooms.length + rooms.otherRooms;

  return (
    <div className="flex h-svh flex-col overflow-y-auto px-7 pt-12 pb-8">
      <div className="mx-auto flex w-full max-w-230 flex-col gap-6">
        {back}
        <div className="flex items-start gap-4">
          <Avatar kind="agent" name={agent.name} />
          <div className="min-w-0 flex-1">
            <LibraryHeading
              title={agent.name}
              description={agent.description === "" ? "No description." : agent.description}
              action={
                agent.canManage &&
                !agent.archived && (
                  <Button variant="outline" onClick={onEdit}>
                    Edit
                  </Button>
                )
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
          </TabsList>
          <TabsContent value="info" className="flex flex-col gap-6 pt-4">
            <dl className="grid grid-cols-[140px_1fr] gap-x-6 gap-y-3 text-sm leading-normal">
              <dt className="text-muted-foreground">Model</dt>
              <dd>{agent.model.name}</dd>
              {/* Finding 13 of the consistency audit: "v3", as Runs and the reply's tag say it. */}
              <dt className="text-muted-foreground">Version</dt>
              <dd>{`v${agent.version}`}</dd>
              <dt className="text-muted-foreground">Created by</dt>
              <dd>{nameOf(agent.createdBy)}</dd>
              <dt className="text-muted-foreground">Last edited by</dt>
              <dd>{nameOf(agent.editedBy)}</dd>
            </dl>
            {section("Instructions", <p className="text-sm whitespace-pre-line">{agent.instructions}</p>)}
            {agent.tools.length > 0 &&
              section("Tools", named(<Wrench aria-hidden className={iconClass} />, agent.tools))}
            {agent.skills.length > 0 &&
              section("Skills", named(<Sparkles aria-hidden className={iconClass} />, agent.skills))}
          </TabsContent>
          <TabsContent value="used-by" className="flex flex-col gap-3 pt-4">
            {roomsError !== null && (
              <LoadError message={roomsError} pending={roomsReading.pending} onRetry={roomsReading.retry} />
            )}
            {usedBy === 0 && <LibraryEmpty title="Not in a Room yet" description="Add it to a Room from the Room." />}
            {rooms !== null && rooms.rooms.length > 0 && (
              <ul aria-label="Rooms with this agent" className="flex flex-col border-t border-border">
                {rooms.rooms.map((room) => (
                  <li key={room.id} className="flex min-h-14 items-center border-b border-border px-4 text-sm">
                    <a
                      href={roomPath(room.id)}
                      onClick={(event) => {
                        event.preventDefault();
                        onOpenRoom(room.id);
                      }}
                      className="flex items-center gap-3 font-medium hover:underline"
                    >
                      <Hash aria-hidden className={iconClass} />
                      {room.name}
                    </a>
                  </li>
                ))}
              </ul>
            )}
            {rooms !== null && rooms.otherRooms > 0 && (
              <p className="text-sm text-muted-foreground">{othersText(rooms.otherRooms)}</p>
            )}
          </TabsContent>
        </Tabs>
      </div>
    </div>
  );
}
