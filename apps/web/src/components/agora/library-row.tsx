import { ChevronRight } from "lucide-react";
import { type ReactNode, useId } from "react";

type Props = {
  title: string;
  description: string;
  /** The agent's avatar, or the icon of the resource. */
  icon: ReactNode;
  onOpen: () => void;
  /** The cells of a list with columns, after the title (Sources, Access and Used by of a Collection). */
  columns?: ReactNode;
  /** The row menu, when the person may change the item. */
  actions?: ReactNode;
};

/** Prototype: Library / LibraryRow (agora-design-system#8, #423), one item of a Library list; the row opens it. */
export function LibraryRow({ title, description, icon, onOpen, columns, actions }: Props) {
  const id = useId();
  // #637: the row is named by its title alone and described by the rest, so the columns and the state are heard too.
  return (
    <li aria-label={title} className="flex min-w-0 items-center border-b border-border pr-3 hover:bg-muted">
      <button
        type="button"
        aria-labelledby={`${id}-title`}
        aria-describedby={columns ? `${id}-description ${id}-columns` : `${id}-description`}
        onClick={onOpen}
        className="flex min-h-18 min-w-0 flex-1 items-center gap-3 px-4 py-3 text-left focus-visible:outline-2 focus-visible:-outline-offset-3 focus-visible:outline-ring"
      >
        <span className="flex size-8 shrink-0 items-center justify-center">{icon}</span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <strong id={`${id}-title`} title={title} className="truncate text-sm leading-5 font-medium">
            {title}
          </strong>
          <small
            id={`${id}-description`}
            className="line-clamp-2 text-13 leading-5 tracking-wide break-words text-muted-foreground"
          >
            {description}
          </small>
        </span>
        {columns && (
          <span id={`${id}-columns`} className="contents">
            {columns}
          </span>
        )}
        <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      </button>
      {actions}
    </li>
  );
}
