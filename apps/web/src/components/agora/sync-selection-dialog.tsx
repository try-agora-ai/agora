import type { ConnectionChildListResponse, ConnectionRootListResponse, ConnectionSyncResponse } from "@agora/contracts";
import { Database, FileText, Folder, HardDrive, Search } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useReadSignal } from "@/hooks/use-read-signal.ts";
import {
  type ApiClient,
  type ApiFailure,
  fetchConnectionChildren,
  fetchConnectionRoots,
  selectConnectionRoots,
} from "@/lib/api.ts";
import { andList, type Connection, countText, PROVIDER_NAMES, rootsText } from "@/lib/connections.ts";
import { FormDialog } from "./form-dialog.tsx";
import { SyncOption } from "./sync-option.tsx";

type Root = ConnectionRootListResponse["roots"][number];
type Child = ConnectionChildListResponse["children"][number];

/** #298: what is under a node, once asked: its children, still on the way, or why not. */
type Opened = { kind: "loading" } | { kind: "children"; children: Child[] } | { kind: "error"; message: string };

/** A page of Notion, a folder or a shared drive of Drive open into what is under them; a database does not here. */
const opens = (kind: Root["kind"]) => kind !== "database";

const KINDS = {
  page: { icon: FileText, label: "Page" },
  database: { icon: Database, label: "Database" },
  folder: { icon: Folder, label: "Folder" },
  shared_drive: { icon: HardDrive, label: "Shared drive" },
} as const;

type Props = {
  client: ApiClient;
  connection: Connection;
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
  onClose: () => void;
  /** The selection was taken: the sync starts with this state. */
  onSaved: (sync: ConnectionSyncResponse) => void;
  /** #739: the end of a choice that syncs something leads to a Collection of it. */
  onCreateCollection: () => void;
};

/** "2 selected: 1 page and 1 database." */
const selectedText = (roots: Root[]) =>
  roots.length === 0 ? "Nothing selected." : `${countText(roots.length)} selected: ${rootsText(roots)}.`;

/**
 * pen.dev: Overlay / Dialog (Kind=Form, Size=Medium), "Choose what to sync from Notion" and "…from Google Drive"
 * (design/240-library-connections): the roots the Connection's account sees, with Library / Sync option. A root
 * syncs everything under it, also what is added there later (#2). A page, a folder or a shared drive opens into what
 * is under it, asked when opened (#298): shown as the root's choice holds it, and not chosen apart from the root, since
 * a selection is of roots. Mounted for one opening: what was picked does not outlive it.
 */
/** How long the dialog waits before it asks again for roots whose first read is under way (#318). */
const FIRST_READ_WAIT_MS = 1_000;

export function SyncSelectionDialog({
  client,
  connection,
  failureText,
  onSignedOut,
  onClose,
  onSaved,
  onCreateCollection,
}: Props) {
  const readSignal = useReadSignal(client, connection.id);
  const provider = PROVIDER_NAMES[connection.kind];
  const [roots, setRoots] = useState<Root[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reads, setReads] = useState(0);
  const [chosen, setChosen] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [opened, setOpened] = useState<ReadonlyMap<string, Opened>>(new Map());
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [saved, setSaved] = useState<ConnectionSyncResponse | null>(null);

  const unavailable = `${provider} didn't answer. Try again in a few minutes.`;

  useEffect(() => {
    const controller = new AbortController();
    // `reads` is what asks for the roots again, after "Try again" or while their first read is under way.
    void reads;
    let current = true;
    let again: ReturnType<typeof setTimeout> | undefined;
    void fetchConnectionRoots(client, connection.id, controller.signal).then((result) => {
      if (!current) return;
      // #318: Notion's roots are read in the background; until the first read ends there is nothing to choose from,
      // and the dialog waits to open, as it waits for any answer, instead of saying Notion shares nothing.
      if (result.ok && result.value.readAt === null && result.value.reading) {
        again = setTimeout(() => setReads((count) => count + 1), FIRST_READ_WAIT_MS);
        return;
      }
      if (result.ok) {
        setRoots(result.value.roots);
        setChosen(result.value.roots.filter((root) => root.selected).map((root) => root.id));
        setLoadError(null);
      } else if (result.failure === "unauthenticated") onSignedOut();
      else if (result.failure === "refused") {
        setLoadError(result.code === "source_unavailable" ? unavailable : "This Connection is no longer there.");
      } else setLoadError(failureText(result.failure));
    });
    return () => {
      controller.abort();
      current = false;
      clearTimeout(again);
    };
  }, [client, connection.id, failureText, onSignedOut, reads, unavailable]);

  // The dialog opens once there is something to show: the roots, or why not.
  if (roots === null && loadError === null) return null;

  const initial = roots?.filter((root) => root.selected).map((root) => root.id) ?? [];
  const dirty = chosen.length !== initial.length || chosen.some((id) => !initial.includes(id));
  // Taking out every root the Connection syncs is allowed (the API takes an empty selection): it stops the sync, and
  // the dialog says so in place of the count, on the button too.
  const stopping = chosen.length === 0 && initial.length > 0;
  const term = query.trim().toLowerCase();
  const shown = roots?.filter((root) => root.title.toLowerCase().includes(term)) ?? [];
  const account = connection.account.email ?? connection.account.name ?? "the connected account";
  const tail =
    connection.kind === "notion"
      ? `Only what ${account} can see in Notion shows here; share more with it in Notion to add it.`
      : // Founder's decision (#257, 2026-10-20): in Drive only folders can be roots, never a loose file of My Drive.
        "Only folders and shared drives can be chosen: files at the top of My Drive aren't synced, so put them in a folder. Docs, Sheets, Slides, PDF, DOCX, PPTX, TXT, MD and CSV are synced; other files are skipped.";

  async function expand(node: { id: string; kind: Root["kind"] }) {
    const open = !expanded.has(node.id);
    setExpanded((shown) => {
      const next = new Set(shown);
      if (open) next.add(node.id);
      else next.delete(node.id);
      return next;
    });
    if (!open || opened.has(node.id)) return;
    setOpened((known) => new Map(known).set(node.id, { kind: "loading" }));
    const result = await fetchConnectionChildren(client, connection.id, node, readSignal());
    let answer: Opened;
    if (result.ok) answer = { kind: "children", children: result.value.children };
    else if (result.failure === "unauthenticated") {
      onSignedOut();
      return;
    } else if (result.failure === "refused") {
      const message =
        result.code === "source_unavailable" ? unavailable : `${provider} no longer shares this with Agora.`;
      answer = { kind: "error", message };
    } else answer = { kind: "error", message: failureText(result.failure) };
    setOpened((known) => new Map(known).set(node.id, answer));
  }

  /** What is under an open node, each as its root's choice holds it, deeper as each opens. */
  function under(id: string, chosenRoot: boolean, depth: number) {
    if (!expanded.has(id)) return undefined;
    const open = opened.get(id);
    if (open === undefined || open.kind === "loading") {
      return (
        <p
          className="py-1 text-13 leading-normal text-muted-foreground"
          style={{ paddingLeft: `${32 + depth * 16}px` }}
        >
          Loading…
        </p>
      );
    }
    if (open.kind === "error") {
      return (
        <p
          role="alert"
          className="py-1 text-13 leading-normal text-destructive"
          style={{ paddingLeft: `${32 + depth * 16}px` }}
        >
          {open.message}
        </p>
      );
    }
    if (open.children.length === 0) {
      return (
        <p
          className="py-1 text-13 leading-normal text-muted-foreground"
          style={{ paddingLeft: `${32 + depth * 16}px` }}
        >
          Nothing inside.
        </p>
      );
    }
    return (
      <ul>
        {open.children.map((child) => (
          <SyncOption
            key={child.id}
            name={child.title}
            kind={KINDS[child.kind].label}
            icon={KINDS[child.kind].icon}
            state={chosenRoot ? "checked" : "unchecked"}
            included
            onToggle={() => undefined}
            depth={depth}
            expanded={opens(child.kind) ? expanded.has(child.id) : null}
            onExpand={() => void expand(child)}
          >
            {under(child.id, chosenRoot, depth + 1)}
          </SyncOption>
        ))}
      </ul>
    );
  }

  function toggle(id: string) {
    setChosen((picked) => (picked.includes(id) ? picked.filter((other) => other !== id) : [...picked, id]));
  }

  async function submit() {
    setSubmitting(true);
    setSubmitError(null);
    const result = await selectConnectionRoots(client, connection.id, chosen);
    if (result.ok) {
      // Stopping the sync leaves nothing to gather in a Collection.
      if (stopping) onSaved(result.value);
      else setSaved(result.value);
      return;
    }
    setSubmitting(false);
    if (result.failure === "unauthenticated") onSignedOut();
    else if (result.failure === "refused") {
      setSubmitError(
        result.code === "node_not_found"
          ? `Something you chose is no longer shared with Agora in ${provider}. Close and choose again.`
          : result.code === "source_unavailable"
            ? unavailable
            : "This Connection is no longer there.",
      );
    } else setSubmitError(failureText(result.failure));
  }

  if (saved !== null) {
    // #739 (journeys J2, C4): the end of the choice, which a Collection needs before Rooms and agents search it.
    return (
      <FormDialog
        open
        onClose={() => onSaved(saved)}
        title={`Syncing from ${provider}`}
        description="Agora is syncing what you chose. Rooms and agents search it once it is in a Collection."
        submitLabel="Create a Collection from it"
        cancelLabel="Not now"
        onSubmit={onCreateCollection}
        submittingText=""
        submitting={false}
        dirty={false}
        submitError={null}
      >
        <p className="text-13 leading-normal text-muted-foreground">
          {`A Collection of it starts with ${andList(
            (roots ?? []).filter((root) => chosen.includes(root.id)).map((root) => root.title),
          )} picked. You can add from other Connections there.`}
        </p>
      </FormDialog>
    );
  }

  return (
    <FormDialog
      open
      size="medium"
      onClose={onClose}
      title={`Choose what to sync from ${provider}`}
      description={`Agora syncs what you choose with everything under it, and keeps up with changes, also with ${connection.kind === "notion" ? "pages" : "files"} added there later.`}
      submitLabel={stopping ? "Stop syncing" : "Start syncing"}
      onSubmit={submit}
      submittingText={stopping ? "Stopping the sync…" : "Starting the sync…"}
      submitting={submitting}
      dirty={dirty}
      submitError={submitError}
      submitDisabled={roots === null || (chosen.length === 0 && !stopping)}
    >
      {roots === null ? (
        <div role="alert" className="flex flex-col items-start gap-3 text-13 leading-normal text-destructive">
          {loadError}
          <Button type="button" variant="outline" onClick={() => setReads((count) => count + 1)}>
            Try again
          </Button>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <div className="relative">
            <Search aria-hidden className="absolute top-2.5 left-3 size-4 text-muted-foreground" />
            <Input
              type="search"
              aria-label={
                connection.kind === "notion" ? "Search pages and databases" : "Search folders and shared drives"
              }
              placeholder={
                connection.kind === "notion" ? "Search pages and databases" : "Search folders and shared drives"
              }
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              className="pl-9"
            />
          </div>
          {roots.length === 0 ? (
            <p className="rounded-lg border border-border p-3 text-13 leading-normal text-muted-foreground">
              {connection.kind === "notion"
                ? `${provider} shares nothing with ${account} yet. Share pages with it in Notion, then come back.`
                : `${account} sees no folders or shared drives in Google Drive yet.`}
            </p>
          ) : (
            <ul
              aria-label={`What ${provider} shares`}
              className="flex max-h-80 flex-col overflow-y-auto rounded-lg border border-border p-1"
            >
              {shown.map((root) => (
                <SyncOption
                  key={root.id}
                  name={root.title}
                  kind={KINDS[root.kind].label}
                  icon={KINDS[root.kind].icon}
                  state={chosen.includes(root.id) ? "checked" : "unchecked"}
                  included={false}
                  onToggle={() => toggle(root.id)}
                  depth={0}
                  expanded={opens(root.kind) ? expanded.has(root.id) : null}
                  onExpand={() => void expand(root)}
                >
                  {under(root.id, chosen.includes(root.id), 1)}
                </SyncOption>
              ))}
              {shown.length === 0 && (
                <li className="p-2 text-13 leading-normal text-muted-foreground">Nothing matches "{query.trim()}".</li>
              )}
            </ul>
          )}
          {stopping ? (
            <p className="text-13 leading-normal text-destructive">
              {`Nothing selected. Saving stops the sync, and agents no longer find what was synced from ${provider}.`}
            </p>
          ) : (
            <p className="text-13 leading-normal text-muted-foreground">
              {selectedText(roots.filter((root) => chosen.includes(root.id)))} {tail}
            </p>
          )}
        </div>
      )}
    </FormDialog>
  );
}
