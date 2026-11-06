import { Users } from "lucide-react";
import { type KeyboardEventHandler, useLayoutEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import type { MentionTarget } from "@/lib/mentions.ts";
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
  onKeyDown: KeyboardEventHandler<HTMLDivElement>;
};

/**
 * pen.dev: Conversation / Mention list (State=Default|Filtering|Keyboard|No matching agents|No results|No agents, #17,
 * #93); each State is what these props show, not a prop. Who can be mentioned, over the composer and as wide as it,
 * one Agents / Mention option per row. The textarea keeps the focus: arrows move the active row, Enter or Tab chooses
 * it, Esc closes. The scrollable list is also a Tab stop and uses the same keys, returning focus to the textarea.
 */
export function MentionList({ id, options, activeIndex, hasAgents, onChoose, onViewMembers, onKeyDown }: Props) {
  const activeOption = useRef<HTMLDivElement>(null);
  const activeTarget = options[activeIndex];
  const activeOptionKey = activeTarget ? `${activeTarget.type}:${activeTarget.id}` : null;
  useLayoutEffect(() => {
    activeOption.current?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
  }, [activeOptionKey]);
  const noAgent = !options.some((option) => option.type === "agent");
  return (
    <div
      // #716: over the Room, in the warm palette of what floats (index.css).
      data-surface="floating"
      className="absolute right-0 bottom-full left-0 z-10 mb-2 flex max-h-80 flex-col overflow-hidden rounded-lg border border-border bg-popover text-popover-foreground shadow-md"
    >
      <div
        id={id}
        role="listbox"
        aria-label="Mention"
        tabIndex={0}
        aria-activedescendant={options.length > 0 ? `${id}-${activeIndex}` : undefined}
        onKeyDown={onKeyDown}
        className="flex min-h-0 flex-col overflow-y-auto p-1"
      >
        {noAgent && (
          <p className="px-3 py-2 text-xs leading-normal text-muted-foreground">
            {hasAgents ? "No matching agents." : "No agents in this Room yet."}
          </p>
        )}
        {options.map((option, index) => (
          <div
            key={`${option.type}:${option.id}`}
            id={`${id}-${index}`}
            ref={index === activeIndex ? activeOption : undefined}
            role="option"
            aria-selected={index === activeIndex}
            tabIndex={-1}
            // Chosen on the press, before the textarea would lose the focus.
            onMouseDown={(event) => {
              event.preventDefault();
              onChoose(option);
            }}
            className="flex cursor-pointer rounded-md"
          >
            <MentionOption
              agentId={option.id}
              kind={option.type === "agent" ? "agent" : "person"}
              state={index === activeIndex ? "active" : "default"}
              name={option.name}
            />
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
