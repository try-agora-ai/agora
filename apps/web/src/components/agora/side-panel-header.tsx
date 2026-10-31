import { BookOpen, type LucideIcon, Users, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils.ts";

/** #435: the views of the side panel beside the Room's conversation. */
export type SidePanelView = "context" | "settings";

const VIEWS: Array<{ view: SidePanelView; label: string; icon: LucideIcon }> = [
  { view: "context", label: "Room context", icon: BookOpen },
  { view: "settings", label: "Room settings", icon: Users },
];

/**
 * agora-design-system, the bar of the side panel's views (#419, workbench's `panel-tabs`): an icon for each view, with
 * its name only on the one shown, and Close. #435: Room context joins Room settings; without `onView`, Room settings
 * is the only view.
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
  return (
    <header className="flex h-13 shrink-0 items-center gap-2 px-4 pt-4">
      <div role="tablist" aria-label="Side panel views" className="flex items-center gap-1">
        {shown.map(({ view: each, label, icon: Icon }) => (
          <button
            key={each}
            type="button"
            role="tab"
            aria-selected={each === view}
            aria-label={label}
            title={label}
            onClick={() => each !== view && onView?.(each)}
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
