import type { CollectionListResponse, ToolCatalogResponse } from "@agora/contracts";
import { Plus, Search, Server, User, Users } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useReadRetry } from "@/hooks/use-read-retry.ts";
import {
  type ApiClient,
  type ApiFailure,
  changeToolAudience,
  classifyToolOperations,
  createTool,
  fetchCollections,
  fetchToolCatalog,
  retireTool,
  startToolOAuth,
} from "@/lib/api.ts";
import {
  ADDRESS_REFUSED_TEXT,
  audienceEffectText,
  goReconnectTool,
  serverRefusalOf,
  type Tool,
  unavailableText,
} from "@/lib/tools.ts";
import { cn } from "@/lib/utils.ts";
import { Badge } from "./badge.tsx";
import { DialogCloseButton, DialogSurface } from "./dialog-surface.tsx";
import { FilterSelect } from "./filter-select.tsx";
import { FormDialog } from "./form-dialog.tsx";
import { LoadError } from "./load-error.tsx";
import { Notice } from "./notice.tsx";
import { OperationRow } from "./operation-row.tsx";

type Props = {
  client: ApiClient;
  /** #622: leaves the web for the sign-in at the server. */
  navigate: (url: string) => void;
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
  onClose: () => void;
  /** The Tool was added, with its audience and the operations marked Read. */
  onAdded: () => void;
  /** #623: opens the page of a Tool the catalog shows as Connected. */
  onOpenTool: (toolId: string) => void;
};

type CatalogItem = ToolCatalogResponse["items"][number];
/** #623: a server of the catalog, or any other remote MCP server, by its address. */
type Chosen = { kind: "catalog"; item: CatalogItem } | { kind: "custom" };

type ConnectField = "name" | "serverUrl" | "token" | "accountName";
/** #622: sign in at the server with the shared account (OAuth), or paste a token of it. */
type Method = "oauth" | "api_key";
type Draft = Record<ConnectField, string>;
type Collections = CollectionListResponse["collections"];

const EMPTY: Draft = { name: "", serverUrl: "", token: "", accountName: "" };

const WORKSPACE = "workspace";

const FIELD_CLASS = "h-10 px-3 text-sm leading-normal aria-invalid:ring-0 md:text-sm";

// Each step sits from the top, not centered, so the catalog's search does not move as the list filters; below 900 high
// the dialog keeps its top and scrolls instead of leaving the screen.
const AT_40 = "top-10 max-h-[calc(100dvh-5rem)] translate-y-0 overflow-y-auto";

/** #623: the logo of a server of the catalog, copied from Dust (public/assets/providers/README.md); decorative. */
function CatalogMark({ id }: { id: string | null }) {
  if (id === null) {
    return (
      <span
        aria-hidden
        className="flex size-6 shrink-0 items-center justify-center rounded-md border border-border bg-muted text-muted-foreground"
      >
        <Server className="size-4" />
      </span>
    );
  }
  return <img src={`/assets/providers/${id}.svg`} alt="" className="size-6 shrink-0 rounded-md" />;
}

/**
 * "Add tool" (#390). #623, as Dust's Add tools (ADR-0079, J4): first the catalog, with a search and each server with its
 * logo, the ones installed Connected or to Reconnect, and the Custom MCP server. Then the server chosen is connected:
 * by signing in at it with the shared account (#622), or, as before, with its token, which the API checks while it
 * reads the operations before it keeps anything (ADR-0063); then the audience and which operations only read, every
 * one starting Needs approval (P7). Leaving that last step removes the Tool, so nobody keeps one half set up. Signing
 * in leaves the web, and the server's return lands on the Tool, which is set up on its page.
 */
export function AddToolDialog(props: Props) {
  const [chosen, setChosen] = useState<Chosen | null>(null);
  const [tool, setTool] = useState<Tool | null>(null);
  if (tool !== null) {
    const { client, failureText, onSignedOut, onClose, onAdded } = props;
    return (
      <SetUpStep
        client={client}
        tool={tool}
        failureText={failureText}
        onSignedOut={onSignedOut}
        onClose={onClose}
        onAdded={onAdded}
      />
    );
  }
  // #708: the server chosen is configured in a dialog over the catalog, which stays as it was.
  return (
    <>
      <CatalogStep {...props} onChoose={setChosen} />
      {chosen !== null && (
        <ConnectStep {...props} chosen={chosen} onBack={() => setChosen(null)} onConnected={setTool} />
      )}
    </>
  );
}

/** "1 tool", "10 tools": how many the search shows. */
const shownText = (count: number) => `${count} ${count === 1 ? "tool" : "tools"}`;

/** #623: the catalog, searched by name and description. */
function CatalogStep({
  client,
  navigate,
  failureText,
  onSignedOut,
  onClose,
  onOpenTool,
  onChoose,
}: Props & { onChoose: (chosen: Chosen) => void }) {
  const [items, setItems] = useState<CatalogItem[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [reconnectError, setReconnectError] = useState<string | null>(null);
  // The sign-in a Reconnect is opening: the catalog waits for it, so a second click starts no second one.
  const [reconnecting, setReconnecting] = useState<string | null>(null);
  const reading = useReadRetry(
    useCallback((signal: AbortSignal) => fetchToolCatalog(client, signal), [client]),
    (result) => {
      if (result.ok) {
        setItems(result.value.items);
        setLoadError(null);
      } else if (result.failure === "unauthenticated") onSignedOut();
      else setLoadError(result.failure === "refused" ? result.message : failureText(result.failure));
    },
  );

  const words = query.trim().toLowerCase();
  const visible = (items ?? []).filter((item) => `${item.name} ${item.description}`.toLowerCase().includes(words));
  // #708: the server not set up for signing in that was clicked, which the catalog says why.
  const [notSetUp, setNotSetUp] = useState<CatalogItem | null>(null);

  async function reconnect(item: CatalogItem, toolId: string) {
    if (reconnecting !== null) return;
    setReconnecting(item.id);
    setReconnectError(null);
    const failure = await goReconnectTool(
      client,
      { id: toolId, name: item.name },
      { navigate, onSignedOut, failureText },
    );
    // Gone to the server's sign-in, the page leaves; a failure lets the Owner try again.
    if (failure !== null) setReconnecting(null);
    setReconnectError(failure);
  }

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      {/* #708, as Dust's Add tools: wide, the search with Add MCP server beside it, and only the X to close. */}
      <DialogSurface size="medium" className="top-10 max-h-[calc(100dvh-5rem)] translate-y-0 gap-0 p-0 sm:max-w-190">
        <DialogHeader className="px-6 pt-6 pr-14">
          <DialogTitle className="text-lg leading-5.5 font-semibold">Add tools</DialogTitle>
          <DialogDescription className="sr-only">
            Connect an app your workspace uses. Agents act in it only in the Rooms you choose.
          </DialogDescription>
        </DialogHeader>
        <div className="flex items-center gap-3 border-b border-border px-6 pt-4 pb-5">
          <div className="flex h-10 min-w-0 flex-1 items-center gap-2 rounded-lg border border-border px-3 text-muted-foreground focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-ring">
            <Search aria-hidden className="size-4 shrink-0" />
            <Input
              type="search"
              aria-label="Search tools"
              placeholder="Search tools…"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              className="h-9 min-w-0 border-0 bg-transparent p-0 text-sm text-foreground shadow-none focus-visible:ring-0 [&::-webkit-search-cancel-button]:appearance-none"
            />
          </div>
          {/* Any remote MCP server, by its address: the Custom MCP server of #623. */}
          <Button type="button" variant="outline" className="h-10" onClick={() => onChoose({ kind: "custom" })}>
            <Plus aria-hidden />
            Add MCP server
          </Button>
        </div>
        <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-6 py-5">
          {reconnectError !== null && <Notice>{reconnectError}</Notice>}
          {notSetUp !== null && (
            <Notice>{`${notSetUp.name} isn't set up for signing in yet. Ask whoever runs Agora to register it, or add it with Add MCP server and a token.`}</Notice>
          )}
          {loadError !== null && <LoadError message={loadError} pending={reading.pending} onRetry={reading.retry} />}
          {items === null && loadError === null && <Skeleton className="h-40" />}
          {items !== null && (
            <ul aria-label="Catalog" className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              {visible.map((item) => {
                const { tool } = item;
                const head = (
                  <span className="flex w-full min-w-0 items-center gap-2">
                    <CatalogMark id={item.id} />
                    <span className="min-w-0 flex-1 truncate text-sm leading-normal font-medium">{item.name}</span>
                    {tool !== null && !tool.needsReconnecting && <Badge variant="secondary">Connected</Badge>}
                    {tool?.needsReconnecting && (
                      <Badge variant="destructive">
                        {/* #623: one connected with a token takes a new one on its page, as the list says. */}
                        {tool.authMethod === "oauth" ? "Reconnect" : "Replace token"}
                      </Badge>
                    )}
                    {tool === null && !item.available && <Badge variant="secondary">Not set up</Badge>}
                  </span>
                );
                const description = (
                  <span className="line-clamp-3 text-xs leading-normal text-muted-foreground">{item.description}</span>
                );
                return (
                  <li key={item.id} aria-label={item.name}>
                    {tool === null && !item.available ? (
                      // #708: dimmed, with only its badge; why it is not set up shows on a click.
                      <button
                        type="button"
                        className="flex h-30 w-full cursor-pointer flex-col items-start gap-2 rounded-lg border border-border p-3 text-left opacity-60 hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50"
                        onClick={() => setNotSetUp(item)}
                      >
                        {head}
                        {description}
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={reconnecting !== null}
                        aria-busy={reconnecting === item.id}
                        className="flex h-30 w-full cursor-pointer flex-col items-start gap-2 rounded-lg border border-border p-3 text-left hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-default disabled:opacity-70"
                        onClick={() => {
                          if (tool === null) onChoose({ kind: "catalog", item });
                          else if (tool.needsReconnecting && tool.authMethod === "oauth") void reconnect(item, tool.id);
                          // Connected, or to reconnect with a new token: its page, with Replace token.
                          else onOpenTool(tool.id);
                        }}
                      >
                        {head}
                        {description}
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {/* #623: what the search leaves, said to a screen reader as it changes. */}
          {items !== null &&
            (visible.length === 0 ? (
              <p role="status" className="text-sm leading-normal text-muted-foreground">
                {`No tool matches "${query.trim()}".`}
              </p>
            ) : (
              <p role="status" className="sr-only">
                {shownText(visible.length)}
              </p>
            ))}
        </div>
        <DialogCloseButton />
      </DialogSurface>
    </Dialog>
  );
}

/** The server chosen, connected by signing in at it or with its token. */
function ConnectStep({
  client,
  navigate,
  failureText,
  onSignedOut,
  chosen,
  onBack,
  onConnected,
}: Omit<Props, "onClose" | "onAdded"> & { chosen: Chosen; onBack: () => void; onConnected: (tool: Tool) => void }) {
  const [method, setMethod] = useState<Method>("oauth");
  // #624 (ADR-0078): signed in, the account agents act as is the shared one, or each person's own.
  const [personal, setPersonal] = useState(false);
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [errors, setErrors] = useState<Partial<Record<ConnectField, string>>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const item = chosen.kind === "catalog" ? chosen.item : null;
  const name = item ? item.name : draft.name.trim();
  const serverUrl = item ? item.serverUrl : draft.serverUrl.trim();
  // Linear calls its token an API key (design/379-tools, "Textos").
  const tokenName = item?.id === "linear" ? "API key" : "token";
  const named = name === "" ? "the server" : name;

  function change(key: ConnectField, value: string) {
    setDraft((current) => ({ ...current, [key]: value }));
    setErrors((current) => ({ ...current, [key]: undefined }));
  }

  function failed(failure: Exclude<ApiFailure, "unauthenticated"> | "unauthenticated") {
    if (failure === "unauthenticated") onSignedOut();
    else setSubmitError(failureText(failure));
  }

  /** The address refused: on its field for a server typed, above the actions for one of the catalog. */
  function addressRefused() {
    if (item) setSubmitError(ADDRESS_REFUSED_TEXT);
    else setErrors({ serverUrl: ADDRESS_REFUSED_TEXT });
  }

  /** #622: the API keeps what was asked, the vault starts the sign-in, and the browser goes to the server. */
  async function signIn() {
    setSubmitting(true);
    setSubmitError(null);
    const result = await startToolOAuth(client, {
      name,
      serverUrl,
      audience: null,
      accountMode: personal ? "personal" : "shared",
    });
    if (result.ok) return navigate(result.value.authorizationUrl);
    setSubmitting(false);
    if (result.failure !== "refused") return failed(result.failure);
    switch (result.code) {
      case "tool_server_refused":
        // The address the guard refused names its field; the sign-in another server than the catalog's says why.
        if (!result.message.startsWith("serverUrl:")) return setSubmitError(result.message);
        return addressRefused();
      case "tool_oauth_unavailable":
        setSubmitError(
          `${named} doesn't offer a sign-in Agora can use. Choose Use a token instead, and paste one of the shared account.`,
        );
        return;
      case "provider_unavailable":
        setSubmitError(`${named} or Agora didn't answer in time. Try again in a few minutes.`);
        return;
      default:
        setSubmitError(result.message);
    }
  }

  async function connect() {
    const missing: Partial<Record<ConnectField, string>> = {};
    if (!item && draft.name.trim() === "") missing.name = "Enter a name.";
    if (!item && draft.serverUrl.trim() === "") missing.serverUrl = "Enter the address.";
    if (method === "oauth") {
      setErrors(missing);
      if (Object.keys(missing).length === 0) await signIn();
      return;
    }
    if (draft.token.trim() === "") missing.token = `Paste the ${tokenName}.`;
    if (draft.accountName.trim() === "") missing.accountName = "Enter the account.";
    setErrors(missing);
    if (Object.keys(missing).length > 0) return;
    setSubmitting(true);
    setSubmitError(null);
    const result = await createTool(client, {
      name,
      serverUrl,
      token: draft.token.trim(),
      accountName: draft.accountName.trim(),
      audience: null,
    });
    setSubmitting(false);
    if (result.ok) {
      // The token goes with the first step: nothing keeps it once the server took it.
      setDraft((current) => ({ ...current, token: "" }));
      onConnected(result.value);
      return;
    }
    if (result.failure !== "refused") return failed(result.failure);
    switch (serverRefusalOf(result.code)) {
      case "token":
        // A refused token is taken out of its field, not given back (design/379-tools, decision 4).
        setDraft((current) => ({ ...current, token: "" }));
        setErrors({
          token: `${named} refused this ${tokenName}, so nothing was saved. Create a new one signed in as the dedicated account, and paste it here.`,
        });
        return;
      case "address":
        return addressRefused();
      case "unavailable":
        setSubmitError(unavailableText(serverUrl));
        return;
      default:
        setSubmitError(result.message);
    }
  }

  const hint = (key: ConnectField, text: string) => (
    <FieldDescription
      id={`tool-${key}-hint`}
      role={errors[key] === undefined ? undefined : "alert"}
      className={cn("text-xs leading-4", errors[key] !== undefined && "text-destructive")}
    >
      {errors[key] ?? text}
    </FieldDescription>
  );
  const field = (key: ConnectField, label: string, input: { placeholder?: string; type?: string }, text: string) => (
    <Field className="gap-1.5">
      <FieldLabel htmlFor={`tool-${key}`} className="text-13 leading-4.25 font-medium">
        {label}
      </FieldLabel>
      <Input
        id={`tool-${key}`}
        value={draft[key]}
        readOnly={submitting}
        onChange={(event) => change(key, event.target.value)}
        aria-invalid={errors[key] !== undefined}
        aria-describedby={`tool-${key}-hint`}
        autoComplete="off"
        spellCheck={false}
        className={FIELD_CLASS}
        {...input}
      />
      {hint(key, text)}
    </Field>
  );
  return (
    // #708, as Dust's Configure: a smaller dialog over the catalog, which Cancel goes back to.
    <FormDialog
      open
      onClose={onBack}
      title={item ? `Configure ${item.name}` : "Add MCP server"}
      description="How do you want to connect?"
      submitLabel="Set up connection"
      submittingLabel={method === "oauth" ? "Opening the sign-in…" : "Connecting…"}
      submittingText={
        method === "oauth"
          ? `Opening the sign-in of ${named}…`
          : `Checking the ${tokenName} and asking ${named} for its operations…`
      }
      onSubmit={connect}
      submitting={submitting}
      dirty={Object.values(draft).some((value) => value !== "")}
      submitError={submitError}
      size="medium"
    >
      <div className="flex flex-col gap-4">
        {item === null && (
          <div className="grid grid-cols-[11rem_1fr] gap-3">
            {field("name", "Name", {}, "What people see.")}
            {field("serverUrl", "Address", { type: "url" }, "The address of its remote MCP server.")}
          </div>
        )}
        {method === "oauth" ? (
          <>
            {/* #624 (ADR-0078): whose account agents act as, the shared one or each person's own. */}
            <fieldset className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <legend className="sr-only">Agents act as</legend>
              <label className="flex cursor-pointer flex-col gap-1.5 rounded-lg border border-border p-4 has-checked:border-primary has-checked:ring-1 has-checked:ring-primary">
                <span className="flex items-center gap-2 text-sm leading-normal font-medium text-primary">
                  <input
                    type="radio"
                    name="tool-account-mode"
                    checked={personal}
                    onChange={() => setPersonal(true)}
                    disabled={submitting}
                    className="sr-only"
                  />
                  <User aria-hidden className="size-4" />
                  Personal accounts
                </span>
                <span className="text-xs leading-normal text-muted-foreground">
                  Each person signs in with their own account in My accounts, and agents act as whoever asked them.
                </span>
              </label>
              <label className="flex cursor-pointer flex-col gap-1.5 rounded-lg border border-border p-4 has-checked:border-primary has-checked:ring-1 has-checked:ring-primary">
                <span className="flex items-center gap-2 text-sm leading-normal font-medium text-primary">
                  <input
                    type="radio"
                    name="tool-account-mode"
                    checked={!personal}
                    onChange={() => setPersonal(false)}
                    disabled={submitting}
                    className="sr-only"
                  />
                  <Users aria-hidden className="size-4" />
                  Shared account
                </span>
                <span className="text-xs leading-normal text-muted-foreground">
                  Everyone's agents use the account you sign in with here: a dedicated one, like agora-bot@acme.com.
                </span>
              </label>
            </fieldset>
            <Button
              type="button"
              variant="link"
              onClick={() => setMethod("api_key")}
              disabled={submitting}
              className="h-auto self-start p-0 text-13"
            >
              Use a token instead
            </Button>
          </>
        ) : (
          <>
            {field(
              "token",
              tokenName === "API key" ? "API key" : "Token",
              { type: "password", placeholder: `Paste the ${tokenName}` },
              `Create it in ${named}, signed in as a dedicated account. Agora keeps it in its vault and never shows it again.`,
            )}
            {field(
              "accountName",
              "Account",
              { placeholder: "agora-bot@acme.com" },
              `Whose token it is. People see it, so they know who acts in ${named}.`,
            )}
            <Button
              type="button"
              variant="link"
              onClick={() => setMethod("oauth")}
              disabled={submitting}
              className="h-auto self-start p-0 text-13"
            >
              Sign in instead
            </Button>
          </>
        )}
      </div>
    </FormDialog>
  );
}

/** The second step: the audience and the operations of the Tool Connect created. */
function SetUpStep({
  client,
  tool,
  failureText,
  onSignedOut,
  onClose,
  onAdded,
}: Omit<Props, "onClose" | "navigate" | "onOpenTool"> & { tool: Tool; onClose: () => void }) {
  const [collections, setCollections] = useState<Collections>([]);
  const [audience, setAudience] = useState(WORKSPACE);
  // What the API kept, not what the dialog started with: a retry after a failure sends the audience only if it differs.
  const [savedAudience, setSavedAudience] = useState(WORKSPACE);
  const [read, setRead] = useState<Set<string>>(new Set());
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    let current = true;
    void fetchCollections(client, controller.signal).then((result) => {
      if (current && result.ok) setCollections(result.value.collections);
    });
    return () => {
      controller.abort();
      current = false;
    };
  }, [client]);

  const chosen = collections.find((collection) => collection.id === audience) ?? null;
  const count = tool.operations.length;

  function settle(result: Awaited<ReturnType<typeof changeToolAudience>>): boolean {
    if (result.ok) return true;
    if (result.failure === "unauthenticated") onSignedOut();
    else setSubmitError(result.failure === "refused" ? result.message : failureText(result.failure));
    return false;
  }

  async function add() {
    setSubmitting(true);
    setSubmitError(null);
    if (audience !== savedAudience) {
      const saved = settle(
        await changeToolAudience(client, tool.id, chosen === null ? null : { collectionId: chosen.id }),
      );
      if (!saved) {
        setSubmitting(false);
        return;
      }
      setSavedAudience(audience);
    }
    const marked = [...read].map((name) => ({ name, access: "read" as const }));
    if (marked.length > 0 && !settle(await classifyToolOperations(client, tool.id, marked))) {
      setSubmitting(false);
      return;
    }
    setSubmitting(false);
    onAdded();
  }

  async function leave() {
    setSubmitting(true);
    await retireTool(client, tool.id);
    setSubmitting(false);
    onClose();
  }

  return (
    <FormDialog
      open
      onClose={() => void leave()}
      title={`Set up ${tool.name}`}
      description={`${tool.name} offers ${count} ${count === 1 ? "operation" : "operations"}. Choose where agents can use them and which ones only read.`}
      submitLabel="Add tool"
      submittingText={`Adding ${tool.name}…`}
      onSubmit={add}
      submitting={submitting}
      dirty
      submitError={submitError}
      size="medium"
      className={AT_40}
    >
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <span className="text-13 leading-4.25 font-medium">Audience</span>
          <FilterSelect
            label="Audience"
            width="w-full"
            separateFirst
            disabled={submitting}
            value={audience}
            options={[
              { value: WORKSPACE, name: "Workspace" },
              ...collections.map((collection) => ({ value: collection.id, name: collection.name })),
            ]}
            onChange={setAudience}
          />
          <p className="text-xs leading-normal text-muted-foreground">
            {audienceEffectText(tool.name, chosen === null ? null : { name: chosen.name })}
          </p>
        </div>
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-4">
            <span className="text-13 leading-4.25 font-medium">Operations</span>
            <span className="text-xs leading-4.25 text-muted-foreground">{`${read.size} of ${count} marked Read`}</span>
          </div>
          <p className="text-xs leading-normal text-muted-foreground">
            Every operation needs approval: someone in the Room approves each call before it runs. Mark as Read only the
            ones that just read. "Server: read-only" is what the server says about itself, a hint and not a guarantee.
          </p>
          <ul
            aria-label="Operations"
            className="flex max-h-74 flex-col overflow-y-auto rounded-lg border border-border p-1"
          >
            {tool.operations.map((operation) => (
              <OperationRow
                key={operation.name}
                name={operation.name}
                description={operation.description}
                access={read.has(operation.name) ? "read" : "write"}
                readOnlyHint={operation.readOnlyHint}
                disabled={submitting}
                onChange={(access) =>
                  setRead((current) => {
                    const next = new Set(current);
                    if (access === "read") next.add(operation.name);
                    else next.delete(operation.name);
                    return next;
                  })
                }
              />
            ))}
          </ul>
        </div>
      </div>
    </FormDialog>
  );
}
