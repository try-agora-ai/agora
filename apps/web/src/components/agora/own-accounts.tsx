import type { OwnToolAccountListResponse, RoomResponse } from "@agora/contracts";
import { KeyRound, LogIn, Unplug } from "lucide-react";
import { type ReactNode, useCallback, useState } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useReadRetry } from "@/hooks/use-read-retry.ts";
import {
  type ApiClient,
  type ApiFailure,
  disconnectOwnToolAccount,
  fetchOwnTools,
  fetchRoom,
  startOwnToolAccount,
} from "@/lib/api.ts";
import { roomPath } from "@/lib/route.ts";
import { dateText, markOf, type ToolReturn, toolReturnErrorText } from "@/lib/tools.ts";
import { Badge } from "./badge.tsx";
import { LoadError } from "./load-error.tsx";
import { Notice } from "./notice.tsx";
import { ProviderMark } from "./provider-mark.tsx";
import { WorkEmptyState } from "./work-empty-state.tsx";

type OwnTool = OwnToolAccountListResponse["tools"][number];

type Props = {
  client: ApiClient;
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
  /** Leaves the web for the sign-in at a Tool's server. */
  navigate: (url: string) => void;
  /** What the return of the person's own sign-in said, on this page. */
  toolReturn: ToolReturn | null;
  /** The connection band, under the header (#121). */
  banner?: ReactNode;
};

/**
 * #624 (ADR-0078, ADR-0079: Dust asks each person to connect their own account): My accounts, the personal Tools of
 * the workspace the person may use, each with their own account connected or not. Nobody else sees these accounts,
 * the Owner included. What an agent reads with the account shows in the Room, which the page says.
 */
export function OwnAccounts({ client, failureText, onSignedOut, navigate, toolReturn, banner }: Props) {
  const [tools, setTools] = useState<OwnTool[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  // The Tool whose Connect or Disconnect is on its way: the others wait, so one click does one thing.
  const [busy, setBusy] = useState<string | null>(null);
  // #626 review (N1): the run that went on with the account just connected, and its Room once read: `null` when it
  // could not be.
  const resumed = toolReturn?.kind === "connected" ? toolReturn.resumed : undefined;
  const resumedRoomId = resumed?.roomId;
  const [resumedRoom, setResumedRoom] = useState<RoomResponse | null | undefined>(undefined);

  const reading = useReadRetry(
    useCallback((signal: AbortSignal) => fetchOwnTools(client, signal), [client]),
    (result) => {
      if (result.ok) {
        setTools(result.value.tools);
        setLoadError(null);
        if (resumedRoomId)
          void fetchRoom(client, resumedRoomId).then((read) => setResumedRoom(read.ok ? read.value : null));
      } else if (result.failure === "unauthenticated") onSignedOut();
      else setLoadError(result.failure === "refused" ? result.message : failureText(result.failure));
    },
  );

  async function connect(tool: OwnTool) {
    setBusy(tool.toolId);
    setActionError(null);
    const result = await startOwnToolAccount(client, tool.toolId);
    if (result.ok) return navigate(result.value.authorizationUrl);
    setBusy(null);
    if (result.failure === "unauthenticated") return onSignedOut();
    setActionError(
      result.failure === "refused"
        ? `${tool.name} can't be connected right now. Try again in a few minutes.`
        : failureText(result.failure),
    );
  }

  async function disconnect(tool: OwnTool) {
    setBusy(tool.toolId);
    setActionError(null);
    const result = await disconnectOwnToolAccount(client, tool.toolId);
    setBusy(null);
    if (result.ok) {
      setTools(
        (listed) =>
          listed?.map((each) => (each.toolId === tool.toolId ? { ...each, connectedAt: null } : each)) ?? null,
      );
      return;
    }
    if (result.failure === "unauthenticated") return onSignedOut();
    setActionError(`Your account on ${tool.name} couldn't be disconnected. Try again in a few minutes.`);
  }

  const returned =
    toolReturn !== null && toolReturn.kind !== "error"
      ? tools?.find((each) => each.toolId === toolReturn.toolId)
      : undefined;

  return (
    <div className="flex h-svh flex-col gap-5 px-7 pt-4 pb-5">
      <header className="flex flex-col gap-1">
        <h1 className="text-lg leading-normal font-semibold">My accounts</h1>
        <p className="text-sm leading-normal text-muted-foreground">
          Some tools act with each person's own account. Connect yours, and agents use it when you ask them. Only you
          see it, but what agents read with it shows in the Room for everyone there.
        </p>
      </header>
      {banner}
      {toolReturn?.kind === "error" && <Notice>{toolReturnErrorText(toolReturn.code)}</Notice>}
      {returned && <Notice variant="info">{`Your account on ${returned.name} is connected.`}</Notice>}
      {resumed && resumedRoom !== undefined && <ResumedNote resumed={resumed} room={resumedRoom} />}
      {actionError !== null && <Notice>{actionError}</Notice>}
      {loadError !== null && <LoadError message={loadError} pending={reading.pending} onRetry={reading.retry} />}
      {tools === null && loadError === null && <Skeleton className="h-18" />}
      {tools !== null && tools.length === 0 && (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center">
          <WorkEmptyState
            icon={KeyRound}
            title="No accounts to connect"
            description="When an Owner adds a tool that acts with each person's own account, you connect yours here."
          />
        </div>
      )}
      {tools !== null && tools.length > 0 && (
        <ul aria-label="My accounts" className="flex flex-col rounded-lg border border-border p-1">
          {tools.map((tool) => (
            <li
              key={tool.toolId}
              aria-label={tool.name}
              className="flex min-h-18 items-center gap-4 rounded-md px-4 py-3"
            >
              <ProviderMark provider={markOf(tool.serverUrl)} />
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="truncate text-sm leading-normal font-semibold">{tool.name}</span>
                <span className="text-13 leading-5 text-muted-foreground">
                  {tool.audience === null ? "Every Room of the workspace" : `Rooms that have ${tool.audience.name}`}
                </span>
              </div>
              <div className="flex w-46 shrink-0 flex-col items-start gap-1">
                {tool.connectedAt === null ? (
                  <Badge variant="secondary">Not connected</Badge>
                ) : tool.needsReconnecting ? (
                  <>
                    {/* #625: a run's server refused this account: agents can't act as the person until they connect. */}
                    <Badge variant="destructive">Needs reconnecting</Badge>
                    <span className="text-xs leading-normal text-muted-foreground">Agents can't use it as you</span>
                  </>
                ) : (
                  <>
                    <Badge variant="secondary">Connected</Badge>
                    <span className="text-xs leading-normal text-muted-foreground">
                      {`Since ${dateText(new Date(tool.connectedAt))}`}
                    </span>
                  </>
                )}
              </div>
              <div className="flex min-w-36 shrink-0 justify-end gap-2">
                {tool.connectedAt === null || tool.needsReconnecting ? (
                  <>
                    {/* #625: an account to reconnect may also just leave. */}
                    {tool.needsReconnecting && (
                      <Button variant="outline" disabled={busy !== null} onClick={() => void disconnect(tool)}>
                        <Unplug aria-hidden />
                        Disconnect
                      </Button>
                    )}
                    <Button disabled={busy !== null} onClick={() => void connect(tool)}>
                      <LogIn aria-hidden />
                      {tool.connectedAt === null ? "Connect" : "Reconnect"}
                    </Button>
                  </>
                ) : (
                  <Button variant="outline" disabled={busy !== null} onClick={() => void disconnect(tool)}>
                    <Unplug aria-hidden />
                    Disconnect
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * #626 review (N1): where the run that waited for the account goes on, with the way back to its Room; by the names
 * the Room gives, or plainly when it could not be read or no longer has the agent.
 */
function ResumedNote({ resumed, room }: { resumed: { roomId: string; agentId: string }; room: RoomResponse | null }) {
  const roomName = room?.name;
  const named = new Map(room?.agents.map((agent) => [agent.agentId, `${agent.name} goes on in ${roomName}.`]));
  const text = named.get(resumed.agentId);
  return (
    <p role="note" className="flex gap-2 rounded-md bg-accent p-3 text-13 leading-normal text-foreground">
      <span className="min-w-0 flex-1">{text ?? "The run goes on in its Room."}</span>
      <a href={roomPath(resumed.roomId)} className="shrink-0 font-medium underline-offset-4 hover:underline">
        {text ? `Back to ${roomName}` : "Back to the Room"}
      </a>
    </p>
  );
}
