import { KeyRound, LogIn, Plus, Wrench } from "lucide-react";
import { type ReactNode, useCallback, useState } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useReadRetry } from "@/hooks/use-read-retry.ts";
import { type ApiClient, type ApiFailure, fetchTools } from "@/lib/api.ts";
import {
  accountText,
  goReconnectTool,
  markOf,
  operationsText,
  refusedText,
  type Tool,
  toolConnectedText,
  toolReturnErrorText,
} from "@/lib/tools.ts";
import { AddToolDialog } from "./add-tool-dialog.tsx";
import { LoadError } from "./load-error.tsx";
import { Notice } from "./notice.tsx";
import { ReplaceTokenDialog } from "./replace-token-dialog.tsx";
import { ToolRow } from "./tool-row.tsx";
import { WorkEmptyState } from "./work-empty-state.tsx";

type Props = {
  client: ApiClient;
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
  onOpenTool: (toolId: string) => void;
  /** #622: leaves the web for the sign-in at a Tool's server. */
  navigate: (url: string) => void;
  /** #622: the code of why a sign-in that came back here changed nothing. */
  returnError: string | null;
  /** The connection band, under the header (#121). */
  banner?: ReactNode;
};

/**
 * Library → Tools (#390), as `tools.pen` draws it (design/379-tools): each Tool with who connected it, its audience,
 * how many of its operations only read and its state; or the empty state. Only an Owner reaches it.
 */
export function ToolList({ client, failureText, onSignedOut, onOpenTool, navigate, returnError, banner }: Props) {
  const [tools, setTools] = useState<Tool[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const now = new Date();
  const [adding, setAdding] = useState(false);
  // The Tool whose token is being replaced, from its row (design/379-tools, Needs reconnecting).
  const [replacing, setReplacing] = useState<Tool | null>(null);
  // #622: why a Reconnect could not leave for the server's sign-in.
  const [reconnectError, setReconnectError] = useState<string | null>(null);

  async function reconnect(tool: Tool) {
    setReconnectError(await goReconnectTool(client, tool, { navigate, onSignedOut, failureText }));
  }

  const reading = useReadRetry(
    useCallback((signal: AbortSignal) => fetchTools(client, signal), [client]),
    (result) => {
      if (result.ok) {
        setTools(result.value.tools);
        setLoadError(null);
      } else if (result.failure === "unauthenticated") onSignedOut();
      else setLoadError(result.failure === "refused" ? result.message : failureText(result.failure));
    },
  );
  const load = reading.load;

  const addTool = (
    <Button onClick={() => setAdding(true)}>
      <Plus aria-hidden />
      Add tool
    </Button>
  );
  return (
    <div className="flex h-svh flex-col gap-5 px-7 pt-4 pb-5">
      <header className="flex items-center gap-6">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h1 className="truncate text-lg leading-normal font-semibold">Tools</h1>
          <p className="text-sm leading-normal text-muted-foreground">
            Let agents read and act in other apps through an MCP server and a shared account. A tool works only in the
            Rooms its audience allows, and every operation not marked Read waits for someone in the Room to approve it.
          </p>
        </div>
        {tools !== null && tools.length > 0 && addTool}
      </header>
      {banner}
      {returnError !== null && <Notice>{toolReturnErrorText(returnError)}</Notice>}
      {reconnectError !== null && <Notice>{reconnectError}</Notice>}
      {loadError !== null && <LoadError message={loadError} pending={reading.pending} onRetry={reading.retry} />}
      {tools === null && loadError === null && <Skeleton className="h-18" />}
      {tools !== null && tools.length === 0 && (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center">
          <WorkEmptyState
            icon={Wrench}
            title="No tools yet"
            description="Connect Linear or another MCP server with a shared account. Then choose who can use it, and which of its operations only read."
          >
            {addTool}
          </WorkEmptyState>
        </div>
      )}
      {tools !== null && tools.length > 0 && (
        <ul aria-label="Tools" className="flex flex-col rounded-lg border border-border p-1">
          {tools.map((tool) => (
            <ToolRow
              key={tool.id}
              provider={markOf(tool.serverUrl)}
              name={tool.name}
              meta={toolConnectedText(tool)}
              audience={tool.audience?.name ?? null}
              account={accountText(tool)}
              state={tool.needsReconnecting ? "needs-reconnecting" : "active"}
              detail={tool.needsReconnecting ? refusedText(tool, now) : operationsText(tool)}
              action={
                tool.needsReconnecting && tool.authMethod === "oauth" ? (
                  // #624: a personal Tool is reconnected from its page, which says what it does to everyone's accounts.
                  <Button
                    onClick={() => (tool.accountMode === "personal" ? onOpenTool(tool.id) : void reconnect(tool))}
                  >
                    <LogIn aria-hidden />
                    Reconnect
                  </Button>
                ) : tool.needsReconnecting ? (
                  <Button onClick={() => setReplacing(tool)}>
                    <KeyRound aria-hidden />
                    Replace token
                  </Button>
                ) : (
                  <Button variant="outline" onClick={() => onOpenTool(tool.id)}>
                    Manage
                  </Button>
                )
              }
            />
          ))}
        </ul>
      )}
      {replacing !== null && (
        <ReplaceTokenDialog
          client={client}
          tool={replacing}
          mode="replace"
          failureText={failureText}
          onSignedOut={onSignedOut}
          onClose={() => setReplacing(null)}
          onReplaced={(next) => {
            setReplacing(null);
            setTools((listed) => listed?.map((each) => (each.id === next.id ? next : each)) ?? null);
          }}
        />
      )}
      {adding && (
        <AddToolDialog
          client={client}
          navigate={navigate}
          onOpenTool={onOpenTool}
          failureText={failureText}
          onSignedOut={onSignedOut}
          onClose={() => {
            setAdding(false);
            void load();
          }}
          onAdded={() => {
            setAdding(false);
            void load();
          }}
        />
      )}
    </div>
  );
}
