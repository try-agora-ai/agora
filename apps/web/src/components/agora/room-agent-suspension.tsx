import type { RoomAgentKnowledgeResponse } from "@agora/contracts";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { KnowledgeMissingAccess } from "./knowledge-missing-access.tsx";
import { Notice } from "./notice.tsx";

type Props = {
  agent: RoomAgentKnowledgeResponse["agents"][number];
  userId: string;
  onRequest?: (agentId: string) => Promise<string | null>;
};

export function RoomAgentSuspension({ agent, userId, onRequest }: Props) {
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const missing = agent.missingAccess.filter((person) => person.collections.length + person.hiddenCollectionCount > 0);
  const ownMissing = missing.some((person) => person.userId === userId);
  async function request(send: NonNullable<Props["onRequest"]>) {
    setSending(true);
    setError(null);
    const failure = await send(agent.agentId);
    setSending(false);
    setError(failure);
    setSent(failure === null);
  }
  return (
    <fieldset
      aria-label={`Access for ${agent.name}`}
      tabIndex={-1}
      onClickCapture={(event) => {
        // Keep owned focus here before the request disables or removes its button, never after an async answer.
        if (event.target === document.activeElement) event.currentTarget.focus();
      }}
      className="flex min-w-0 flex-col items-start gap-2"
    >
      {missing.length > 0 ? (
        <KnowledgeMissingAccess missing={missing} />
      ) : (
        <p className="text-13 leading-5 text-muted-foreground">
          No access is currently missing. The agent is still suspended.
        </p>
      )}
      {ownMissing && onRequest && !sent && (
        <Button variant="outline" size="sm" disabled={sending} onClick={() => void request(onRequest)}>
          {sending && <Spinner aria-hidden="true" />}
          Request access
        </Button>
      )}
      {sent && (
        <p role="status" className="text-13 leading-5">
          Access requested. An Owner will review your request.
        </p>
      )}
      {error && <Notice>{error}</Notice>}
    </fieldset>
  );
}
