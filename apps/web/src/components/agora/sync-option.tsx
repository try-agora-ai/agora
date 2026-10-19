import { Check, ChevronDown, ChevronRight, type LucideIcon, Minus } from "lucide-react";
import { type ReactNode, useEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils.ts";

type Props = {
  name: string;
  /** "Page", "Folder", "Whole Connection". */
  kind: string;
  icon: LucideIcon;
  /** pen.dev: State=Checked|Unchecked|Mixed. Mixed is a parent with only some of what is under it picked. */
  state: "checked" | "unchecked" | "mixed";
  /** Picked through a parent: shown checked and turned off, as the parent already holds it. */
  included: boolean;
  onToggle: () => void;
  /** How deep in the tree: 16 px of indent a level (design/241-library-collections, decision 3). */
  depth: number;
  /** `null` for a leaf, which has no chevron. */
  expanded: boolean | null;
  onExpand: () => void;
  /** A Connection, at the root, is set in bold. */
  root?: boolean;
  /** What is under it, once open. */
  children?: ReactNode;
};

/**
 * pen.dev: Library / Sync option (State=Checked|Unchecked|Mixed), design/240-library-connections, as the tree of
 * Collections uses it (#241). Picking a node picks everything under it, also what is created there later (#2).
 */
export function SyncOption({
  name,
  kind,
  icon: Icon,
  state,
  included,
  onToggle,
  depth,
  expanded,
  onExpand,
  root = false,
  children,
}: Props) {
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (box.current) box.current.indeterminate = state === "mixed";
  }, [state]);
  const Chevron = expanded ? ChevronDown : ChevronRight;
  return (
    <li aria-label={name}>
      <div
        className="flex h-9 items-center gap-2 rounded-md pr-2 hover:bg-muted/50"
        style={{ paddingLeft: `${8 + depth * 16}px` }}
      >
        {expanded === null ? (
          <span aria-hidden className="size-4 shrink-0" />
        ) : (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={`${expanded ? "Collapse" : "Expand"} ${name}`}
            aria-expanded={expanded}
            onClick={onExpand}
            className="size-4 text-muted-foreground"
          >
            <Chevron />
          </Button>
        )}
        <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 has-disabled:cursor-default">
          <input
            ref={box}
            type="checkbox"
            aria-label={name}
            checked={state === "checked"}
            disabled={included}
            onChange={onToggle}
            className="peer sr-only"
          />
          <span
            aria-hidden
            className={cn(
              "flex size-4 shrink-0 items-center justify-center rounded-sm peer-focus-visible:ring-3 peer-focus-visible:ring-ring/50",
              state === "unchecked" ? "border border-input bg-background" : "bg-primary text-primary-foreground",
              included && "opacity-50",
            )}
          >
            {state === "checked" && <Check className="size-3" />}
            {state === "mixed" && <Minus className="size-3" />}
          </span>
          <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <span className={cn("min-w-0 flex-1 truncate text-sm leading-normal", root && "font-semibold")}>{name}</span>
        </label>
        <span className="shrink-0 text-xs leading-normal text-muted-foreground">{kind}</span>
      </div>
      {children}
    </li>
  );
}
