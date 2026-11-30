import type { BillingOverviewResponse, ChecklistItemId, OnboardingResponse } from "@agora/contracts";
import { ArrowRight, Circle, CircleCheck, X } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { type ApiClient, fetchBillingOverview } from "@/lib/api.ts";
import { formatCredits } from "@/lib/credits.ts";
import { formatDate } from "@/lib/date-format.ts";
import { CONNECTIONS_PATH, NEW_CONVERSATION_PATH, PEOPLE_PATH, TOOLS_PATH } from "@/lib/route.ts";

type Props = {
  client: ApiClient;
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
 * Launch pack (ADR-0121): "Get started", the first-run checklist on Work's home, for the Owner of a new workspace.
 * Each row is done by the workspace's data and leads to where it is done; Dismiss closes it for good.
 */
export function SetupChecklist({ client, checklist, go, onCreateTeam, onDismiss }: Props) {
  const done = checklist.items.filter((item) => item.done).length;
  const trial = useTrial(client);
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
          {trial !== null && <p className="text-xs leading-normal text-muted-foreground">{trial}</p>}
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

/**
 * #1412 (ADR-0172): on the Trial, the credits used of the Trial's and when it ends, from Billing; nothing on another
 * plan, or when Billing cannot be read.
 */
function useTrial(client: ApiClient): string | null {
  const [overview, setOverview] = useState<BillingOverviewResponse | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    void fetchBillingOverview(client, controller.signal).then((result) => {
      if (!controller.signal.aborted && result.ok) setOverview(result.value);
    });
    return () => controller.abort();
  }, [client]);
  if (overview === null || overview.plan !== "trial") return null;
  const { cycleUsedMillicredits, cycleGrantedMillicredits } = overview.credits;
  const used = `${formatCredits(cycleUsedMillicredits)} of ${formatCredits(cycleGrantedMillicredits)} Trial credits used`;
  return overview.cycle === null ? used : `${used} · ends on ${formatDate(new Date(overview.cycle.endsAt))}`;
}
