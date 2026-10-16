import { Eye } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils.ts";

type Props = {
  /** `joining` while "Join Room" is on its way; `failed` when it did not go through. */
  state: "default" | "joining" | "failed";
  onJoin: () => void;
};

/**
 * pen.dev: Room / Read-only bar (State=Default|Joining|Failed, #21). In place of the composer, for an Owner who reads
 * the Room without being a member: they read, do not write, and "Join Room" makes them a member.
 */
export function ReadOnlyBar({ state, onJoin }: Props) {
  return (
    <section
      aria-label="Read-only"
      className="flex items-center gap-2 rounded-[var(--composer-radius)] border border-border bg-card py-2 pr-2 pl-4"
    >
      <Eye aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <span className="text-[13px] font-medium text-foreground">Read-only</span>
      <span aria-hidden className="text-[13px] text-muted-foreground">
        ·
      </span>
      <span
        className={cn(
          "min-w-0 flex-1 text-[13px] leading-[1.5]",
          state === "failed" ? "text-destructive" : "text-muted-foreground",
        )}
        role={state === "failed" ? "alert" : undefined}
      >
        {state === "failed"
          ? "Couldn't join. Try again."
          : "You're reading as a workspace Owner. Join to write and be mentioned."}
      </span>
      <Button onClick={onJoin} disabled={state === "joining"}>
        {state === "joining" && <Spinner aria-hidden />}
        {state === "joining" ? "Joining…" : "Join Room"}
      </Button>
    </section>
  );
}
