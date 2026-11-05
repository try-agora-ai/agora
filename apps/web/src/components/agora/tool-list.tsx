import { Building2, KeyRound, Layers, LogIn, Plus, Users } from "lucide-react";
import { type ReactNode, useCallback, useState } from "react";
import { Button } from "@/components/ui/button";
import { useReadRetry } from "@/hooks/use-read-retry.ts";
import { type ApiClient, type ApiFailure, fetchTools } from "@/lib/api.ts";
import { listMemory, useRemembered } from "@/lib/list-memory.ts";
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
import { LibraryEmpty } from "./library-empty.tsx";
import { LibraryFilters } from "./library-filters.tsx";
import { LibraryHeading } from "./library-heading.tsx";
import { LibraryListContent } from "./library-list-content.tsx";
import { LibraryRow } from "./library-row.tsx";
import { LibraryStatus } from "./library-status.tsx";
import { Notice } from "./notice.tsx";
import { ProviderMark } from "./provider-mark.tsx";
import { ReplaceTokenDialog } from "./replace-token-dialog.tsx";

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

// #476: the list of Tools as it showed last, at once on the next visit, while it is read again.
const remembered = listMemory<Tool[]>();

/** #427: the states a Tool of the list can be in, as the filters show them. */
const FILTERS = ["All", "Active", "Needs reconnecting"] as const;
type Filter = (typeof FILTERS)[number];
const shows = (filter: Filter, needsReconnecting: boolean) =>
  filter === "All" || (filter === "Needs reconnecting") === needsReconnecting;
const matches = (query: string, ...texts: string[]) => {
  const needle = query.trim().toLowerCase();
  return needle === "" || texts.some((text) => text.toLowerCase().includes(needle));
};

/**
 * Library → Tools (#390), in the Library's list (agora-design-system#8, #423, #427): each Tool with who connected it,
 * its audience, whose account agents act as, how many of its operations only read and its state, filtered by state and
 * searched; the row opens the Tool, and one that needs reconnecting offers it beside. Only an Owner reaches it.
 */
export function ToolList({ client, failureText, onSignedOut, onOpenTool, navigate, returnError, banner }: Props) {
  const [tools, setTools] = useRemembered(remembered);
  const [loadError, setLoadError] = useState<string | null>(null);
  const now = new Date();
  const [adding, setAdding] = useState(false);
  // The Tool whose token is being replaced, from its row (design/379-tools, Needs reconnecting).
  const [replacing, setReplacing] = useState<Tool | null>(null);
  // #622: why a Reconnect could not leave for the server's sign-in.
  const [reconnectError, setReconnectError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("All");
  const [query, setQuery] = useState("");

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
  const visible = (tool: Tool) =>
    shows(filter, tool.needsReconnecting) &&
    matches(query, tool.name, toolConnectedText(tool), tool.audience?.name ?? "Workspace", accountText(tool));
  const listed = (tools ?? []).filter(visible);
  return (
    <div className="flex h-svh flex-col overflow-y-auto px-7 pt-12 pb-8">
      <div className="mx-auto flex w-full max-w-230 flex-col gap-6">
        <LibraryHeading
          title="Tools"
          description="Connect an MCP server so agents can read and act in other apps."
          action={addTool}
        />
        {banner}
        {returnError !== null && <Notice>{toolReturnErrorText(returnError)}</Notice>}
        {reconnectError !== null && <Notice>{reconnectError}</Notice>}
        <LibraryFilters
          values={FILTERS}
          value={filter}
          onChange={setFilter}
          tabLabel="Tool states"
          query={query}
          onQuery={setQuery}
          placeholder="Search Tools…"
          searchLabel="Search Tools"
        />
        {tools === null || loadError !== null ? (
          <LibraryListContent noun="Tools" error={loadError} pending={reading.pending} onRetry={reading.retry} />
        ) : (
          <div className="flex flex-col">
            {listed.length > 0 ? (
              <ul aria-label="Tools" className="flex flex-col border-t border-border">
                {listed.map((tool) => (
                  <LibraryRow
                    key={tool.id}
                    title={tool.name}
                    stackColumns
                    description={toolConnectedText(tool)}
                    icon={<ProviderMark provider={markOf(tool.serverUrl)} />}
                    onOpen={() => onOpenTool(tool.id)}
                    columns={
                      <>
                        <span className="flex w-36 shrink-0 items-center gap-2 max-sm:w-full text-13 leading-5">
                          {tool.audience === null ? (
                            <Building2 aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                          ) : (
                            <Layers aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                          )}
                          <span className="min-w-0 flex-1 truncate max-sm:overflow-visible max-sm:wrap-anywhere max-sm:whitespace-normal">
                            {tool.audience?.name ?? "Workspace"}
                          </span>
                        </span>
                        {/* #622, #624: whose account agents act as; Personal says how many people connected theirs. */}{" "}
                        <span className="flex w-28 shrink-0 items-center gap-2 max-sm:w-full text-13 leading-5">
                          <Users aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                          {accountText(tool)}
                        </span>{" "}
                        <span className="flex w-46 shrink-0 flex-col items-end gap-0.5 text-right text-xs leading-5 text-muted-foreground max-sm:w-full max-sm:items-start max-sm:text-left">
                          <LibraryStatus tone={tool.needsReconnecting ? "attention" : "neutral"}>
                            {tool.needsReconnecting ? "Needs reconnecting" : "Active"}
                          </LibraryStatus>{" "}
                          {/* "Read" and "Needs approval" are the epic #4's words; the refusal's day stays (#405). */}
                          <span className="line-clamp-2 break-words max-sm:line-clamp-none">
                            {tool.needsReconnecting ? refusedText(tool, now) : operationsText(tool)}
                          </span>
                        </span>
                      </>
                    }
                    actions={
                      tool.needsReconnecting && tool.authMethod === "oauth" ? (
                        // #624: a personal Tool is reconnected from its page, which says what it does to everyone's accounts.
                        <Button
                          className="ml-2 max-sm:mb-3 max-sm:ml-4 max-sm:self-start"
                          onClick={() => (tool.accountMode === "personal" ? onOpenTool(tool.id) : void reconnect(tool))}
                        >
                          <LogIn aria-hidden />
                          Reconnect
                        </Button>
                      ) : tool.needsReconnecting ? (
                        <Button
                          className="ml-2 max-sm:mb-3 max-sm:ml-4 max-sm:self-start"
                          onClick={() => setReplacing(tool)}
                        >
                          <KeyRound aria-hidden />
                          Replace token
                        </Button>
                      ) : undefined
                    }
                  />
                ))}
              </ul>
            ) : tools.length === 0 ? (
              <LibraryEmpty title="No Tools yet" description="Nothing to show here yet." />
            ) : query.trim() !== "" ? (
              <LibraryEmpty title="No matching Tools" description="Try another name, account or audience.">
                <Button variant="outline" onClick={() => setQuery("")}>
                  Clear search
                </Button>
              </LibraryEmpty>
            ) : (
              <LibraryEmpty
                title="No Tools in this view"
                description="Choose All to see every Tool of the workspace."
              />
            )}
            <p role="status" className="mt-4.5 text-right text-xs leading-4.5 text-muted-foreground">
              {listed.length} {listed.length === 1 ? "Tool" : "Tools"}
            </p>
          </div>
        )}
      </div>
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
