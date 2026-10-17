import type { WorkspaceRunsResponse } from "@agora/contracts";
import { Activity } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { type ApiClient, fetchAgents, fetchAllRooms, fetchWorkspaceRuns } from "@/lib/api.ts";
import { FilterSelect } from "./filter-select.tsx";
import { Notice } from "./notice.tsx";
import { formatRunCost, RUN_COLUMNS, RunRow } from "./run-row.tsx";

type Props = {
  client: ApiClient;
  workspaceName: string;
  onSignedOut: () => void;
  /** The connection band, under the header (#121). */
  banner?: ReactNode;
};

type Run = WorkspaceRunsResponse["runs"][number];
type Status = Run["status"];
type Loaded =
  | { kind: "loading" }
  | { kind: "loaded"; runs: Run[]; next: string | null; total: WorkspaceRunsResponse["total"] }
  | { kind: "failed" };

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
const DAY = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });
const FAILED = "Couldn't load the runs. Try again.";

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
 * cost of every run that passes the filters. Only Owners reach it; the API refuses anyone else.
 */
export function WorkspaceRuns({ client, workspaceName, onSignedOut, banner }: Props) {
  const [period, setPeriod] = useState("7d");
  const [roomId, setRoomId] = useState(ALL);
  const [agentId, setAgentId] = useState(ALL);
  const [status, setStatus] = useState<string>(ALL);
  const [list, setList] = useState<Loaded>({ kind: "loading" });
  const [loadingMore, setLoadingMore] = useState(false);
  const [rooms, setRooms] = useState<Array<{ value: string; name: string }>>([]);
  const [agents, setAgents] = useState<Array<{ value: string; name: string }>>([]);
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
    }),
    [range, roomId, agentId, status],
  );

  useEffect(() => {
    let current = true;
    void fetchAllRooms(client).then((result) => {
      if (current && result.ok) setRooms(result.value.rooms.map((room) => ({ value: room.id, name: room.name })));
    });
    void fetchAgents(client).then((result) => {
      if (current && result.ok) setAgents(result.value.agents.map((agent) => ({ value: agent.id, name: agent.name })));
    });
    return () => {
      current = false;
    };
  }, [client]);

  // The filters a page of Load more was asked with must still be the chosen ones when it answers.
  const currentQuery = useRef(query);

  useEffect(() => {
    let current = true;
    currentQuery.current = query;
    setList({ kind: "loading" });
    setLoadingMore(false);
    void fetchWorkspaceRuns(client, query).then((result) => {
      if (!current) return;
      if (result.ok) setList({ kind: "loaded", ...result.value });
      else if (result.failure === "unauthenticated") onSignedOut();
      else setList({ kind: "failed" });
    });
    return () => {
      current = false;
    };
  }, [client, query, onSignedOut]);

  async function loadMore(before: string) {
    setLoadingMore(true);
    const result = await fetchWorkspaceRuns(client, { ...query, before });
    if (currentQuery.current !== query) return;
    setLoadingMore(false);
    if (result.ok) {
      setList((was) =>
        was.kind === "loaded" ? { ...result.value, kind: "loaded", runs: [...was.runs, ...result.value.runs] } : was,
      );
    } else if (result.failure === "unauthenticated") onSignedOut();
    else setList({ kind: "failed" });
  }

  const days = period === "today" ? DAY.format(range.to) : `${DAY.format(range.from)} – ${DAY.format(range.to)}`;

  return (
    <div className="flex h-svh flex-col gap-6 overflow-y-auto px-12 pt-10 pb-8">
      <header className="flex flex-col gap-1.5">
        <h1 className="text-2xl font-semibold">Runs</h1>
        <p className="text-sm leading-normal text-muted-foreground">
          {`Every run of an agent in ${workspaceName}: who asked for it, how long it took and what it cost. Costs are estimates, from the tokens the model's provider reports and the model's prices.`}
        </p>
      </header>
      {banner}
      <div className="flex items-end gap-4">
        <div className="flex flex-1 flex-wrap items-center gap-2">
          <FilterSelect label="Period" width="w-40" value={period} options={PERIODS} onChange={setPeriod} />
          <FilterSelect
            label="Room"
            width="w-40"
            value={roomId}
            options={[{ value: ALL, name: "All rooms" }, ...rooms]}
            onChange={setRoomId}
          />
          <FilterSelect
            label="Agent"
            width="w-40"
            value={agentId}
            options={[{ value: ALL, name: "All agents" }, ...agents]}
            onChange={setAgentId}
          />
          <FilterSelect label="State" width="w-40" value={status} options={STATES} onChange={setStatus} />
        </div>
        {list.kind === "loaded" && (
          <section aria-label="Estimated cost" className="flex flex-col items-end gap-0.5">
            <span className="text-xs font-medium text-muted-foreground">Estimated cost</span>
            <span className="text-2xl font-semibold">{formatTotal(list.total.costMicroUsd)}</span>
            <span className="text-xs text-muted-foreground">{`${list.total.count} ${list.total.count === 1 ? "run" : "runs"} · ${days}`}</span>
          </section>
        )}
      </div>
      {list.kind === "loading" && <Skeleton className="h-44" />}
      {list.kind === "failed" && <Notice>{FAILED}</Notice>}
      {list.kind === "loaded" && (
        <div className="flex flex-col gap-1 rounded-xl border border-border p-1">
          <div aria-hidden className={`${RUN_COLUMNS} h-9 text-xs font-medium text-muted-foreground`}>
            <span>Agent</span>
            <span>Room</span>
            <span>Asked by</span>
            <span>Duration</span>
            <span>Steps</span>
            <span>Tokens</span>
            <span>Cost</span>
            <span>State</span>
          </div>
          {list.runs.length === 0 ? (
            <div className="flex h-50 flex-col items-center justify-center gap-2 text-sm text-muted-foreground">
              <Activity aria-hidden className="size-5" />
              No runs in this period.
            </div>
          ) : (
            <ul aria-label="Runs" className="flex flex-col">
              {list.runs.map((run) => (
                <RunRow key={run.id} run={run} />
              ))}
            </ul>
          )}
        </div>
      )}
      {list.kind === "loaded" && list.next !== null && (
        <div className="flex justify-center">
          <Button variant="outline" disabled={loadingMore} onClick={() => list.next && void loadMore(list.next)}>
            Load more
          </Button>
        </div>
      )}
    </div>
  );
}
