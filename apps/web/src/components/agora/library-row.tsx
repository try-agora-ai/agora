import { ChevronRight } from "lucide-react";
import { type ReactNode, useId } from "react";

type Props = {
  title: string;
  description: string;
  /** Context that stays readable when the description is clamped. */
  metadata?: string;
  /** The agent's avatar, or the icon of the resource. */
  icon: ReactNode;
  onOpen: () => void;
  /** The cells of a list with columns, after the title (Sources, Access and Used by of a Collection). */
  columns?: ReactNode;
  /** Tools keep their identity above the column content on narrow screens. */
  stackColumns?: boolean;
  /** The row menu, when the person may change the item. */
  actions?: ReactNode;
};

/** Prototype: Library / LibraryRow (agora-design-system#8, #423), one item of a Library list; the row opens it. */
export function LibraryRow({ title, description, metadata, icon, onOpen, columns, stackColumns, actions }: Props) {
  const id = useId();
  // #637: the row is named by its title alone and described by the rest, so the columns and the state are heard too.
  return (
    <li
      aria-label={title}
      data-stack-columns={stackColumns}
      className="group/library-row flex min-w-0 items-center border-b border-border pr-3 hover:bg-muted max-sm:data-[stack-columns=true]:flex-col max-sm:data-[stack-columns=true]:items-stretch"
    >
      <button
        type="button"
        aria-labelledby={`${id}-title`}
        aria-describedby={[
          `${id}-description`,
          metadata ? `${id}-metadata` : undefined,
          columns ? `${id}-columns` : undefined,
        ].join(" ")}
        onClick={onOpen}
        className="flex min-h-18 min-w-0 flex-1 items-center gap-3 px-4 py-3 text-left focus-visible:outline-2 focus-visible:-outline-offset-3 focus-visible:outline-ring max-sm:group-data-[stack-columns=true]/library-row:grid max-sm:group-data-[stack-columns=true]/library-row:grid-cols-[--spacing(8)_minmax(0,1fr)_--spacing(4)]"
      >
        <span className="flex size-8 shrink-0 items-center justify-center">{icon}</span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <strong
            id={`${id}-title`}
            title={title}
            className="truncate text-sm leading-5 font-medium max-sm:group-data-[stack-columns=true]/library-row:overflow-visible max-sm:group-data-[stack-columns=true]/library-row:wrap-anywhere max-sm:group-data-[stack-columns=true]/library-row:whitespace-normal"
          >
            {title}
          </strong>
          <small
            id={`${id}-description`}
            className="line-clamp-2 text-13 leading-5 tracking-wide break-words text-muted-foreground max-sm:group-data-[stack-columns=true]/library-row:line-clamp-none max-sm:group-data-[stack-columns=true]/library-row:wrap-anywhere"
          >
            {description}
          </small>
          <small
            id={`${id}-metadata`}
            className="text-13 leading-5 tracking-wide break-words text-muted-foreground empty:hidden"
          >
            {metadata}
          </small>
        </span>
        <span
          id={`${id}-columns`}
          className="contents empty:hidden max-sm:group-data-[stack-columns=true]/library-row:col-span-3 max-sm:group-data-[stack-columns=true]/library-row:flex max-sm:group-data-[stack-columns=true]/library-row:min-w-0 max-sm:group-data-[stack-columns=true]/library-row:flex-col max-sm:group-data-[stack-columns=true]/library-row:gap-2"
        >
          {columns}
        </span>
        <ChevronRight
          aria-hidden
          className="size-4 shrink-0 text-muted-foreground max-sm:group-data-[stack-columns=true]/library-row:col-start-3 max-sm:group-data-[stack-columns=true]/library-row:row-start-1"
        />
      </button>
      {actions}
    </li>
  );
}
