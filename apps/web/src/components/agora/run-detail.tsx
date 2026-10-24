import type { WorkspaceRunResponse, WorkspaceRunsResponse } from "@agora/contracts";
import { Hash, XIcon } from "lucide-react";
import { Dialog as DialogPrimitive } from "radix-ui";
import { Button } from "@/components/ui/button";
import { DialogOverlay, DialogPortal } from "@/components/ui/dialog";
import { Separator } from "@/components/ui/separator";
import { Sheet, SheetClose, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "./badge.tsx";
import { CheckerResult } from "./checker-result.tsx";
import { GateStep } from "./gate-step.tsx";
import { Notice } from "./notice.tsx";
import { formatRunCost, RUN_STATE } from "./run-row.tsx";

type Run = WorkspaceRunsResponse["runs"][number];
type Detail = WorkspaceRunResponse;

/** The gate's decisions and the checker's verdict of the open run, while they load and once they did or did not. */
export type RunDecisions = { kind: "loading" } | { kind: "loaded"; detail: Detail } | { kind: "failed" };

type Props = {
  /** The run whose detail is open, as the list has it; `null` closes it. */
  run: Run | null;
  decisions: RunDecisions;
  onClose: () => void;
};

const DAY = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });
const TIME = new Intl.DateTimeFormat("en-US", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});
const time = (iso: string) => TIME.format(new Date(iso));

const REASON = { permissions_changed: "permissions changed", citation_outside_room: "citation outside the Room" };

/** Why the gate took the decision, in words; a release posted the answer. */
function reasonOf(step: Detail["gate"][number]): string {
  if (step.reason === null) return "posted to the Room";
  if (step.decision === "held") return `${REASON[step.reason]} · no redos left, nothing was posted`;
  return REASON[step.reason];
}

const FAILURE = { timeout: "timeout · no answer in 10 s", error: "error" };

/** Whether the run ended without posting its answer, which leaves the checker nothing to read. */
const postedNothing = (run: Run) =>
  run.gate?.decision === "held" ||
  (run.finishedAt !== null && run.outcome !== "posted" && run.outcome !== "partial_posted");

function Checker({ run, checker }: { run: Run; checker: Detail["checker"] }) {
  if (checker === null) {
    return postedNothing(run) ? (
      <CheckerResult result="none" note="The run posted nothing, so there was nothing to check." />
    ) : (
      <CheckerResult result="none" />
    );
  }
  const at = time(checker.at);
  if (checker.verdict === "failed") {
    return <CheckerResult result="error" detail={FAILURE[checker.failure ?? "error"]} time={at} />;
  }
  const detail = `Score ${(checker.score ?? 0).toFixed(2)}`;
  return <CheckerResult result={checker.verdict === "flagged" ? "flagged" : "notFlagged"} detail={detail} time={at} />;
}

function Section({ title, description, children }: { title: string; description: string; children: React.ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2 className="text-sm font-semibold">{title}</h2>
        <p className="text-13 leading-normal text-muted-foreground">{description}</p>
      </div>
      {children}
    </section>
  );
}

/**
 * The detail of a run of Manage → Runs (#300: Manage / Runs / Detail), in a Sheet from the right, 560 wide: who asked,
 * when, the agent's version and the cost; the gate's decisions in the order it took them, each with its time and
 * reason; and the checker's verdict. Ids, times, words and scores only, never the text of a message (epic #3, P11).
 * Built from the Sheet's parts, as AgentProfile, because its overlay takes no class.
 */
export function RunDetail({ run: listed, decisions: given, onClose }: Props) {
  // A detail of the run opened before lasts until the new one starts loading: it is not this run's.
  const decisions: RunDecisions =
    given.kind === "loaded" && given.detail.run.id !== listed?.id ? { kind: "loading" } : given;
  // The list's row shows at once; the detail, once loaded, brings the run as it is now.
  const run = decisions.kind === "loaded" ? decisions.detail.run : listed;
  return (
    <Sheet open={run !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogPortal>
        <DialogOverlay className="bg-foreground/50 supports-backdrop-filter:backdrop-blur-none" />
        <DialogPrimitive.Content
          data-slot="sheet-content"
          className="fixed inset-y-0 right-0 z-50 flex h-full w-full flex-col gap-6 overflow-y-auto border-l bg-background p-6 text-sm outline-none duration-200 data-open:animate-in data-open:slide-in-from-right-10 data-closed:animate-out data-closed:slide-out-to-right-10 sm:max-w-140"
        >
          {run !== null && (
            <>
              <div className="flex gap-3">
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <div className="flex items-center gap-2">
                    <SheetTitle className="truncate text-lg leading-6 font-semibold">{run.agentName}</SheetTitle>
                    <Badge variant={RUN_STATE[run.status].variant}>{RUN_STATE[run.status].label}</Badge>
                  </div>
                  <span className="flex items-center gap-1 text-sm leading-4 text-muted-foreground">
                    <Hash aria-hidden className="size-4 shrink-0" />
                    <span className="truncate">{run.roomName}</span>
                  </span>
                  <SheetDescription className="text-xs leading-4">{run.id}</SheetDescription>
                </div>
                <SheetClose asChild>
                  <Button variant="ghost" size="icon-sm" className="text-foreground hover:text-foreground">
                    <XIcon />
                    <span className="sr-only">Close</span>
                  </Button>
                </SheetClose>
              </div>
              <dl className="grid grid-cols-[120px_1fr] gap-x-6 gap-y-3 text-sm leading-4.5">
                <dt className="text-muted-foreground">Asked by</dt>
                <dd>{run.requesterName}</dd>
                <dt className="text-muted-foreground">Started</dt>
                <dd>
                  {run.startedAt === null ? "—" : `${DAY.format(new Date(run.startedAt))}, ${time(run.startedAt)}`}
                </dd>
                <dt className="text-muted-foreground">Agent</dt>
                <dd>{`v${run.agentVersion} · ${run.model}`}</dd>
                <dt className="text-muted-foreground">Cost</dt>
                <dd>{formatRunCost(run.costMicroUsd)}</dd>
              </dl>
              <Separator />
              {decisions.kind === "loading" && <Skeleton className="h-44" />}
              {decisions.kind === "failed" && <Notice>Couldn't load the run. Try again.</Notice>}
              {decisions.kind === "loaded" && (
                <>
                  <Section
                    title="Gate"
                    description={`Each answer is checked before it reaches the Room. When a check fails, the answer is written again, up to 2 times, and the Room keeps seeing "${run.agentName} is writing…".`}
                  >
                    {decisions.detail.gate.length === 0 ? (
                      <span className="text-13 leading-5 text-muted-foreground">—</span>
                    ) : (
                      <ul aria-label="Gate decisions" className="flex flex-col gap-4">
                        {decisions.detail.gate.map((step) => (
                          <GateStep
                            key={`${step.decision}-${step.at}-${step.reason}`}
                            decision={step.decision}
                            time={time(step.at)}
                            reason={reasonOf(step)}
                          />
                        ))}
                      </ul>
                    )}
                  </Section>
                  <Separator />
                  <Section
                    title="Checker"
                    description="Reads the answer after it's posted and records what it finds. For now it only observes: it never holds or releases an answer."
                  >
                    <Checker run={run} checker={decisions.detail.checker} />
                  </Section>
                </>
              )}
              <p className="mt-auto text-xs leading-normal text-muted-foreground">
                Only decisions, times and scores are kept here. The text of the answer is never shown.
              </p>
            </>
          )}
        </DialogPrimitive.Content>
      </DialogPortal>
    </Sheet>
  );
}
