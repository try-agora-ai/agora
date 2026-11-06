import { useState } from "react";
import { type Connection, PROVIDER_NAMES } from "@/lib/connections.ts";
import { Badge } from "./badge.tsx";
import { CatalogDialog } from "./catalog-dialog.tsx";
import { ProviderMark } from "./provider-mark.tsx";

type Kind = Connection["kind"];

/** A provider of the catalog, with its Connection if the workspace has one, and whether it is ready. */
type ConnectionChoice =
  | { kind: Kind; connection: Connection; ready: boolean }
  | { kind: Kind; connection: undefined; ready: false };

type Props = {
  /** Notion and Google Drive, each with how the workspace stands with it. */
  choices: ConnectionChoice[];
  onClose: () => void;
  /** A provider not connected yet, or a Connection that needs reconnecting: its dialog opens over the catalog. */
  onAuthorize: (choice: ConnectionChoice) => void;
  onOpenConnection: (connectionId: string) => void;
  onOpenFiles: () => void;
};

/** #738: one line on what each source holds, as Add tools says of each server. */
const DESCRIPTIONS: Record<Kind | "files", string> = {
  notion: "Pages and databases your workspace keeps in Notion.",
  google_drive: "Docs, Sheets, Slides and files in Google Drive and shared drives.",
  files: "Files you upload to Agora, for every Collection to use.",
};

/** A card of the catalog: a source, how the workspace stands with it, and what choosing it does. */
type Card = { key: Kind | "files"; name: string; state: "Connected" | "Reconnect" | undefined; open: () => void };

const LOOKS = { Connected: "secondary", Reconnect: "destructive" } as const;

/** "1 connection", "3 connections": how many the search shows. */
const shownText = (count: number) => `${count} ${count === 1 ? "connection" : "connections"}`;

/**
 * #738 (journeys J1, C1): Add Connection as Add tools (#717), in the same catalog dialog: a card for each source, with
 * its logo, a line on what it holds and how the workspace stands with it. One not connected yet, or that needs
 * reconnecting, opens its dialog over the catalog; one connected opens its page, and Files its own.
 */
export function AddConnectionDialog({ choices, onClose, onAuthorize, onOpenConnection, onOpenFiles }: Props) {
  const [query, setQuery] = useState("");
  const words = query.trim().toLowerCase();
  const all: Card[] = [
    ...choices.map(
      (choice): Card => ({
        key: choice.kind,
        name: PROVIDER_NAMES[choice.kind],
        state: choice.connection === undefined ? undefined : choice.ready ? "Connected" : "Reconnect",
        open: () => (choice.ready ? onOpenConnection(choice.connection.id) : onAuthorize(choice)),
      }),
    ),
    { key: "files", name: "Files", state: "Connected", open: onOpenFiles },
  ];
  const cards = all.filter((card) => `${card.name} ${DESCRIPTIONS[card.key]}`.toLowerCase().includes(words));
  return (
    <CatalogDialog
      title="Add connections"
      description="Connect a source your workspace uses, then choose its content in each Collection."
      searchLabel="Search connections"
      searchPlaceholder="Search connections…"
      query={query}
      onQueryChange={setQuery}
      onClose={onClose}
    >
      <ul aria-label="Catalog" className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {cards.map((card) => (
          <li key={card.key} aria-label={card.name}>
            <button
              type="button"
              className="flex h-30 w-full cursor-pointer flex-col items-start gap-2 rounded-lg border border-border p-3 text-left hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50"
              onClick={card.open}
            >
              <span className="flex w-full min-w-0 items-center gap-2">
                <ProviderMark provider={card.key} size="catalog" />
                <span className="min-w-0 flex-1 truncate text-sm leading-normal font-medium">{card.name}</span>
                {card.state && (
                  // The state's look, as a test reads it (#464).
                  <span data-look={LOOKS[card.state]} className="contents">
                    <Badge variant={LOOKS[card.state]}>{card.state}</Badge>
                  </span>
                )}
              </span>
              <span className="line-clamp-3 text-xs leading-normal text-muted-foreground">
                {DESCRIPTIONS[card.key]}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {/* What the search leaves, said to a screen reader as it changes, as in Add tools. */}
      {cards.length === 0 ? (
        <p role="status" className="text-sm leading-normal text-muted-foreground">
          {`No connection matches "${query.trim()}".`}
        </p>
      ) : (
        <p role="status" className="sr-only">
          {shownText(cards.length)}
        </p>
      )}
    </CatalogDialog>
  );
}
