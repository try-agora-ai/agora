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
/** mb-2 / mt-2 between the list and the box (#1303), and the same again from the window's edge. */
const GAP = 8;

type Placement = { side: "top" | "bottom"; maxHeight: number };

/**
 * #1287: the side of the message box the list opens on, and how tall it can be there. Above while it fits whole, as
 * the composer sits at the bottom of the Room; otherwise the side with more room, never past the window's edge.
 */
function placeMentionList(box: { top: number; bottom: number }, windowHeight: number): Placement {
  const above = box.top - 2 * GAP;
  const below = windowHeight - box.bottom - 2 * GAP;
  const side = above >= FULL_HEIGHT || above >= below ? "top" : "bottom";
  return { side, maxHeight: Math.max(0, Math.min(FULL_HEIGHT, side === "top" ? above : below)) };
}

/**
 * pen.dev: Conversation / Mention list (State=Default|Filtering|Keyboard|No matching agents|No results|No agents, #17,
 * #93); each State is what these props show, not a prop. Who can be mentioned, in a card of its own that floats over
 * the composer (#1303), one Agents / Mention option per row, under an "Agents" and a "People" title when it has both. The textarea keeps the focus: arrows move the active row, Enter or Tab chooses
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
  // #1303: titled sections only when both kinds are there; the order within each is the order given.
  const sectioned = !noAgent && options.some((option) => option.type !== "agent");
  const sections = sectioned
    ? (["agent", "user"] as const).map((type) => ({
        type,
        title: type === "agent" ? "Agents" : "People",
        entries: options.flatMap((option, index) => (option.type === type ? [{ option, index }] : [])),
      }))
    : [{ type: null, title: null, entries: options.map((option, index) => ({ option, index })) }];
  return (
    <div
      ref={floating}
      // #716: over the Room, in the warm palette of what floats (index.css).
      data-surface="floating"
      // #1287: hangs from the message box itself, on the side of it the window has room for.
      data-side={placement.side}
      style={{ maxHeight: placement.maxHeight }}
      // #1303: a popover card of its own, apart from the box by a small gap, narrower than it and at its start, where the
      // `@` is written, and narrower than the box on a phone too; the box keeps its own corners and border.
      className={cn(
        "absolute left-0 z-10 flex w-80 max-w-[calc(100%-(--spacing(8)))] flex-col overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-dialog",
        placement.side === "top" ? "bottom-full mb-2" : "top-full mt-2",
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
        {sections.map(({ type, title, entries }) => {
          const rows = entries.map(({ option, index }) => (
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
          ));
          if (title === null) return rows;
          const titleId = `${id}-${type}`;
          return (
            // A fieldset is a group: the listbox's options under a title (ARIA group in a listbox).
            <fieldset key={type} aria-labelledby={titleId} className="m-0 flex min-w-0 flex-col border-0 p-0">
              <p
                id={titleId}
                role="presentation"
                className="px-3 pt-2 pb-1 text-xs leading-normal font-medium text-muted-foreground"
              >
                {title}
              </p>
              {rows}
            </fieldset>
          );
        })}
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
