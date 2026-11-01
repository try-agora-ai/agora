import { Check } from "lucide-react";
import { type ReactNode, useState } from "react";
import { Button } from "@/components/ui/button";
import { COLLECTIONS_PATH } from "@/lib/route.ts";
import { CatalogDialog } from "./catalog-dialog.tsx";

/** A Collection the person reads, as the catalog shows it: its name, where its content comes from and its mark. */
type KnowledgeChoice = { id: string; name: string; meta: string; mark: ReactNode };

type Props = {
  /** The Collections the person reads that the agent does not know yet. */
  offered: KnowledgeChoice[];
  /** The person reads no Collection at all. */
  empty: boolean;
  workspaceName: string;
  /** Library → Collections is linked only for who may open it to create one (an Owner, #647). */
  canOpenLibrary: boolean;
  go: (path: string) => void;
  onClose: () => void;
  onAdd: (collectionIds: string[]) => void;
};

/**
 * #756 (ADR-0082): Add knowledge of the agent's editor, Dust's "Select data sources" in the Library's CatalogDialog:
 * only the Collections the person reads (`GET /collections`), each with where its content comes from, marked and
 * unmarked, and the footer that counts the Selection and adds it at once.
 */
export function AddKnowledgeDialog({ offered, empty, workspaceName, canOpenLibrary, go, onClose, onAdd }: Props) {
  const [query, setQuery] = useState("");
  const [marked, setMarked] = useState<string[]>([]);
  const words = query.trim().toLowerCase();
  const visible = offered.filter((choice) => choice.name.toLowerCase().includes(words));

  function toggle(id: string) {
    setMarked((now) => (now.includes(id) ? now.filter((one) => one !== id) : [...now, id]));
  }

  return (
    <CatalogDialog
      title="Add knowledge"
      description="Collections you can read, for this agent to search."
      searchLabel="Search Collections"
      searchPlaceholder="Search Collections…"
      query={query}
      onQueryChange={setQuery}
      footer={
        <>
          <span className="text-13 leading-5 text-muted-foreground">{`Selection (${marked.length})`}</span>
          <Button type="button" disabled={marked.length === 0} onClick={() => onAdd(marked)}>
            Add knowledge
          </Button>
        </>
      }
      onClose={onClose}
    >
      {empty ? (
        <p className="text-13 leading-5 text-muted-foreground">
          {`No Collections you can read in ${workspaceName} yet. `}
          {canOpenLibrary ? (
            <>
              Create one in{" "}
              <a
                href={COLLECTIONS_PATH}
                className="font-medium text-foreground underline underline-offset-4"
                onClick={(event) => {
                  event.preventDefault();
                  go(COLLECTIONS_PATH);
                }}
              >
                Library → Collections
              </a>
              , then add it here.
            </>
          ) : (
            "An Owner gives you access to them in the Library."
          )}
        </p>
      ) : (
        <>
          {/* ADR-0082: the Rooms take an agent's knowledge in the next slices (K2, K3); until then, say what holds now. */}
          <p className="text-xs leading-normal text-muted-foreground">
            Only Collections you can read are listed. Rooms start searching an agent's own knowledge soon; until then,
            they search their own Collections.
          </p>
          <ul aria-label="Collections" className="grid grid-cols-1 gap-3 empty:hidden sm:grid-cols-3">
            {visible.map((choice) => (
              <li key={choice.id}>
                {/* The look follows aria-pressed, which the tests read: no class depends on the mark. */}
                <button
                  type="button"
                  aria-label={choice.name}
                  aria-pressed={marked.includes(choice.id)}
                  onClick={() => toggle(choice.id)}
                  className="group flex h-30 w-full cursor-pointer flex-col items-start gap-2 rounded-lg border border-border p-3 text-left hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50 aria-pressed:border-primary"
                >
                  <span className="flex w-full min-w-0 items-center gap-2">
                    {choice.mark}
                    <span className="min-w-0 flex-1 truncate text-sm leading-normal font-medium">{choice.name}</span>
                    <Check aria-hidden className="hidden size-4 shrink-0 text-primary group-aria-pressed:block" />
                  </span>
                  <span className="line-clamp-3 text-xs leading-normal text-muted-foreground">{choice.meta}</span>
                </button>
              </li>
            ))}
          </ul>
          {visible.length === 0 && (
            <p role="status" className="text-sm leading-normal text-muted-foreground">
              {words === "" ? "This agent already knows them all." : `No Collection matches "${query.trim()}".`}
            </p>
          )}
        </>
      )}
    </CatalogDialog>
  );
}
