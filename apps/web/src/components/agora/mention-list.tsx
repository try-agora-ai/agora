import { Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { MentionTarget } from "@/lib/mentions.ts";
import { cn } from "@/lib/utils.ts";
import { MentionOption } from "./mention-option.tsx";

type Props = {
  id: string;
  /** Who matches what follows the `@`: agents first, then people. */
  options: MentionTarget[];
  activeIndex: number;
  /** Whether the Room has an agent that can be mentioned at all. */
  hasAgents: boolean;
  onChoose: (target: MentionTarget) => void;
  onViewMembers: () => void;
};

/**
 * The list of who can be mentioned, over the composer (#17). Figma: Agents / Mention option for each row; the list
 * itself is not drawn yet and is a popover of the library's look. The textarea keeps the focus: arrows move the
 * active row, Enter or Tab chooses it, Esc closes.
 */
export function MentionList({ id, options, activeIndex, hasAgents, onChoose, onViewMembers }: Props) {
  const noAgent = !options.some((option) => option.type === "agent");
  return (
    <div className="absolute right-0 bottom-full left-0 z-10 mb-2 flex max-h-80 flex-col overflow-hidden rounded-lg border border-border bg-popover text-popover-foreground shadow-md">
      <div id={id} role="listbox" aria-label="Mention" className="flex min-h-0 flex-col overflow-y-auto p-1">
        {noAgent && (
          <p className="px-3 py-2 text-xs leading-[18px] text-muted-foreground">
            {hasAgents ? "No matching agents." : "No agents in this Room yet."}
          </p>
        )}
        {options.map((option, index) => (
          <div
            key={`${option.type}:${option.id}`}
            id={`${id}-${index}`}
            role="option"
            aria-selected={index === activeIndex}
            tabIndex={-1}
            // Chosen on the press, before the textarea would lose the focus.
            onMouseDown={(event) => {
              event.preventDefault();
              onChoose(option);
            }}
            className={cn("flex cursor-pointer rounded-md", index === activeIndex && "bg-muted")}
          >
            <MentionOption kind={option.type === "agent" ? "agent" : "person"} name={option.name} />
          </div>
        ))}
      </div>
      <div className="border-t border-border p-1">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="w-full justify-start"
          onMouseDown={(event) => event.preventDefault()}
          onClick={onViewMembers}
        >
          <Users aria-hidden />
          View Room members
        </Button>
      </div>
    </div>
  );
}
