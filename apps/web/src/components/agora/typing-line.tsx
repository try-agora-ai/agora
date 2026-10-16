import { WorkingDots } from "./working-dots.tsx";

type Props = {
  /** The names of who is writing, never the person who sees the line. */
  names: string[];
};

/** "Ana", "Ana and Bruno", "Ana, Bruno and Carla". */
function together(names: string[]): string {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/**
 * Who is writing in the Room (#15), just above the composer. Figma has no typing state yet; it follows
 * Conversation / Working line (380:23138), State=One and Several, Placement=Inline: the dots, the names in medium
 * and the rest muted, 13 px. Nothing is shown while nobody writes.
 */
export function TypingLine({ names }: Props) {
  if (names.length === 0) return null;
  return (
    <div role="status" aria-label="Typing" className="flex items-center gap-2 py-1 text-[13px] leading-5">
      <WorkingDots />
      <p className="truncate">
        <span className="font-medium text-foreground">{together(names)}</span>{" "}
        <span className="text-muted-foreground">{names.length === 1 ? "is typing…" : "are typing…"}</span>
      </p>
    </div>
  );
}
