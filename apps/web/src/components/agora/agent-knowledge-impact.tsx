import type { AgentKnowledgeImpactResponse } from "@agora/contracts";
import { useCallback, useState } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { useReadRetry } from "@/hooks/use-read-retry.ts";
import { type ApiClient, type ApiFailure, previewAgentKnowledgeImpact } from "@/lib/api.ts";
import { KnowledgeMissingAccess } from "./knowledge-missing-access.tsx";
import { LoadError } from "./load-error.tsx";

type Props = {
  client: ApiClient;
  agentId: string;
  agentName: string;
  collectionIds: string[];
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
};

export function AgentKnowledgeImpact({ client, agentId, agentName, collectionIds, failureText, onSignedOut }: Props) {
  const [impact, setImpact] = useState<AgentKnowledgeImpactResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reading = useReadRetry(
    useCallback(
      (signal: AbortSignal) => previewAgentKnowledgeImpact(client, agentId, collectionIds, signal),
      [client, agentId, collectionIds],
    ),
    (result) => {
      if (result.ok) setImpact(result.value);
      else if (result.failure === "unauthenticated") onSignedOut();
      else setError(failureText(result.failure));
    },
    true,
    () => {
      setImpact(null);
      setError(null);
    },
  );

  return (
    <section aria-label="Knowledge impact" className="flex flex-col gap-3">
      <h3 className="text-13 leading-5 font-medium">Who is affected</h3>
      <p className="text-13 leading-5 text-muted-foreground">
        Based on the proposed knowledge. No changes have been saved.
      </p>
      {error !== null ? (
        <LoadError
          message={error}
          onRetry={() => {
            setError(null);
            return reading.retry();
          }}
        />
      ) : impact === null ? (
        <div role="status">
          <span className="sr-only">Reading impact…</span>
          <Skeleton className="h-10" />
        </div>
      ) : (
        <>
          <p className="text-13 leading-5">
            {impact.rooms.length + impact.otherRooms === 0
              ? "No Room includes this agent yet."
              : `${impact.rooms.length + impact.otherRooms} ${impact.rooms.length + impact.otherRooms === 1 ? "Room includes" : "Rooms include"} ${agentName}.`}
          </p>
          {impact.rooms.length > 0 && (
            <ul aria-label="Rooms affected by proposed knowledge" className="flex flex-col gap-3">
              {impact.rooms.map((room) => (
                <li key={room.id} className="flex flex-col gap-1 text-13 leading-5 wrap-anywhere">
                  <span className="font-medium">{room.name}</span>
                  <p className="text-muted-foreground">{`Current: ${room.currentStatus === "active" ? "Active" : "Suspended"}`}</p>
                  <p>{`After saving: ${room.status === "active" ? "Active" : "Suspended"}`}</p>
                  <KnowledgeMissingAccess missing={room.missingAccess} />
                </li>
              ))}
            </ul>
          )}
          {impact.otherRooms > 0 && (
            <p className="text-13 leading-5 text-muted-foreground">{`${impact.otherRooms} other ${impact.otherRooms === 1 ? "Room" : "Rooms"} you're not in.`}</p>
          )}
        </>
      )}
    </section>
  );
}
