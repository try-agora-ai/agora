import { Search, X } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";

/** The filter tabs; a list without filters (Collections) has only the search. */
type FilterTabs<Value extends string> =
  | {
      /** The filters, as the tabs show them. */
      values: readonly Value[];
      value: Value;
      onChange: (value: Value) => void;
      /** Names the tabs for a screen reader ("Agent catalogs"). */
      tabLabel: string;
    }
  | { values?: never; value?: never; onChange?: never; tabLabel?: never };

type Props<Value extends string> = FilterTabs<Value> & {
  query: string;
  onQuery: (query: string) => void;
  placeholder: string;
  searchLabel: string;
};

/** Prototype: Library / LibraryFilters (agora-design-system#8, #423), the filter tabs and the search of a Library list. */
export function LibraryFilters<Value extends string>({
  values,
  value,
  onChange,
  tabLabel,
  query,
  onQuery,
  placeholder,
  searchLabel,
}: Props<Value>) {
  return (
    <div className="flex flex-col gap-3.5 sm:flex-row sm:items-center sm:justify-between sm:gap-5">
      {values !== undefined && (
        <Tabs value={value} onValueChange={(next) => onChange(values.find((item) => item === next) ?? value)}>
          <TabsList aria-label={tabLabel} className="h-10">
            {values.map((item) => (
              <TabsTrigger key={item} value={item} className="px-3">
                {item}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      )}
      <div className="flex h-11 w-full items-center gap-2 rounded-lg border border-border px-3 text-muted-foreground focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-ring sm:max-w-82.5">
        <Search aria-hidden className="size-4 shrink-0" />
        <Input
          type="search"
          aria-label={searchLabel}
          placeholder={placeholder}
          value={query}
          onChange={(event) => onQuery(event.target.value)}
          className="h-10 min-w-0 border-0 bg-transparent p-0 text-sm text-foreground shadow-none focus-visible:ring-0 [&::-webkit-search-cancel-button]:appearance-none"
        />
        {query !== "" && (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Clear catalog search"
            onClick={(event) => {
              onQuery("");
              event.currentTarget.parentElement?.querySelector("input")?.focus();
            }}
          >
            <X />
          </Button>
        )}
      </div>
    </div>
  );
}

/**
 * #433: the selects of a list filtered by more than one thing (Runs, the Access log), in the place of the tabs and
 * the search, for a list read a page at a time that a search over the pages read would mislead.
 */
export function LibraryFilterRow({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap items-center gap-2">{children}</div>;
}
