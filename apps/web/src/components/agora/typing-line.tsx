import type { ReactNode } from "react";
import { cn } from "@/lib/utils.ts";
import { WorkingDots } from "./working-dots.tsx";

type Props = {
  /** The names of who is writing, never the person who sees the line. */
  names: string[];
  className?: string;
};

const Name = ({ children }: { children: ReactNode }) => <span className="font-medium text-foreground">{children}</span>;
const Rest = ({ children }: { children: ReactNode }) => <span className="text-muted-foreground">{children}</span>;

/**
 * pen.dev Count=One|Two|Many: "Ana is typing…", "Ana and Bruno are typing…" and, from three people on, two names and
 * how many others, "Ana, Bruno and 2 others are typing…", so the line never wraps.
 */
function wordsOf(names: string[]): ReactNode {
  const [first = "", second = ""] = names;
  if (names.length === 1) {
    return (
      <>
        <Name>{first}</Name> <Rest>is typing…</Rest>
      </>
    );
  }
  if (names.length === 2) {
    return (
      <>
        <Name>{first}</Name> <Rest>and</Rest> <Name>{second}</Name> <Rest>are typing…</Rest>
      </>
    );
  }
  const others = names.length - 2;
  return (
    <>
      <Name>{first},</Name> <Name>{second}</Name> <Rest>and</Rest>{" "}
      <Name>{others === 1 ? "1 other" : `${others} others`}</Name> <Rest>are typing…</Rest>
    </>
  );
}

/**
 * pen.dev: Conversation / Typing line (#138). Who is writing in the Room (#15), just above the composer, after
 * Conversation / Working line (Placement=Inline): the dots, the names in medium and the rest muted, 13 px. Nothing is
 * shown while nobody writes.
 */
export function TypingLine({ names, className }: Props) {
  if (names.length === 0) return null;
  return (
    <div role="status" aria-label="Typing" className={cn("flex items-center gap-2 py-1 text-13 leading-5", className)}>
      <WorkingDots />
      <p className="truncate">{wordsOf(names)}</p>
    </div>
  );
}
