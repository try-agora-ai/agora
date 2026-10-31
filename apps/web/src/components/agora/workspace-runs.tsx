import type { WorkspaceRunsResponse } from "@agora/contracts";
import { Activity, ShieldCheck } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { useReadRetry } from "@/hooks/use-read-retry.ts";
import { useReadSignal } from "@/hooks/use-read-signal.ts";
import {
  type ApiClient,
  type ApiFailure,
  fetchAgents,
  fetchAllRooms,
  fetchWorkspaceRun,
  fetchWorkspaceRuns,
} from "@/lib/api.ts";
import { formatDate } from "@/lib/date-format.ts";
import { readFailureText } from "@/lib/read-failure.ts";
import { FilterSelect } from "./filter-select.tsx";
import { LibraryFilters } from "./library-filters.tsx";
import { LibraryHeading } from "./library-heading.tsx";
import { LibraryListContent } from "./library-list-content.tsx";
import { type RunDecisions, RunDetail } from "./run-detail.tsx";
import { formatRunCost, RUN_COLUMNS, RunRow } from "./run-row.tsx";

type Props = {
  client: ApiClient;
  workspaceName: string;
  onSignedOut: () => void;
  /** The connection band, under the header (#121). */
  banner?: ReactNode;
  /** #648: the run whose detail the address opens, read by its id, as the line of a failure in a Room leads here. */
  openingRunId?: string | null;
  /** Closing that detail, so the address goes back to Runs. */
  onOpeningClosed?: () => void;
};

type Run = WorkspaceRunsResponse["runs"][number];
type Status = Run["status"];
type Loaded =
  | { kind: "loading" }
  | { kind: "loaded"; runs: Run[]; next: string | null; total: WorkspaceRunsResponse["total"] }
  | { kind: "failed"; message: string };

const ALL = "all";
const DAY_MS = 86_400_000;
const PERIODS = [
  { value: "today", name: "Today" },
  { value: "7d", name: "Last 7 days" },
  { value: "30d", name: "Last 30 days" },
];
const STATES: Array<{ value: Status | typeof ALL; name: string }> = [
  { value: ALL, name: "All states" },
  { value: "done", name: "Done" },
  { value: "working", name: "Working" },
  { value: "queued", name: "Queued" },
  { value: "limit_reached", name: "Stopped" },
  { value: "failed", name: "Failed" },
  { value: "cancelled", name: "Cancelled" },
];
const isStatus = (value: string): value is Status => STATES.some((state) => state.value === value && value !== ALL);
// #300: the decision filter, and what its empty list says.
const DECISIONS = [
  { value: ALL, name: "All decisions", empty: "No runs in this period." },
  { value: "held_or_redone", name: "Held or redone", empty: "No held or redone runs in this period." },
  { value: "flagged", name: "Flagged", empty: "No flagged runs in this period." },
] as const;
type Decision = Exclude<(typeof DECISIONS)[number]["value"], typeof ALL>;
const isDecision = (value: string): value is Decision => value === "held_or_redone" || value === "flagged";
const failureMessage = (failure: Exclude<ApiFailure, "unauthenticated"> | "refused") =>
  readFailureText(failure === "refused" ? "unavailable" : failure);

/** When the period starts: midnight today, in the person's time zone, or 7 or 30 days before now. */
function periodStart(period: string, now: Date): Date {
  if (period === "today") return new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return new Date(now.getTime() - (period === "30d" ? 30 : 7) * DAY_MS);
}

/** pen.dev: "$5.06" from a dollar up; under it, four decimals, as a run's ("$0.0042"); nothing spent, "$0.00". */
const formatTotal = (costMicroUsd: number) =>
  costMicroUsd === 0 || costMicroUsd >= 1_000_000
    ? `$${(costMicroUsd / 1_000_000).toFixed(2)}`
    : formatRunCost(costMicroUsd);

/**
 * Manage → Runs (pen.dev, #22: Manage / Runs): the workspace's runs, newest first, with who asked, how long each took,
 * its steps, tokens, estimated cost and how it ended; filtered by period, Room, agent and state, with the estimated
 * cost of every run that passes the filters. #300: what the gate and the checker decided about each answer, a filter
 * by decision, and each run's detail in a Sheet. Only Owners reach it; the API refuses anyone else.
 */
export function WorkspaceRuns({
  client,
  workspaceName,
  onSignedOut,
  banner,
  openingRunId = null,
  onOpeningClosed,
}: Props) {
  const [period, setPeriod] = useState("7d");
  const [roomId, setRoomId] = useState(ALL);
  const [agentId, setAgentId] = useState(ALL);
  const [status, setStatus] = useState<string>(ALL);
  const [decision, setDecision] = useState<string>(ALL);
  const [openRun, setOpenRun] = useState<Run | null>(null);
  // #648: until its detail answers, the run the address names is open by its id alone.
  const [opening, setOpening] = useState(openingRunId);
  const [decisions, setDecisions] = useState<RunDecisions>({ kind: "loading" });
  const [list, setList] = useState<Loaded>({ kind: "loading" });
  const [loadingMore, setLoadingMore] = useState(false);
  // #485: a Load more that failed keeps the runs shown and says so beside the button, which asks for the page again.
  const [moreFailed, setMoreFailed] = useState(false);
  const [rooms, setRooms] = useState<Array<{ value: string; name: string }>>([]);
  const [agents, setAgents] = useState<Array<{ value: string; name: string }>>([]);
  // #485: the filters whose options could not be read, which say so; Try again reads only those again.
  const [filtersFailed, setFiltersFailed] = useState({ rooms: false, agents: false });
  const [filterReads, setFilterReads] = useState({ rooms: 0, agents: 0 });
  // The period's start is read once each time the period is chosen, so a page and the next share it.
  const range = useMemo(() => {
    const now = new Date();
    return { from: periodStart(period, now), to: now };
  }, [period]);
  const query = useMemo(
    () => ({
      from: range.from.toISOString(),
      ...(roomId === ALL ? {} : { roomId }),
      ...(agentId === ALL ? {} : { agentId }),
      ...(isStatus(status) ? { status } : {}),
      ...(isDecision(decision) ? { decision } : {}),
    }),
    [range, roomId, agentId, status, decision],
  );

  useEffect(() => {
    void filterReads.rooms; // Try again counts up, and the room options are read again.
    const controller = new AbortController();
    let current = true;
    void fetchAllRooms(client, controller.signal).then((result) => {
      if (!current) return;
      if (result.ok) setRooms(result.value.rooms.map((room) => ({ value: room.id, name: room.name })));
      else if (result.failure === "unauthenticated") onSignedOut();
      setFiltersFailed((was) => ({ ...was, rooms: !result.ok }));
    });
    return () => {
      controller.abort();
      current = false;
    };
  }, [client, filterReads.rooms, onSignedOut]);
  useEffect(() => {
    void filterReads.agents; // Try again counts up, and the agent options are read again.
    const controller = new AbortController();
    let current = true;
    void fetchAgents(client, controller.signal).then((result) => {
      if (!current) return;
      if (result.ok) setAgents(result.value.agents.map((agent) => ({ value: agent.id, name: agent.name })));
      else if (result.failure === "unauthenticated") onSignedOut();
      setFiltersFailed((was) => ({ ...was, agents: !result.ok }));
    });
    return () => {
      controller.abort();
      current = false;
    };
  }, [client, filterReads.agents, onSignedOut]);

  function readFiltersAgain() {
    setFilterReads((was) => ({
      rooms: was.rooms + (filtersFailed.rooms ? 1 : 0),
      agents: was.agents + (filtersFailed.agents ? 1 : 0),
    }));
  }

  const readSignal = useReadSignal(client, query);

  // The filters a page of Load more was asked with must still be the chosen ones when it answers.
  const currentQuery = useRef(query);

  const reading = useReadRetry(
    useCallback(
      (signal: AbortSignal) => {
        currentQuery.current = query;
        setList({ kind: "loading" });
        setLoadingMore(false);
        setMoreFailed(false);
        return fetchWorkspaceRuns(client, query, signal);
      },
      [client, query],
    ),
    (result) => {
      if (result.ok) setList({ kind: "loaded", ...result.value });
      else if (result.failure === "unauthenticated") onSignedOut();
      else setList({ kind: "failed", message: failureMessage(result.failure) });
    },
  );

  const openRunId = openRun?.id ?? opening;
  useEffect(() => {
    const controller = new AbortController();
    if (openRunId === null) return;
    let current = true;
    setDecisions({ kind: "loading" });
    void fetchWorkspaceRun(client, openRunId, controller.signal).then((result) => {
      if (!current) return;
      if (result.ok) {
        setDecisions({ kind: "loaded", detail: result.value });
        // The same run, so its id does not change and nothing is read again.
        setOpenRun((open) => open ?? result.value.run);
      } else if (result.failure === "unauthenticated") onSignedOut();
      else setDecisions({ kind: "failed" });
    });
    return () => {
      controller.abort();
      current = false;
    };
  }, [client, openRunId, onSignedOut]);

  function openListed(run: Run) {
    setOpening(null);
    setOpenRun(run);
  }

  function closeRun() {
    setOpenRun(null);
    if (opening === null) return;
    setOpening(null);
    onOpeningClosed?.();
  }

  async function loadMore(before: string) {
    setLoadingMore(true);
    setMoreFailed(false);
    const result = await fetchWorkspaceRuns(client, { ...query, before }, readSignal());
    if (currentQuery.current !== query) return;
    setLoadingMore(false);
    if (result.ok) {
      setList((was) =>
        was.kind === "loaded" ? { ...result.value, kind: "loaded", runs: [...was.runs, ...result.value.runs] } : was,
      );
    } else if (result.failure === "unauthenticated") onSignedOut();
    else setMoreFailed(true);
  }

  const failedFilters =
    filtersFailed.rooms && filtersFailed.agents
      ? "The Room and agent filters couldn't load."
      : filtersFailed.rooms
        ? "The Room filter couldn't load."
        : filtersFailed.agents
          ? "The agent filter couldn't load."
          : null;

  const days = period === "today" ? formatDate(range.to) : `${formatDate(range.from)} – ${formatDate(range.to)}`;

  return (
    // #433: the top and the side of Library's pages; the whole width, as the ten columns of a run need it.
    <div className="flex h-svh flex-col gap-6 overflow-y-auto px-7 pt-12 pb-8">
      <LibraryHeading
        title="Runs"
        description={`Every run of an agent in ${workspaceName}: who asked for it, what it cost and what the gate and the checker decided about its answer. Costs are estimates, from the tokens the model's provider reports and the model's prices.`}
      />
      {banner}
      <div className="flex items-end gap-4">
        <div className="flex-1">
          <LibraryFilters>
            <FilterSelect label="Period" width="w-38" value={period} options={PERIODS} onChange={setPeriod} />
            <FilterSelect
              label="Room"
              width="w-38"
              value={roomId}
              options={[{ value: ALL, name: "All rooms" }, ...rooms]}
              onChange={setRoomId}
            />
            <FilterSelect
              label="Agent"
              width="w-38"
              value={agentId}
              options={[{ value: ALL, name: "All agents" }, ...agents]}
              onChange={setAgentId}
            />
            <FilterSelect label="State" width="w-38" value={status} options={STATES} onChange={setStatus} />
            <FilterSelect
              label="Decision"
              width="w-42"
              value={decision}
              options={[...DECISIONS]}
              onChange={setDecision}
            />
            {failedFilters !== null && (
              <p role="alert" className="flex items-center gap-2 text-xs text-muted-foreground">
                {failedFilters}
                <Button variant="outline" size="sm" onClick={readFiltersAgain}>
                  Try again
                </Button>
              </p>
            )}
          </LibraryFilters>
        </div>
        {list.kind === "loaded" && (
          <section aria-label="Estimated cost" className="flex flex-col items-end gap-0.5">
            <span className="text-xs font-medium text-muted-foreground">Estimated cost</span>
            <span className="text-2xl font-semibold">{formatTotal(list.total.costMicroUsd)}</span>
            <span className="text-xs text-muted-foreground">{`${list.total.count} ${list.total.count === 1 ? "run" : "runs"} · ${days}`}</span>
          </section>
        )}
      </div>
      {list.kind !== "loaded" && (
        <LibraryListContent
          noun="runs"
          error={list.kind === "failed" ? list.message : null}
          pending={reading.pending}
          onRetry={reading.retry}
        />
      )}
      {list.kind === "loaded" && (
        <div className="flex flex-col rounded-xl border border-border p-1">
          <div aria-hidden className={`${RUN_COLUMNS} h-8.5 text-xs font-medium text-muted-foreground`}>
            <span>Agent</span>
            <span>Room</span>
            <span>Asked by</span>
            <span>Duration</span>
            <span>Steps</span>
            <span>Tokens</span>
            <span>Cost</span>
            <span>State</span>
            <span>Gate</span>
            <span>Checker</span>
          </div>
          {list.runs.length === 0 ? (
            <div className="flex h-50 flex-col items-center justify-center gap-2 text-sm text-muted-foreground">
              {isDecision(decision) ? (
                <ShieldCheck aria-hidden className="size-5" />
              ) : (
                <Activity aria-hidden className="size-5" />
              )}
              {DECISIONS.find((option) => option.value === decision)?.empty}
            </div>
          ) : (
            <ul aria-label="Runs" className="flex flex-col">
              {list.runs.map((run) => (
                <RunRow key={run.id} run={run} open={run.id === openRunId} onOpen={() => openListed(run)} />
              ))}
            </ul>
          )}
        </div>
      )}
      {list.kind === "loaded" && list.next !== null && (
        <div className="flex items-center justify-center gap-3">
          {moreFailed && (
            <p role="alert" className="text-sm text-muted-foreground">
              Couldn't load more runs.
            </p>
          )}
          <Button variant="outline" disabled={loadingMore} onClick={() => list.next && void loadMore(list.next)}>
            {moreFailed ? "Try again" : "Load more"}
          </Button>
        </div>
      )}
      <RunDetail run={openRun} decisions={decisions} onClose={closeRun} />
    </div>
  );
}
