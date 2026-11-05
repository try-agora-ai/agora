import { ArrowLeft, XIcon } from "lucide-react";
import type { Ref } from "react";
import { Button } from "@/components/ui/button";

/** The title names the current object; Sources leads back to the Room rather than to an empty global view. */
export function SidePanelHeader({
  title,
  titleRef,
  onBack,
  onClose,
}: {
  title: string;
  titleRef?: Ref<HTMLHeadingElement>;
  onBack?: () => void;
  onClose: () => void;
}) {
  return (
    <header className="flex min-h-13 shrink-0 flex-col gap-2 px-5 pt-4 pb-3">
      {onBack && (
        <Button variant="ghost" size="sm" className="self-start" onClick={onBack}>
          <ArrowLeft aria-hidden data-icon="inline-start" />
          Back to Room details
        </Button>
      )}
      <div className="flex items-center justify-between gap-2">
        <h2 tabIndex={-1} ref={titleRef} className="text-base leading-6 font-semibold">
          {title}
        </h2>
        <Button variant="ghost" size="icon-sm" aria-label={`Close ${title}`} onClick={onClose}>
          <XIcon aria-hidden />
        </Button>
      </div>
    </header>
  );
}
