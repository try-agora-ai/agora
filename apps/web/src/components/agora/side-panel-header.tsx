import { BookOpen, type LucideIcon, Users, XIcon } from "lucide-react";
import { type KeyboardEvent, useEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils.ts";

/** #435: the views of the side panel beside the Room's conversation. */
export type SidePanelView = "context" | "settings";

const VIEWS: Array<{ view: SidePanelView; label: string; icon: LucideIcon }> = [
  { view: "context", label: "Room context", icon: BookOpen },
  { view: "settings", label: "Room settings", icon: Users },
];

/** #687: the ids that tie each tab to its tabpanel; one side panel is on the page at a time. */
const tabId = (view: SidePanelView) => `side-panel-tab-${view}`;
export const sidePanelId = (view: SidePanelView) => `side-panel-${view}`;

/** The tabpanel of a view, labelled by its tab (#687, WAI-ARIA tabs pattern). */
export const tabPanelProps = (view: SidePanelView) =>
  ({ role: "tabpanel", id: sidePanelId(view), "aria-labelledby": tabId(view) }) as const;

// Each view is its own panel, so moving to another tab by the keyboard mounts a new header: it takes the focus back to
// the tab chosen when it mounts. Set only by the arrow keys, Home and End, never by a click.
let focusChosenTab = false;

/**
 * agora-design-system, the bar of the side panel's views (#419, workbench's `panel-tabs`): an icon for each view, with
 * its name only on the one shown, and Close. #435: Room context joins Room settings; without `onView`, Room settings
 * is the only view. #687: the tabs pattern: only the chosen tab is in the Tab order, the arrow keys, Home and End move
 * between them, and each controls its tabpanel.
 */
export function SidePanelHeader({
  view,
  onView,
  onClose,
}: {
  view: SidePanelView;
  onView?: ((view: SidePanelView) => void) | undefined;
  onClose: () => void;
}) {
  const shown = VIEWS.filter((each) => onView !== undefined || each.view === view);
  const current = VIEWS.find((each) => each.view === view)?.label ?? "";
  const chosen = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!focusChosenTab) return;
    focusChosenTab = false;
    chosen.current?.focus();
  }, []);

  function move(event: KeyboardEvent) {
    const index = shown.findIndex((each) => each.view === view);
    const next =
      event.key === "ArrowRight"
        ? shown[(index + 1) % shown.length]
        : event.key === "ArrowLeft"
          ? shown[(index - 1 + shown.length) % shown.length]
          : event.key === "Home"
            ? shown[0]
            : event.key === "End"
              ? shown.at(-1)
              : undefined;
    if (!next) return;
    event.preventDefault();
    if (next.view === view) return;
    focusChosenTab = true;
    onView?.(next.view);
  }

  return (
    <header className="flex h-13 shrink-0 items-center gap-2 px-4 pt-4">
      <div role="tablist" aria-label="Side panel views" className="flex items-center gap-1">
        {shown.map(({ view: each, label, icon: Icon }) => (
          <button
            key={each}
            ref={each === view ? chosen : undefined}
            type="button"
            role="tab"
            id={tabId(each)}
            aria-selected={each === view}
            // The other view's panel is not on the page until its tab is chosen.
            aria-controls={each === view ? sidePanelId(each) : undefined}
            tabIndex={each === view ? 0 : -1}
            aria-label={label}
            title={label}
            onClick={() => each !== view && onView?.(each)}
            onKeyDown={move}
            className={cn(
              "flex h-9 items-center gap-2 rounded-lg px-2 text-sm leading-normal",
              each === view ? "bg-background" : "text-muted-foreground hover:bg-background hover:text-foreground",
            )}
          >
            <Icon aria-hidden className="size-[18px]" />
            {each === view && label}
          </button>
        ))}
      </div>
      <span className="flex-1" />
      <Button variant="ghost" size="icon-sm" aria-label={`Close ${current}`} onClick={onClose}>
        <XIcon className="size-[18px]" />
      </Button>
    </header>
  );
}
