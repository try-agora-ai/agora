import { ArrowLeft, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";

export type SidePanelView = "context" | "settings";

export const tabPanelProps = (view: SidePanelView) => ({ "aria-labelledby": `side-panel-title-${view}` }) as const;

/** The title names the current object; Sources leads back to the Room rather than to an empty global view. */
export function SidePanelHeader({
  view,
  onView,
  onClose,
}: {
  view: SidePanelView;
  onView?: ((view: SidePanelView) => void) | undefined;
  onClose: () => void;
}) {
  const title = view === "context" ? "Sources" : "Room details";
  return (
    <header className="flex min-h-13 shrink-0 flex-col gap-2 px-5 pt-4 pb-3">
      {view === "context" && onView && (
        <Button variant="ghost" size="sm" className="self-start" onClick={() => onView("settings")}>
          <ArrowLeft aria-hidden data-icon="inline-start" />
          Back to Room details
        </Button>
      )}
      <div className="flex items-center justify-between gap-2">
        <h2 tabIndex={-1} id={`side-panel-title-${view}`} className="text-base leading-6 font-semibold">
          {title}
        </h2>
        <Button variant="ghost" size="icon-sm" aria-label={`Close ${title}`} onClick={onClose}>
          <XIcon aria-hidden />
        </Button>
      </div>
    </header>
  );
}
