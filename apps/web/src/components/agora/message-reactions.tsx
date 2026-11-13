import type { ReactionEmoji } from "@agora/contracts";
import { Plus, SmilePlus } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { HOVER_REVEAL } from "@/lib/hover-reveal.ts";
import { reactionAuthorId } from "@/lib/message-reactions.ts";
import { cn } from "@/lib/utils.ts";

type MessageReaction = ({ userId: string } | { agentId: string }) & { emoji: ReactionEmoji };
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

/** Shared summary: selection styling follows the same aria-pressed state that announces the person's choice. */
function ReactionGroups({
  reactions,
  userId,
  nameOf,
  disabled,
  onChoose,
}: Pick<MessageReactionsProps, "reactions" | "userId" | "nameOf"> & {
  disabled: boolean;
  onChoose: (emoji: ReactionEmoji | null) => void;
}) {
  const own = reactions.find((reaction) => reactionAuthorId(reaction) === userId)?.emoji;
  const groups = [...new Set(reactions.map((reaction) => reaction.emoji))].map((emoji) => ({
    emoji,
    people: reactions.filter((reaction) => reaction.emoji === emoji).map(reactionAuthorId),
  }));
  return (
    <>
      {groups.map(({ emoji, people }) => (
        <Button
          key={emoji}
          variant="outline"
          size="sm"
          disabled={disabled}
          aria-pressed={own === emoji}
          aria-label={`${emoji} ${people.length} reaction${people.length === 1 ? "" : "s"}${own === emoji ? ", including you. Remove reaction" : ". React"}`}
          title={people.map((id) => (id === userId ? "You" : nameOf(id))).join(", ")}
          onClick={() => onChoose(own === emoji ? null : emoji)}
          className="min-h-9 gap-1 rounded-full px-2.5 aria-pressed:border-transparent aria-pressed:bg-secondary aria-pressed:text-secondary-foreground aria-pressed:hover:bg-secondary/80"
        >
          <span aria-hidden="true">{emoji}</span>
          <span aria-hidden="true">{people.length}</span>
        </Button>
      ))}
    </>
  );
}

/** People who can only read get the same counts; only the editor owns a picker and sends changes. */
export function MessageReactions(props: MessageReactionsProps) {
  if (props.onChange) return <EditableMessageReactions {...props} onChange={props.onChange} />;
  if (props.reactions.length === 0) return null;
  return (
    <div className="flex max-w-full flex-col gap-1">
      <fieldset className="flex min-w-0 flex-wrap items-center gap-1" aria-label="Reactions">
        <ReactionGroups {...props} disabled onChoose={() => undefined} />
      </fieldset>
    </div>
  );
}

/** The controls stay outside the message text and use the same surface on either side of the conversation. */
function EditableMessageReactions({
  reactions,
  userId,
  nameOf,
  onChange,
}: MessageReactionsProps & { onChange: NonNullable<MessageReactionsProps["onChange"]> }) {
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState<{ emoji: ReactionEmoji | null; eventId: string }>();
  const own = reactions.find((reaction) => reactionAuthorId(reaction) === userId)?.emoji;
  async function submit(emoji: ReactionEmoji | null, eventId: string = crypto.randomUUID()) {
    setPending(true);
    setFailed(undefined);
    try {
      await onChange(emoji, eventId);
      setOpen(false);
    } catch {
      setFailed({ emoji, eventId });
    } finally {
      setPending(false);
    }
  }
  return (
    <div className="flex max-w-full flex-col gap-1">
      <fieldset className="flex min-w-0 flex-wrap items-center gap-1" aria-label="Reactions">
        <ReactionGroups
          reactions={reactions}
          userId={userId}
          nameOf={nameOf}
          disabled={pending}
          onChoose={(emoji) => void submit(emoji)}
        />
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Add reaction"
              disabled={pending}
              data-reveal="hover"
              className={cn("size-9 rounded-full", HOVER_REVEAL)}
            >
              <SmilePlus data-icon="inline-start" aria-hidden="true" />
            </Button>
          </PopoverTrigger>
          <PopoverContent
            align="end"
            className="w-72 max-w-[calc(100vw-(--spacing(4)))] gap-1"
            aria-label="Choose a reaction"
          >
            <ReactionPicker own={own} pending={pending} onChoose={(emoji) => void submit(emoji)} />
          </PopoverContent>
        </Popover>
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

/** The extra palette belongs to the mounted picker, so every reopening starts collapsed. */
function ReactionPicker({
  own,
  pending,
  onChoose,
}: {
  own: ReactionEmoji | undefined;
  pending: boolean;
  onChoose: (emoji: ReactionEmoji | null) => void;
}) {
  const [more, setMore] = useState(false);
  return (
    <>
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
            onClick={() => onChoose(own === emoji ? null : emoji)}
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
              onClick={() => onChoose(own === emoji ? null : emoji)}
            >
              {emoji}
            </Button>
          ))}
        </div>
      )}
    </>
  );
}
