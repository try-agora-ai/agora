import type { ReactionEmoji } from "@agora/contracts";
import { Plus, SmilePlus } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

type MessageReaction = { userId: string; emoji: ReactionEmoji };
export type MessageReactionsProps = {
  reactions: MessageReaction[];
  userId: string;
  nameOf: (id: string) => string;
  onChange?: ((emoji: ReactionEmoji | null, eventId: string) => Promise<void>) | undefined;
};

const SHORTCUTS = [
  ["👍", "Understood"],
  ["✅", "Done"],
  ["👀", "Taking a look"],
  ["🙏", "Thank you"],
  ["💡", "Good idea"],
  ["⚠️", "Attention"],
] as const;
const MORE = [
  ["⏳", "In progress"],
  ["🚧", "Blocked"],
  ["❓", "Did not understand"],
  ["👎", "Disagree"],
  ["🎉", "Congratulations"],
  ["❤️", "Support"],
  ["👋", "Hello or goodbye"],
  ["😂", "Laughing"],
  ["😮", "Surprised"],
  ["😢", "Sad"],
] as const;

/** The controls stay outside the message text and use the same surface on either side of the conversation. */
export function MessageReactions({ reactions, userId, nameOf, onChange }: MessageReactionsProps) {
  const [open, setOpen] = useState(false);
  const [more, setMore] = useState(false);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState<{ emoji: ReactionEmoji | null; eventId: string }>();
  const own = reactions.find((reaction) => reaction.userId === userId)?.emoji;
  const groups = [...new Set(reactions.map((reaction) => reaction.emoji))].map((emoji) => ({
    emoji,
    people: reactions.filter((reaction) => reaction.emoji === emoji).map((reaction) => reaction.userId),
  }));
  async function submit(emoji: ReactionEmoji | null, eventId: string = crypto.randomUUID()) {
    if (!onChange || pending) return;
    setPending(true);
    setFailed(undefined);
    try {
      await onChange(emoji, eventId);
      setOpen(false);
      setMore(false);
    } catch {
      setFailed({ emoji, eventId });
    } finally {
      setPending(false);
    }
  }
  if (!onChange && groups.length === 0) return null;
  return (
    <div className="flex max-w-full flex-col gap-1">
      <fieldset className="flex min-w-0 flex-wrap items-center gap-1" aria-label="Reactions">
        {groups.map(({ emoji, people }) => (
          <Button
            key={emoji}
            variant={own === emoji ? "secondary" : "outline"}
            size="sm"
            disabled={!onChange || pending}
            aria-pressed={own === emoji}
            aria-label={`${emoji} ${people.length} reaction${people.length === 1 ? "" : "s"}${own === emoji ? ", including you. Remove reaction" : ". React"}`}
            title={people.map((id) => (id === userId ? "You" : nameOf(id))).join(", ")}
            onClick={() => void submit(own === emoji ? null : emoji)}
            className="min-h-9 gap-1 rounded-full px-2.5"
          >
            <span aria-hidden="true">{emoji}</span>
            <span aria-hidden="true">{people.length}</span>
          </Button>
        ))}
        {onChange && (
          <Popover
            open={open}
            onOpenChange={(value) => {
              setOpen(value);
              if (!value) setMore(false);
            }}
          >
            <PopoverTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Add reaction"
                disabled={pending}
                className="size-9 rounded-full"
              >
                <SmilePlus data-icon="inline-start" aria-hidden="true" />
              </Button>
            </PopoverTrigger>
            <PopoverContent
              align="end"
              className="w-72 max-w-[calc(100vw-(--spacing(4)))] gap-1"
              aria-label="Choose a reaction"
            >
              <div className="grid grid-cols-6 gap-1">
                {SHORTCUTS.map(([emoji, label]) => (
                  <Button
                    key={emoji}
                    variant="ghost"
                    size="icon"
                    aria-label={`${emoji} ${label}`}
                    title={label}
                    disabled={pending}
                    aria-pressed={own === emoji}
                    onClick={() => void submit(own === emoji ? null : emoji)}
                  >
                    {emoji}
                  </Button>
                ))}
              </div>
              <Button
                variant="ghost"
                size="sm"
                aria-expanded={more}
                onClick={() => setMore((value) => !value)}
                disabled={pending}
              >
                <Plus data-icon="inline-start" aria-hidden="true" /> More reactions
              </Button>
              {more && (
                <div className="grid grid-cols-5 gap-1">
                  {MORE.map(([emoji, label]) => (
                    <Button
                      key={emoji}
                      variant="ghost"
                      size="icon"
                      aria-label={`${emoji} ${label}`}
                      title={label}
                      disabled={pending}
                      aria-pressed={own === emoji}
                      onClick={() => void submit(own === emoji ? null : emoji)}
                    >
                      {emoji}
                    </Button>
                  ))}
                </div>
              )}
            </PopoverContent>
          </Popover>
        )}
      </fieldset>
      {pending && (
        <p role="status" className="text-xs text-muted-foreground">
          Saving reaction…
        </p>
      )}
      {failed && (
        <div className="flex flex-wrap items-center gap-1 text-xs">
          <p role="alert">Could not save your reaction.</p>
          <Button
            variant="link"
            size="sm"
            className="h-auto p-0"
            onClick={() => void submit(failed.emoji, failed.eventId)}
          >
            Try again
          </Button>
        </div>
      )}
    </div>
  );
}
