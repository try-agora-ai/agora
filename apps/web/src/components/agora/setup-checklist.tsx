import type { ChecklistItemId, OnboardingResponse } from "@agora/contracts";
import { ArrowRight, Circle, CircleCheck, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CONNECTIONS_PATH, NEW_CONVERSATION_PATH, PEOPLE_PATH, TOOLS_PATH } from "@/lib/route.ts";

type Props = {
  checklist: OnboardingResponse["checklist"];
  /** Opens a page of Work by its address. */
  go: (path: string) => void;
  /** "Create your team": the team templates, over the page. */
  onCreateTeam: () => void;
  onDismiss: () => void;
};

/** What each row says and where it leads; done is never decided here, only read from the server. */
const ROWS: Record<ChecklistItemId, { label: string; hint: string; path: string | null }> = {
  team: { label: "Create your team", hint: "Start from a ready team of agents.", path: null },
  tool: { label: "Connect a tool", hint: "Let agents act in the apps you use.", path: TOOLS_PATH },
  knowledge: {
    label: "Add knowledge to the Library",
    hint: "Connect Notion or Google Drive, or upload files.",
    path: CONNECTIONS_PATH,
  },
  invite: { label: "Invite a teammate", hint: "Work with people and agents together.", path: PEOPLE_PATH },
  ask: {
    label: "Ask an agent something",
    hint: "Mention an agent in a Room, or ask Metis here.",
    path: NEW_CONVERSATION_PATH,
  },
};

/**
 * Launch pack (ADR-0117): "Get started", the first-run checklist on Work's home, for the Owner of a new workspace.
 * Each row is done by the workspace's data and leads to where it is done; Dismiss closes it for good.
 */
export function SetupChecklist({ checklist, go, onCreateTeam, onDismiss }: Props) {
  const done = checklist.items.filter((item) => item.done).length;
  return (
    <section
      aria-labelledby="setup-checklist-title"
      className="flex flex-col gap-3 rounded-xl border border-border p-4"
    >
      <div className="flex items-start gap-3">
        <div className="flex flex-1 flex-col gap-0.5">
          <h2 id="setup-checklist-title" className="text-sm leading-normal font-semibold">
            Get started
          </h2>
          <p className="text-13 leading-5 text-muted-foreground">
            {done} of {checklist.items.length} done
          </p>
        </div>
        <Button type="button" variant="ghost" size="icon-sm" onClick={onDismiss} aria-label="Dismiss Get started">
          <X aria-hidden />
        </Button>
      </div>
      <ul className="flex flex-col">
        {checklist.items.map((item) => {
          const row = ROWS[item.id];
          const Mark = item.done ? CircleCheck : Circle;
          return (
            <li key={item.id} className="flex items-center gap-3 py-1.5">
              <Mark aria-hidden className={item.done ? "size-4 text-primary" : "size-4 text-muted-foreground"} />
              <div className="flex flex-1 flex-col">
                <span
                  className={item.done ? "text-13 leading-5 text-muted-foreground line-through" : "text-13 leading-5"}
                >
                  {row.label}
                  <span className="sr-only">{item.done ? " (done)" : " (to do)"}</span>
                </span>
                {!item.done && <span className="text-xs leading-normal text-muted-foreground">{row.hint}</span>}
              </div>
              {!item.done && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-label={row.label}
                  onClick={() => (row.path === null ? onCreateTeam() : go(row.path))}
                >
                  <ArrowRight aria-hidden />
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
