import { Users, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";

type Props = {
  /** Figma: Active=Members. The Metis, Context and Activity tabs come with their own issues. */
  active: "members";
  onClose: () => void;
};

/** Figma: Work / Side panel header. The tab of the open panel and the button that closes it. */
export function SidePanelHeader({ onClose }: Props) {
  return (
    <header className="flex h-13 shrink-0 items-center gap-2">
      <p className="flex h-9 items-center gap-2 rounded-lg bg-muted px-2 text-sm leading-[21px]">
        <Users aria-hidden className="size-[18px]" />
        Members
      </p>
      <span className="flex-1" />
      <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label="Close members" className="text-foreground">
        <XIcon className="size-[18px]" />
      </Button>
    </header>
  );
}
