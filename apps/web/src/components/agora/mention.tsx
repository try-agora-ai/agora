import type { ReactNode } from "react";
import { cn } from "@/lib/utils.ts";

type Props = {
  kind: "agent" | "person";
  /**
   * Message: the name highlighted, in the agent mention's tint for an agent (#728) and the accent for a person (#482:
   * no badge in the sentence). Composer: only the highlight behind the text.
   */
  place: "message" | "composer";
  /** The `@Name` as it shows. */
  children: ReactNode;
};

/**
 * pen.dev: Conversation / Mention (Kind=Agent|Person, Place=Message|Composer, #17). In the composer it sits behind the
 * textarea, so its text is transparent: the person sees and edits the textarea's.
 */
export function Mention({ kind, place, children }: Props) {
  const type = kind === "agent" ? "agent" : "user";
  if (place === "composer") {
    return (
      <mark data-draft-mention={type} className="rounded-sm bg-accent text-transparent">
        {children}
      </mark>
    );
  }
  return (
    <span
      data-mention={type}
      className={cn(
        "rounded-sm px-0.5 font-medium",
        kind === "agent" ? "bg-agent-mention text-agent-mention-foreground" : "bg-accent text-accent-foreground",
      )}
    >
      {children}
    </span>
  );
}
