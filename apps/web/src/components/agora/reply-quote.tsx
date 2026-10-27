import { Reply } from "lucide-react";

type Props = {
  /** Who asked, by the name the Room knows now. */
  authorName: string;
  /** The request's text; the quote shows its start, cut to one line. */
  text: string;
  newerMessages?: number | undefined;
  onClick: () => void;
};

/**
 * pen.dev: Conversation / Reply quote (#176). Above an agent's reply, the request it answers: who asked and the start
 * of what they asked (#19). A click goes to the request.
 */
export function ReplyQuote({ authorName, text, newerMessages = 0, onClick }: Props) {
  return (
    <button
      type="button"
      aria-label={`Go to the request of ${authorName}: ${text}`}
      onClick={onClick}
      className="flex max-w-full items-center gap-2 self-start rounded-sm bg-muted px-2 py-1 text-xs leading-normal focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
    >
      <Reply aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="shrink-0 font-medium text-foreground">{authorName}</span>
      <span className="truncate text-muted-foreground">{text}</span>
      {newerMessages > 0 && (
        <span className="shrink-0 text-muted-foreground">
          · {newerMessages} newer {newerMessages === 1 ? "message" : "messages"}
        </span>
      )}
    </button>
  );
}
