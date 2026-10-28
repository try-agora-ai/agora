import { AtSign, LockKeyhole } from "lucide-react";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils.ts";

type RoomMark = "no-access" | "approval" | "mention" | "working";
const labels: Record<RoomMark, string> = {
  "no-access": "No access",
  approval: "Approval needed",
  mention: "Mentioned",
  working: "Agent working",
};
const colors: Record<RoomMark, string> = {
  "no-access": "text-(--sidebar-muted-foreground)",
  approval: "text-(--sidebar-approval)",
  mention: "text-(--sidebar-mention)",
  working: "text-(--sidebar-working)",
};

/** Prototype PR #3, RoomMarkIcon: one 16 px mark, with its words in the tooltip and accessible name. */
export function RoomMarkIcon({ mark }: { mark: RoomMark }) {
  const label = labels[mark];
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            role="img"
            aria-label={label}
            data-mark={mark}
            className={cn(
              "room-mark ml-auto grid size-4 shrink-0 place-items-center",
              colors[mark],
              mark === "working" && "room-mark-working",
            )}
          >
            {mark === "no-access" ? (
              <LockKeyhole className="size-4!" strokeWidth={1.75} aria-hidden />
            ) : mark === "mention" ? (
              <AtSign className="size-4!" strokeWidth={2} aria-hidden />
            ) : (
              <span className="size-2 rounded-full bg-current" />
            )}
          </span>
        </TooltipTrigger>
        <TooltipContent side="right">{label}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
