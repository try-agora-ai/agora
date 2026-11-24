import type { CreditUsageResponse } from "@agora/contracts";
import { ChartColumn } from "lucide-react";
import { type ReactNode, useCallback, useId, useMemo, useState } from "react";
import { useReadRetry } from "@/hooks/use-read-retry.ts";
import { type ApiClient, fetchCreditUsage } from "@/lib/api.ts";
import { creditsText, formatCredits } from "@/lib/credits.ts";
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
  | { kind: "loaded"; usage: CreditUsageResponse }
  | { kind: "failed"; message: string };

// Stryker disable next-line ObjectLiteral: any state but "loaded" and "failed" draws the same loading state.
const LOADING: Loaded = {
  // Stryker disable next-line StringLiteral: any kind but "loaded" and "failed" draws the same loading state.
  kind: "loading",
};

type Sum = { count: number; millicredits: number };

const callsText = (count: number) => `${count.toLocaleString("en-US")} ${count === 1 ? "model call" : "model calls"}`;
const sumText = (sum: Sum) => `${creditsText(sum.millicredits)}, ${callsText(sum.count)}`;
const pad = (value: number) => String(value).padStart(2, "0");
const tokens = (count: number) => count.toLocaleString("en-US");

/** #1340: the names of the sources of use; a source the screen does not know yet is shown as the API names it. */
const SOURCE_NAME: Record<string, string> = { run: "Agent runs", run_estimated: "Agent runs, estimated" };

/** A share of the period's total, the way whoever does not manage billing reads it: "42%". */
const shareText = (millicredits: number, total: number) =>
  total === 0 ? "0%" : `${Math.round((millicredits / total) * 100)}%`;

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
const share = (millicredits: number, largest: number) =>
  largest === 0 ? 0 : Math.max((millicredits / largest) * 100, millicredits > 0 ? 2 : 0);

/** The agents or people that spent the most, each with a bar of its share of the first. */
function Ranking({
  label,
  rows,
  total,
}: {
  label: string;
  rows: Array<Sum & { id: string; name: string }>;
  total: number;
}) {
  const headingId = useId();
  const largest = Math.max(0, ...rows.map((row) => row.millicredits));
  return (
    <section aria-labelledby={headingId} className="flex min-w-0 flex-1 flex-col gap-3">
      <h2 id={headingId} className="text-sm font-medium">
        {label}
      </h2>
      <ol aria-label={label} className="flex flex-col gap-2.5">
        {rows.map((row) => (
          <li
            key={row.id}
            aria-label={`${row.name}: ${sumText(row)}, ${shareText(row.millicredits, total)}`}
            className="flex flex-col gap-1"
          >
            <span aria-hidden className="flex items-baseline justify-between gap-3 text-13">
              <span className="truncate font-medium">{row.name}</span>
              <span className="shrink-0 text-muted-foreground">
                {creditsText(row.millicredits)} · {shareText(row.millicredits, total)}
              </span>
            </span>
            <span aria-hidden className="h-1.5 rounded-full bg-muted">
              <span
                className="block h-1.5 rounded-full bg-primary"
                style={{ width: `${share(row.millicredits, largest)}%` }}
              />
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}

/**
 * Manage → Usage (#949, Dust's Admin → Analytics → Consumption as reference), in credits (#1340): what the workspace's
 * uses of this month cost, the agents, people and sources that used the most, and each day; read only. An Owner or a
 * Manager reaches it (ADR-0107); the dollars and the profile by model come from the API only for an Owner.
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
        return fetchCreditUsage(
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
        description={`The credits the agents of ${workspaceName} used this month, from each call to a model.`}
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

function UsageContent({ usage, month }: { usage: CreditUsageResponse; month: ReturnType<typeof thisMonth> }) {
  const byDay = new Map(usage.days.map((day) => [day.day, day]));
  const days = month.days.map((day) => ({ ...day, ...(byDay.get(day.key) ?? { count: 0, millicredits: 0 }) }));
  const largestDay = Math.max(0, ...days.map((day) => day.millicredits));
  const total = usage.total.millicredits;
  // #1348 (ADR-0156): the Runs from before Agora recorded each call, counted by what each spent.
  const estimated = usage.sources.find((source) => source.source === "run_estimated");
  return (
    <>
      <div
        className={`grid grid-cols-1 gap-3 ${usage.costMicroUsd === undefined ? "sm:grid-cols-2" : "sm:grid-cols-3"}`}
      >
        <section aria-label="Credits used" className="flex flex-col gap-1 rounded-xl border border-border p-4">
          <span className="text-xs font-medium text-muted-foreground">Credits used</span>
          <span className="text-26 font-semibold">{formatCredits(total)}</span>
          <span className="text-xs text-muted-foreground">{month.name}</span>
        </section>
        <section
          aria-label="Model calls this month"
          className="flex flex-col gap-1 rounded-xl border border-border p-4"
        >
          <span className="text-xs font-medium text-muted-foreground">Model calls</span>
          <span className="text-26 font-semibold">{usage.total.count.toLocaleString("en-US")}</span>
        </section>
        {usage.costMicroUsd !== undefined && (
          <section aria-label="Model cost" className="flex flex-col gap-1 rounded-xl border border-border p-4">
            <span className="text-xs font-medium text-muted-foreground">Model cost</span>
            <span className="text-26 font-semibold">{formatTotalCost(usage.costMicroUsd)}</span>
            <span className="text-xs text-muted-foreground">What the providers charged, by our price table</span>
          </section>
        )}
      </div>
      {estimated !== undefined && (
        <p role="note" aria-label="Estimated usage" className="text-xs text-muted-foreground">
          {creditsText(estimated.millicredits)} of this month, from {estimated.count.toLocaleString("en-US")}{" "}
          {estimated.count === 1 ? "run" : "runs"}, are estimated from what each run spent: they ran before Agora
          recorded each model call. A run counts as one model call.
        </p>
      )}
      {usage.total.count === 0 ? (
        <div className="flex h-50 flex-col items-center justify-center gap-2 rounded-xl border border-border text-sm text-muted-foreground">
          <ChartColumn aria-hidden className="size-5" />
          No usage this month.
        </div>
      ) : (
        <>
          <section aria-labelledby="by-day-heading" className="flex flex-col gap-3 rounded-xl border border-border p-4">
            <h2 id="by-day-heading" className="text-sm font-medium">
              Credits by day
            </h2>
            <ol aria-label="Credits by day" className="flex h-32 items-end gap-px sm:gap-1">
              {days.map((day) => (
                <li
                  key={day.key}
                  aria-label={`${day.label}: ${sumText(day)}`}
                  title={`${day.label}: ${sumText(day)}`}
                  className="flex h-full min-w-0 flex-1 items-end"
                >
                  <span
                    className="block w-full rounded-t-sm bg-primary"
                    style={{ height: `${share(day.millicredits, largestDay)}%` }}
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
              total={total}
              rows={usage.agents.map((agent) => ({ ...agent, id: agent.agentId, name: agent.agentName }))}
            />
            <Ranking
              label="Top people"
              total={total}
              rows={usage.people.map((person) => ({ ...person, id: person.userId }))}
            />
          </div>
          <div className="rounded-xl border border-border p-4">
            <Ranking
              label="By source"
              total={total}
              rows={usage.sources.map((source) => ({
                ...source,
                id: source.source,
                name: SOURCE_NAME[source.source] ?? source.source,
              }))}
            />
          </div>
          {usage.models !== undefined && usage.models.length > 0 && <ModelProfile models={usage.models} />}
        </>
      )}
    </>
  );
}

/** #1340: the "typical Run" of each model this month (ADR-0148), for the Owner: what a call reads and writes. */
function ModelProfile({ models }: { models: NonNullable<CreditUsageResponse["models"]> }) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3 rounded-xl border border-border p-4">
      <h2 id={headingId} className="text-sm font-medium">
        Usage by model
      </h2>
      <p className="text-xs text-muted-foreground">Average tokens per call, over the calls whose usage is known.</p>
      <div className="overflow-x-auto">
        <table aria-labelledby={headingId} className="w-full min-w-150 text-left text-13">
          <thead className="text-xs text-muted-foreground">
            <tr>
              <th className="py-1.5 pr-3 font-medium">Model</th>
              <th className="py-1.5 pr-3 font-medium">Runs</th>
              <th className="py-1.5 pr-3 font-medium">Calls</th>
              <th className="py-1.5 pr-3 font-medium">Input</th>
              <th className="py-1.5 pr-3 font-medium">Cache read</th>
              <th className="py-1.5 pr-3 font-medium">Cache write</th>
              <th className="py-1.5 pr-3 font-medium">Output</th>
              <th className="py-1.5 font-medium">Reasoning</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border border-t border-border">
            {models.map((model) => (
              <tr key={model.model}>
                <td className="py-2 pr-3 font-medium">{model.model}</td>
                <td className="py-2 pr-3">{tokens(model.runs)}</td>
                <td className="py-2 pr-3">{tokens(model.calls)}</td>
                <td className="py-2 pr-3">{tokens(model.avgInputTokens)}</td>
                <td className="py-2 pr-3">{tokens(model.avgCacheReadTokens)}</td>
                <td className="py-2 pr-3">{tokens(model.avgCacheWriteTokens)}</td>
                <td className="py-2 pr-3">{tokens(model.avgOutputTokens)}</td>
                <td className="py-2">{tokens(model.avgReasoningTokens)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
