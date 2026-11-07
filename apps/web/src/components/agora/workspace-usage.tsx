import type { WorkspaceUsageResponse } from "@agora/contracts";
import { ChartColumn } from "lucide-react";
import { type ReactNode, useCallback, useId, useMemo, useState } from "react";
import { useReadRetry } from "@/hooks/use-read-retry.ts";
import { type ApiClient, fetchWorkspaceUsage } from "@/lib/api.ts";
import { formatDate } from "@/lib/date-format.ts";
import { readFailureText } from "@/lib/read-failure.ts";
import { RUNS_PATH } from "@/lib/route.ts";
import { inPage } from "./item.tsx";
import { LibraryHeading } from "./library-heading.tsx";
import { LibraryListContent } from "./library-list-content.tsx";
import { formatTotalCost } from "./run-row.tsx";

type Props = {
  client: ApiClient;
  workspaceName: string;
  onSignedOut: () => void;
  /** The connection band, under the header (#121). */
  banner?: ReactNode;
  /** "See every run", for an Owner only: a Manager sees Usage but not Runs (ADR-0107). */
  onOpenRuns?: () => void;
};

type Loaded =
  | { kind: "loading" }
  | { kind: "loaded"; usage: WorkspaceUsageResponse }
  | { kind: "failed"; message: string };

// Stryker disable next-line ObjectLiteral: any state but "loaded" and "failed" draws the same loading state.
const LOADING: Loaded = {
  // Stryker disable next-line StringLiteral: any kind but "loaded" and "failed" draws the same loading state.
  kind: "loading",
};

type Sum = { count: number; costMicroUsd: number };

const runsText = (count: number) => `${count} ${count === 1 ? "run" : "runs"}`;
const sumText = (sum: Sum) => `${formatTotalCost(sum.costMicroUsd)}, ${runsText(sum.count)}`;
const pad = (value: number) => String(value).padStart(2, "0");

/** This month in the person's time zone: its first instant, the next month's, and each of its days. */
function thisMonth(now: Date) {
  const year = now.getFullYear();
  const month = now.getMonth();
  const lastDay = new Date(year, month + 1, 0);
  const days = Array.from({ length: lastDay.getDate() }, (_, index) => {
    const date = new Date(year, month, index + 1);
    return { key: `${year}-${pad(month + 1)}-${pad(index + 1)}`, label: formatDate(date, now) };
  });
  return {
    from: new Date(year, month, 1),
    to: new Date(year, month + 1, 1),
    first: formatDate(new Date(year, month, 1), now),
    last: formatDate(lastDay, now),
    name: now.toLocaleDateString("en-US", { month: "long", year: "numeric" }),
    days,
  };
}

/** A share of the largest, as a percent for a bar; a bar with anything spent shows at least a sliver. */
const share = (costMicroUsd: number, largest: number) =>
  largest === 0 ? 0 : Math.max((costMicroUsd / largest) * 100, costMicroUsd > 0 ? 2 : 0);

/** The agents or people that spent the most, each with a bar of its share of the first. */
function Ranking({ label, rows }: { label: string; rows: Array<Sum & { id: string; name: string }> }) {
  const headingId = useId();
  const largest = Math.max(0, ...rows.map((row) => row.costMicroUsd));
  return (
    <section aria-labelledby={headingId} className="flex min-w-0 flex-1 flex-col gap-3">
      <h2 id={headingId} className="text-sm font-medium">
        {label}
      </h2>
      <ol aria-label={label} className="flex flex-col gap-2.5">
        {rows.map((row) => (
          <li key={row.id} aria-label={`${row.name}: ${sumText(row)}`} className="flex flex-col gap-1">
            <span aria-hidden className="flex items-baseline justify-between gap-3 text-13">
              <span className="truncate font-medium">{row.name}</span>
              <span className="shrink-0 text-muted-foreground">{sumText(row)}</span>
            </span>
            <span aria-hidden className="h-1.5 rounded-full bg-muted">
              <span
                className="block h-1.5 rounded-full bg-primary"
                style={{ width: `${share(row.costMicroUsd, largest)}%` }}
              />
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}

/**
 * Manage → Usage (#949, Dust's Admin → Analytics → Consumption as reference): what the workspace's runs of this month
 * cost, how many there were, the agents and people that spent the most, and each day; read only. Only Owners reach it;
 * the API answers 404 to anyone else. Costs are ADR-0038's estimates, as in Runs.
 */
export function WorkspaceUsage({ client, workspaceName, onSignedOut, banner, onOpenRuns }: Props) {
  const [loaded, setLoaded] = useState<Loaded>(LOADING);
  // The month is read once, when the page opens, so a retry asks for the same one.
  // Stryker disable next-line ArrayDeclaration: a list of constants is as stable as none, and the month is still read once.
  const month = useMemo(() => thisMonth(new Date()), []);

  const reading = useReadRetry(
    useCallback(
      (signal: AbortSignal) => {
        setLoaded(LOADING);
        return fetchWorkspaceUsage(
          client,
          {
            from: month.from.toISOString(),
            to: month.to.toISOString(),
            timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          },
          signal,
        );
      },
      // Stryker disable next-line ArrayDeclaration: the client and the month never change while the page is open, so no list reads again.
      [client, month],
    ),
    (result) => {
      if (result.ok) setLoaded({ kind: "loaded", usage: result.value });
      else if (result.failure === "unauthenticated") onSignedOut();
      else setLoaded({ kind: "failed", message: readFailureText(result.failure) });
    },
  );

  return (
    <div className="flex h-svh flex-col gap-6 overflow-y-auto px-4 pt-12 pb-8 sm:px-7">
      <LibraryHeading
        title="Usage"
        description={`What the runs of agents in ${workspaceName} cost this month. Costs are estimates, from the tokens the model's provider reports and the model's prices.`}
        action={
          onOpenRuns && (
            <a
              href={RUNS_PATH}
              onClick={inPage(onOpenRuns)}
              className="text-13 font-medium underline underline-offset-4"
            >
              See every run
            </a>
          )
        }
      />
      {banner}
      {loaded.kind !== "loaded" ? (
        <LibraryListContent
          noun="usage"
          error={loaded.kind === "failed" ? loaded.message : null}
          pending={reading.pending}
          onRetry={reading.retry}
        />
      ) : (
        <UsageContent usage={loaded.usage} month={month} />
      )}
    </div>
  );
}

function UsageContent({ usage, month }: { usage: WorkspaceUsageResponse; month: ReturnType<typeof thisMonth> }) {
  const byDay = new Map(usage.days.map((day) => [day.day, day]));
  const days = month.days.map((day) => ({ ...day, ...(byDay.get(day.key) ?? { count: 0, costMicroUsd: 0 }) }));
  const largestDay = Math.max(0, ...days.map((day) => day.costMicroUsd));
  return (
    <>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <section aria-label="Estimated spend" className="flex flex-col gap-1 rounded-xl border border-border p-4">
          <span className="text-xs font-medium text-muted-foreground">Estimated spend</span>
          <span className="text-26 font-semibold">{formatTotalCost(usage.total.costMicroUsd)}</span>
          <span className="text-xs text-muted-foreground">{month.name}</span>
        </section>
        <section aria-label="Runs this month" className="flex flex-col gap-1 rounded-xl border border-border p-4">
          <span className="text-xs font-medium text-muted-foreground">Runs</span>
          <span className="text-26 font-semibold">{usage.total.count}</span>
        </section>
      </div>
      {usage.total.count === 0 ? (
        <div className="flex h-50 flex-col items-center justify-center gap-2 rounded-xl border border-border text-sm text-muted-foreground">
          <ChartColumn aria-hidden className="size-5" />
          No runs this month.
        </div>
      ) : (
        <>
          <section aria-labelledby="by-day-heading" className="flex flex-col gap-3 rounded-xl border border-border p-4">
            <h2 id="by-day-heading" className="text-sm font-medium">
              Spend by day
            </h2>
            <ol aria-label="Spend by day" className="flex h-32 items-end gap-px sm:gap-1">
              {days.map((day) => (
                <li
                  key={day.key}
                  aria-label={`${day.label}: ${sumText(day)}`}
                  title={`${day.label}: ${sumText(day)}`}
                  className="flex h-full min-w-0 flex-1 items-end"
                >
                  <span
                    className="block w-full rounded-t-sm bg-primary"
                    style={{ height: `${share(day.costMicroUsd, largestDay)}%` }}
                  />
                </li>
              ))}
            </ol>
            <span aria-hidden className="flex justify-between text-xs text-muted-foreground">
              <span>{month.first}</span>
              <span>{month.last}</span>
            </span>
          </section>
          <div className="flex flex-col gap-6 rounded-xl border border-border p-4 sm:flex-row sm:gap-8">
            <Ranking
              label="Top agents"
              rows={usage.agents.map((agent) => ({ ...agent, id: agent.agentId, name: agent.agentName }))}
            />
            <Ranking label="Top people" rows={usage.people.map((person) => ({ ...person, id: person.userId }))} />
          </div>
        </>
      )}
    </>
  );
}
