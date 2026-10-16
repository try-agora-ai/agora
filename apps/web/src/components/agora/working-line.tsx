import { cn } from "@/lib/utils.ts";
import { WorkingDots } from "./working-dots.tsx";

type Props = {
  /** The agents whose run is working, each once (#19). */
  names: string[];
  /** pen.dev Placement: after the last message, or pinned above the composer while the conversation is scrolled up. */
  placement: "inline" | "pinned";
};

/** #19: "Atlas", "Atlas and Iris", and from three agents on two names and how many more, so the line never wraps. */
function agentsOf(names: string[]): string {
  const [first = "", second = ""] = names;
  if (names.length === 1) return first;
  if (names.length === 2) return `${first} and ${second}`;
  return `${first}, ${second} and ${names.length - 2} more`;
}

/**
 * pen.dev: Conversation / Working line (State=One|Several, Placement=Inline|Pinned; #176). The only sign of agent
 * work in the conversation, one line for the whole Room: the dots, the agents in medium and what they do muted, 13 px.
 * Nothing of it enters the Room's log. Nothing is shown while no agent works. View, which opens the Activity panel,
 * comes with the panel.
 */
export function WorkingLine({ names, placement }: Props) {
  if (names.length === 0) return null;
  return (
    <div
      role="status"
      aria-label="Agents working"
      data-placement={placement}
      className={cn(
        "flex items-center gap-2 text-[13px] leading-5",
        placement === "inline"
          ? "py-1 pl-10"
          : "self-center rounded-lg border border-border bg-background px-3 py-2 shadow-pinned",
      )}
    >
      <WorkingDots />
      <p className="flex min-w-0 items-center gap-1">
        <span className="truncate font-medium text-foreground">{agentsOf(names)}</span>{" "}
        <span className="shrink-0 text-muted-foreground">{names.length === 1 ? "is writing…" : "are writing…"}</span>
      </p>
    </div>
  );
}
