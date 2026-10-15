import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { initialsOf } from "@/lib/initials.ts";
import { cn } from "@/lib/utils.ts";

type Props = {
  /** `end` for the person's own messages, `start` for everyone else's. */
  side: "start" | "end";
  authorName: string;
  text: string;
  /** Only for an own message without a seq yet. */
  status?: "sending" | "failed";
  onRetry?: () => void;
};

/**
 * Figma: 40 / Screens, Work · current, "Message alignment". Others' messages show the name over a light bubble
 * with the avatar on the left; own messages use the darker bubble with the avatar on the right and the name only
 * for screen readers. The status texts follow Conversation / Message bubble (State=Sending, Not sent); its red border
 * on Not sent and Sending… only after 1 s are not built yet.
 */
export function RoomMessage({ side, authorName, text, status, onRetry }: Props) {
  const avatar = (
    <Avatar className="after:hidden">
      <AvatarFallback className="bg-secondary text-xs leading-[18px] text-foreground">
        {initialsOf(authorName)}
      </AvatarFallback>
    </Avatar>
  );
  return (
    <article data-side={side} className={cn("flex items-start gap-2", side === "end" && "justify-end")}>
      {side === "start" && avatar}
      <div className={cn("flex max-w-[calc(100%-40px)] flex-col gap-1", side === "end" && "items-end")}>
        <div
          className={cn(
            "flex w-[540px] max-w-full flex-col gap-2 rounded-2xl px-[18px] py-3",
            side === "end" ? "bg-secondary" : "bg-muted",
            status && "opacity-70",
          )}
        >
          <p className={cn("text-[13px] leading-5 font-medium", side === "end" && "sr-only")}>{authorName}</p>
          <p data-testid="message-text" className="text-sm leading-[21px] break-words whitespace-pre-wrap">
            {text}
          </p>
        </div>
        {status === "sending" && <p className="text-xs text-muted-foreground">Sending…</p>}
        {status === "failed" && (
          <p className="flex items-center gap-1 text-xs text-muted-foreground">
            <span>Not sent</span>
            <span aria-hidden="true">·</span>
            <Button variant="link" size="sm" className="h-auto p-0 text-xs" onClick={onRetry}>
              Try again
            </Button>
          </p>
        )}
      </div>
      {side === "end" && avatar}
    </article>
  );
}
