import { Layers, Users, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";

type Props =
  | {
      /** Figma: Active=Members. The Metis, Context and Activity tabs come with their own issues. */
      active: "members";
      onClose: () => void;
    }
  | {
      /** pen.dev: Active=Collections (design/242-room-collections), with Members inactive beside it. */
      active: "collections";
      onClose: () => void;
      onShowMembers: () => void;
    };

/** Figma: Work / Side panel header. The tab of the open panel and the button that closes it. */
export function SidePanelHeader(props: Props) {
  const collections = props.active === "collections";
  const Icon = collections ? Layers : Users;
  const name = collections ? "Collections" : "Members";
  return (
    <header className="flex h-13 shrink-0 items-center gap-2">
      {props.active === "collections" && (
        <Button
          variant="ghost"
          size="icon"
          className="size-9 text-foreground"
          aria-label="Show members"
          onClick={props.onShowMembers}
        >
          <Users className="size-[18px]" />
        </Button>
      )}
      <p className="flex h-9 items-center gap-2 rounded-lg bg-muted px-2 text-sm leading-normal">
        <Icon aria-hidden className="size-[18px]" />
        {name}
      </p>
      <span className="flex-1" />
      <Button
        variant="ghost"
        size="icon-sm"
        onClick={props.onClose}
        aria-label={`Close ${name.toLowerCase()}`}
        className="text-foreground"
      >
        <XIcon className="size-[18px]" />
      </Button>
    </header>
  );
}
