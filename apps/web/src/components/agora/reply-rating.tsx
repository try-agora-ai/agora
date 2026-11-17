import type { CorrectionReason, RateReplyBody, ReplyRating as Rating } from "@agora/contracts";
import { ThumbsDown, ThumbsUp } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { Textarea } from "@/components/ui/textarea";
import { HOVER_REVEAL } from "@/lib/hover-reveal.ts";
import { cn } from "@/lib/utils.ts";

const REASONS: Array<[CorrectionReason, string]> = [
  ["wrong_facts", "Wrong facts"],
  ["missed_context", "Missed context"],
  ["tone", "Tone"],
  ["other", "Other"],
];

/** What the screen learns from a rating it sent: saved, or the words to show beside the thumbs. */
export type RateResult = { ok: true } | { ok: false; message: string };

type Props = {
  agentName: string;
  /** The reader's own rating of this reply, if any. */
  current: Rating | undefined;
  onRate: (body: RateReplyBody) => Promise<RateResult>;
};

/**
 * Launch pack: a member's private 👍/👎 on an agent's reply. 👎 saves at once and opens "What was wrong?", whose
 * correction is noted privately or, with Redo, posted in the Room as the member's message to the same agent.
 */
export function ReplyRating({ agentName, current, onRate }: Props) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<CorrectionReason | undefined>(current?.reason ?? undefined);
  const [note, setNote] = useState(current?.note ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [noted, setNoted] = useState<string | null>(null);
  const rating = current?.rating ?? null;

  async function send(body: RateReplyBody) {
    setBusy(true);
    setError(null);
    const result = await onRate(body);
    setBusy(false);
    if (!result.ok) setError(result.message);
    return result.ok;
  }

  async function thumbsDown() {
    if (rating === "down") {
      await send({ rating: null });
      return;
    }
    setNoted(null);
    if (await send({ rating: "down" })) setOpen(true);
  }

  async function correct(askAgain: boolean) {
    const body: RateReplyBody = {
      rating: "down",
      ...(reason && { reason }),
      ...(note.trim() && { note: note.trim() }),
      ...(askAgain && { askAgain: { eventId: crypto.randomUUID() } }),
    };
    if (await send(body)) {
      setOpen(false);
      setNoted(askAgain ? `Asked ${agentName} to redo it.` : "Noted. Only you see this.");
    }
  }

  return (
    <div className="flex flex-col gap-1">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverAnchor asChild>
          {/* Until the person rates, 👍/👎 wait for the hover; a rating given stays in view. */}
          <fieldset
            className={cn("m-0 flex items-center gap-1 border-0 p-0", rating === null && !open && HOVER_REVEAL)}
            data-reveal={rating === null && !open ? "hover" : undefined}
            aria-label="Rate this reply"
          >
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Good reply"
              aria-pressed={rating === "up"}
              disabled={busy}
              className="aria-pressed:bg-secondary aria-pressed:text-secondary-foreground"
              onClick={() => void send({ rating: rating === "up" ? null : "up" }).then(() => setNoted(null))}
            >
              <ThumbsUp aria-hidden />
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Bad reply"
              aria-pressed={rating === "down"}
              disabled={busy}
              className="aria-pressed:bg-secondary aria-pressed:text-secondary-foreground"
              onClick={() => void thumbsDown()}
            >
              <ThumbsDown aria-hidden />
            </Button>
          </fieldset>
        </PopoverAnchor>
        <PopoverContent align="start" className="flex w-80 flex-col gap-3" aria-label="What was wrong?">
          <div className="flex flex-col gap-1">
            <p className="text-sm font-semibold">What was wrong?</p>
            <p className="text-xs text-muted-foreground">Only you see this, unless you ask {agentName} to redo it.</p>
          </div>
          <fieldset className="m-0 flex flex-wrap gap-1 border-0 p-0" aria-label="Reason">
            {REASONS.map(([value, label]) => (
              <Button
                key={value}
                variant="outline"
                size="sm"
                aria-pressed={reason === value}
                className="rounded-full aria-pressed:border-transparent aria-pressed:bg-secondary aria-pressed:text-secondary-foreground"
                onClick={() => setReason(reason === value ? undefined : value)}
              >
                {label}
              </Button>
            ))}
          </fieldset>
          <Textarea
            aria-label="Details"
            placeholder="Add details (optional)"
            maxLength={500}
            value={note}
            onChange={(event) => setNote(event.target.value)}
          />
          {error && (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => void correct(false)}>
              Just note it
            </Button>
            <Button size="sm" disabled={busy} onClick={() => void correct(true)}>
              Redo
            </Button>
          </div>
        </PopoverContent>
      </Popover>
      {!open && error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      {noted && (
        <p role="status" className="text-xs text-muted-foreground">
          {noted}
        </p>
      )}
    </div>
  );
}
