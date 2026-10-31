import type { CollectionListResponse } from "@agora/contracts";
import { useEffect, useState } from "react";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  type ApiClient,
  type ApiFailure,
  changeToolAudience,
  classifyToolOperations,
  createTool,
  fetchCollections,
  retireTool,
  startToolOAuth,
} from "@/lib/api.ts";
import {
  ADDRESS_REFUSED_TEXT,
  audienceEffectText,
  LINEAR,
  serverRefusalOf,
  type Tool,
  unavailableText,
} from "@/lib/tools.ts";
import { cn } from "@/lib/utils.ts";
import { FilterSelect } from "./filter-select.tsx";
import { FormDialog } from "./form-dialog.tsx";
import { Notice } from "./notice.tsx";
import { OperationRow } from "./operation-row.tsx";
import { ServerOption } from "./server-option.tsx";

type Props = {
  client: ApiClient;
  /** #622: leaves the web for the sign-in at the server. */
  navigate: (url: string) => void;
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
  onClose: () => void;
  /** The Tool was added, with its audience and the operations marked Read. */
  onAdded: () => void;
};

type ConnectField = "name" | "serverUrl" | "token" | "accountName";
/** #622: sign in at the server with the shared account (OAuth), or paste a token of it. */
type Method = "oauth" | "api_key";
type Draft = Record<ConnectField, string>;
type Collections = CollectionListResponse["collections"];

const EMPTY: Draft = { name: "", serverUrl: "", token: "", accountName: "" };

const WORKSPACE = "workspace";

const FIELD_CLASS = "h-10 px-3 text-sm leading-normal aria-invalid:ring-0 md:text-sm";

// add.pen places each screen from the top, not centered: 88 with Linear chosen, 40 for the taller ones (another MCP
// server, the second step). Below 900 high the dialog keeps its top and scrolls instead of leaving the screen.
const AT_88 = "top-22 max-h-[calc(100dvh-7rem)] translate-y-0 overflow-y-auto";
const AT_40 = "top-10 max-h-[calc(100dvh-5rem)] translate-y-0 overflow-y-auto";

/**
 * "Add tool" (#390), as `add.pen` draws it (design/379-tools, decision 2 of the README: two steps). The first asks for
 * the server and the shared account; Connect has the API check the token and read the operations before it keeps
 * anything (ADR-0063), and the server's three refusals show here. The second asks for the audience and which operations
 * only read; every one starts Needs approval (P7). The Tool exists after Connect, for the whole workspace and with no
 * agent: leaving the second step removes it, so nobody keeps a Tool they did not finish setting up.
 *
 * #622 (ADR-0079, Dust's Add tools): the shared account signs in at the server by default, as Dust connects; the API
 * key stays as the other way. Signing in leaves the web, and the server's return lands on the Tool, which is set up on
 * its page.
 */
export function AddToolDialog({ client, navigate, failureText, onSignedOut, onClose, onAdded }: Props) {
  const [server, setServer] = useState<"linear" | "other">("linear");
  const [method, setMethod] = useState<Method>("oauth");
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [errors, setErrors] = useState<Partial<Record<ConnectField, string>>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [tool, setTool] = useState<Tool | null>(null);

  const linear = server === "linear";
  const name = linear ? LINEAR.name : draft.name.trim();
  const serverUrl = linear ? LINEAR.serverUrl : draft.serverUrl.trim();
  const tokenName = linear ? "API key" : "token";
  const named = name === "" ? "the server" : name;

  function change(key: ConnectField, value: string) {
    setDraft((current) => ({ ...current, [key]: value }));
    setErrors((current) => ({ ...current, [key]: undefined }));
  }

  function failed(failure: Exclude<ApiFailure, "unauthenticated"> | "unauthenticated") {
    if (failure === "unauthenticated") onSignedOut();
    else setSubmitError(failureText(failure));
  }

  /** #622: the API keeps what was asked, the vault starts the sign-in, and the browser goes to the server. */
  async function signIn() {
    setSubmitting(true);
    setSubmitError(null);
    const result = await startToolOAuth(client, { name, serverUrl, audience: null });
    if (result.ok) return navigate(result.value.authorizationUrl);
    setSubmitting(false);
    if (result.failure !== "refused") return failed(result.failure);
    switch (result.code) {
      case "tool_server_refused":
        // The address the guard refused names its field; the sign-in another server than the catalog's says why.
        if (!result.message.startsWith("serverUrl:")) return setSubmitError(result.message);
        if (linear) setSubmitError(ADDRESS_REFUSED_TEXT);
        else setErrors({ serverUrl: ADDRESS_REFUSED_TEXT });
        return;
      case "tool_oauth_unavailable":
        setSubmitError(
          `${named} doesn't offer a sign-in Agora can use. Choose API key, and paste a token of the shared account.`,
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
    if (!linear && draft.name.trim() === "") missing.name = "Enter a name.";
    if (!linear && draft.serverUrl.trim() === "") missing.serverUrl = "Enter the address.";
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
      setTool(result.value);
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
        if (linear) setSubmitError(ADDRESS_REFUSED_TEXT);
        else setErrors({ serverUrl: ADDRESS_REFUSED_TEXT });
        return;
      case "unavailable":
        setSubmitError(unavailableText(serverUrl));
        return;
      default:
        setSubmitError(result.message);
    }
  }

  if (tool !== null) {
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
    <FormDialog
      open
      onClose={onClose}
      title="Add tool"
      description="Connect an MCP server with a shared account: sign in at the server, or paste a token. Agora checks it with the server before it saves anything."
      submitLabel={method === "oauth" ? `Continue to ${named}` : "Connect"}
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
      className={linear ? AT_88 : AT_40}
    >
      <div className="flex flex-col gap-4">
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1.5 text-13 leading-4.25 font-medium">Server</legend>
          <ServerOption
            provider="linear"
            name={LINEAR.name}
            detail={LINEAR.serverUrl}
            selected={linear}
            onSelect={() => setServer("linear")}
            disabled={submitting}
          />
          <ServerOption
            provider="mcp_server"
            name="Other MCP server"
            detail="Any remote MCP server, by its https address"
            selected={!linear}
            onSelect={() => setServer("other")}
            disabled={submitting}
          />
        </fieldset>
        {!linear && (
          <div className="grid grid-cols-[11rem_1fr] gap-3">
            {field("name", "Name", {}, "What people see.")}
            {field("serverUrl", "Address", { type: "url" }, "The address of its remote MCP server.")}
          </div>
        )}
        <div className="flex flex-col gap-1.5">
          <span id="tool-method" className="text-13 leading-4.25 font-medium">
            Shared account
          </span>
          <Tabs value={method} onValueChange={(next) => setMethod(next === "api_key" ? "api_key" : "oauth")}>
            <TabsList aria-labelledby="tool-method" className="h-10">
              <TabsTrigger value="oauth" disabled={submitting} className="px-3">
                Sign in
              </TabsTrigger>
              <TabsTrigger value="api_key" disabled={submitting} className="px-3">
                API key
              </TabsTrigger>
            </TabsList>
          </Tabs>
        </div>
        {method === "oauth" && (
          <Notice variant="info">
            {`Continue to ${named} and sign in with a dedicated account, like agora-bot@acme.com, not your own: agents act in ${named} as that account, and the tool keeps working when people leave. Agora keeps the access in its vault and renews it.`}
          </Notice>
        )}
        {method === "api_key" &&
          field(
            "token",
            linear ? "API key" : "Token",
            { type: "password", placeholder: `Paste the ${tokenName}` },
            linear
              ? "Create it in Linear, signed in as the dedicated account. Agora keeps it in its vault and never shows it again."
              : "Agora keeps it in its vault and never shows it again.",
          )}
        {method === "api_key" && (
          <Notice variant="info">
            {`Use a dedicated account, like agora-bot@acme.com, not your own: agents act in ${named} as that account, and the tool keeps working when people leave.`}
          </Notice>
        )}
        {method === "api_key" &&
          field(
            "accountName",
            "Account",
            { placeholder: "agora-bot@acme.com" },
            `Whose token it is. People see it, so they know who acts in ${named}.`,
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
}: Omit<Props, "onClose" | "navigate"> & { tool: Tool; onClose: () => void }) {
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
