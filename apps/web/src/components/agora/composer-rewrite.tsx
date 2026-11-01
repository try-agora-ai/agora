import type { DraftRewriteStyle } from "@agora/contracts";
import { PencilSparkles } from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ComposerAction } from "./composer-action.tsx";

// #709 (d2), ADR-0084: the composer's "Write with AI", as Gmail's "Help me write": the draft rewritten by the
// workspace's model, shown as a suggestion the person takes or leaves. Nothing is sent by it.

/** Has the draft rewritten in `style`; `message` says why it was not. */
export type ComposerRewrite = (
  text: string,
  style: DraftRewriteStyle,
) => Promise<{ ok: true; text: string } | { ok: false; message: string }>;

type Rewrite = { state: "asking" } | { state: "suggested"; text: string } | { state: "failed"; message: string };

const STYLES: ReadonlyArray<readonly [DraftRewriteStyle, string]> = [
  ["fix", "Fix"],
  ["shorten", "Shorten"],
  ["formal", "More formal"],
];

/** The rewrite asked last: the answer to an ask left behind (the message sent meanwhile, or another ask) is not shown. */
export function useDraftRewrite() {
  const [current, setCurrent] = useState<Rewrite | null>(null);
  const latest = useRef<object | null>(null);
  async function ask(rewrite: ComposerRewrite, text: string, style: DraftRewriteStyle) {
    const asked = {};
    latest.current = asked;
    setCurrent({ state: "asking" });
    const result = await rewrite(text, style);
    if (latest.current !== asked) return;
    setCurrent(result.ok ? { state: "suggested", text: result.text } : { state: "failed", message: result.message });
  }
  function clear() {
    latest.current = null;
    setCurrent(null);
  }
  return { current, ask, clear };
}

/** The action of the composer's bar, with the styles in its menu; `disabled` while there is nothing to rewrite. */
export function RewriteAction({
  disabled,
  onChoose,
}: {
  disabled: boolean;
  onChoose: (style: DraftRewriteStyle) => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <ComposerAction label="Write with AI">
          <PencilSparkles className="size-5" />
        </ComposerAction>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start">
        {STYLES.map(([style, label]) => (
          <DropdownMenuItem key={style} disabled={disabled} onSelect={() => onChoose(style)}>
            {label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Over the composer: the rewrite on its way, why it did not come, or the suggestion to replace the draft with. */
export function RewriteNote({
  rewrite,
  onReplace,
  onDiscard,
}: {
  rewrite: Rewrite | null;
  onReplace: (text: string) => void;
  onDiscard: () => void;
}) {
  if (rewrite?.state === "asking") {
    return (
      <p role="status" aria-label="Write with AI" className="text-xs leading-normal text-muted-foreground">
        Rewriting…
      </p>
    );
  }
  if (rewrite?.state === "failed") {
    return (
      <p role="alert" className="text-xs leading-normal font-medium text-destructive">
        {rewrite.message}
      </p>
    );
  }
  if (rewrite?.state === "suggested") {
    return (
      <section
        aria-label="Suggestion"
        className="flex flex-col gap-2 rounded-[var(--composer-radius)] border border-border bg-muted p-3"
      >
        <p className="text-sm leading-normal break-words whitespace-pre-wrap">{rewrite.text}</p>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={onDiscard}>
            Discard
          </Button>
          <Button type="button" size="sm" onClick={() => onReplace(rewrite.text)}>
            Replace
          </Button>
        </div>
      </section>
    );
  }
  return null;
}
