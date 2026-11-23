import { Users } from "lucide-react";
import { type KeyboardEventHandler, useEffect, useLayoutEffect, useReducer, useRef, useState } from "react";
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
  onKeyDown: KeyboardEventHandler<HTMLDivElement>;
};

/** max-h-80, the list's height when the window has room for it. */
const FULL_HEIGHT = 320;
/** #1297: the list meets the box with no gap; this much is kept from the window's edge. */
const EDGE = 16;

type Placement = { side: "top" | "bottom"; maxHeight: number };

/**
 * #1287: the side of the message box the list opens on, and how tall it can be there. Above while it fits whole, as
 * the composer sits at the bottom of the Room; otherwise the side with more room, never past the window's edge.
 */
function placeMentionList(box: { top: number; bottom: number }, windowHeight: number): Placement {
  const above = box.top - EDGE;
  const below = windowHeight - box.bottom - EDGE;
  const side = above >= FULL_HEIGHT || above >= below ? "top" : "bottom";
  return { side, maxHeight: Math.max(0, Math.min(FULL_HEIGHT, side === "top" ? above : below)) };
}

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
  const floating = useRef<HTMLDivElement>(null);
  const [placement, setPlacement] = useState<Placement>({ side: "top", maxHeight: FULL_HEIGHT });
  // A new window size measures again; the box growing with the draft re-renders the list, which measures too.
  const [, onResize] = useReducer((count: number) => count + 1, 0);
  useEffect(() => {
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  // Measured after every render, before the paint; the same placement keeps the state, so it does not loop.
  useLayoutEffect(() => {
    const box = floating.current?.parentElement?.getBoundingClientRect();
    if (!box) return;
    const next = placeMentionList(box, window.innerHeight);
    setPlacement((current) => (current.side === next.side && current.maxHeight === next.maxHeight ? current : next));
  });
  const noAgent = !options.some((option) => option.type === "agent");
  return (
    <div
      ref={floating}
      // #716: over the Room, in the warm palette of what floats (index.css).
      data-surface="floating"
      // #1287: hangs from the message box itself, on the side of it the window has room for.
      data-side={placement.side}
      style={{ maxHeight: placement.maxHeight }}
      // #1297: one piece with the box: as wide as its border, against it with no gap, without the border and corners
      // on that side; the box drops its corners there (composer.tsx), and the border takes its color (focus, error).
      className={cn(
        "absolute -inset-x-px z-10 flex flex-col overflow-hidden border border-inherit bg-popover text-popover-foreground",
        placement.side === "top"
          ? "bottom-full mb-px rounded-t-composer rounded-b-none border-b-0"
          : "top-full mt-px rounded-b-composer rounded-t-none border-t-0",
      )}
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
