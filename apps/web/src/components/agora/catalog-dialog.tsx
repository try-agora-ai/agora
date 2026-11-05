import { Search } from "lucide-react";
import type { ReactNode } from "react";
import { Dialog, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { DialogCloseButton, DialogSurface } from "./dialog-surface.tsx";

type Props = {
  /** The dialog's name, as its heading says it: "Add tools". */
  title: string;
  /** What the catalog is for, said to a screen reader only. */
  description: string;
  /** The search's accessible name and its placeholder: "Search tools", "Search tools…". */
  searchLabel: string;
  searchPlaceholder: string;
  query: string;
  onQueryChange: (query: string) => void;
  /** Beside the search, as Dust's "Add MCP server". */
  action?: ReactNode;
  /** #740: under the search, as Dust's All, Skills and Tools of Add capabilities. */
  filters?: ReactNode;
  /** #740: under the list, fixed, as Dust's "Add capabilities" that adds what was marked at once. */
  footer?: ReactNode;
  onClose: () => void;
  /** What scrolls under the search: its notices, then the grid of the catalog. */
  children: ReactNode;
};

/**
 * #717: the catalog dialog every "Add …" of the Library uses (Tools now; agents, Skills and Collections next), as Dust's
 * Add tools (journeys/dust/08-dust-add-tools-full.png): its title and X, a search with an action beside it, and below
 * them what the catalog lists. #740: Add capabilities of the agent's editor adds filters under the search and a footer
 * under the list. It keeps one size, 760 wide and min(85vh, 760px) high from y 40, whatever the search leaves: the
 * heading and the search stay put, only the list scrolls, and a single result sits at its top left.
 */
export function CatalogDialog({
  title,
  description,
  searchLabel,
  searchPlaceholder,
  query,
  onQueryChange,
  action,
  filters,
  footer,
  onClose,
  children,
}: Props) {
  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogSurface
        size="medium"
        className="top-10 flex h-[min(85vh,--spacing(190))] translate-y-0 flex-col gap-0 p-0 sm:max-w-190"
      >
        <DialogHeader className="px-6 pt-6 pr-14">
          <DialogTitle className="text-base leading-6 font-semibold">{title}</DialogTitle>
          <DialogDescription className="sr-only">{description}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3 border-b border-border px-6 pt-4 pb-5">
          <div className="flex items-center gap-3">
            <div className="flex h-10 min-w-0 flex-1 items-center gap-2 rounded-lg border border-border px-3 text-muted-foreground focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-ring">
              <Search aria-hidden className="size-4 shrink-0" />
              <Input
                type="search"
                aria-label={searchLabel}
                placeholder={searchPlaceholder}
                value={query}
                onChange={(event) => onQueryChange(event.target.value)}
                className="h-9 min-w-0 border-0 bg-transparent p-0 text-sm text-foreground shadow-none focus-visible:ring-0 dark:bg-transparent [&::-webkit-search-cancel-button]:appearance-none"
              />
            </div>
            {action}
          </div>
          {filters && (
            <fieldset aria-label="Filters" className="flex flex-wrap items-center gap-2">
              {filters}
            </fieldset>
          )}
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-6 py-5">{children}</div>
        {footer && (
          <div
            data-slot="catalog-footer"
            className="flex items-center justify-end gap-3 border-t border-border px-6 py-4"
          >
            {footer}
          </div>
        )}
        <DialogCloseButton />
      </DialogSurface>
    </Dialog>
  );
}
