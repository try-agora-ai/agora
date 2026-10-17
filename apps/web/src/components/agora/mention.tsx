import type { ReactNode } from "react";
import { AgentBadge } from "./agent-badge.tsx";

type Props = {
  kind: "agent" | "person";
  /** Message: the name highlighted, with the Agent badge after an agent. Composer: only the highlight behind the text. */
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
    <span className="inline-flex items-baseline gap-1">
      <span data-mention={type} className="rounded-sm bg-accent px-0.5 font-medium text-accent-foreground">
        {children}
      </span>
      {kind === "agent" && <AgentBadge />}
    </span>
  );
}
