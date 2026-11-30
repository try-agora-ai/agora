import type { AgentToolAccessResponse, ToolAccessLevel } from "@agora/contracts";
import { useEffect, useState } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import {
  type ApiClient,
  type ApiFailure,
  fetchAgentToolAccess,
  fetchToolAccess,
  setAgentToolAccess,
} from "@/lib/api.ts";
import { cn } from "@/lib/utils.ts";

type Item = AgentToolAccessResponse["items"][number];

type Props = {
  client: ApiClient;
  /** The Tool's agents (its page, the screen after connecting it), or the agent's Tools (its editor). */
  by: { toolId: string } | { agentId: string };
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
  /**
   * The screen after connecting a Tool: a change is only a draft, which the screen's own confirmation saves, so the
   * dialog never closes on a level that was not kept. Without it, each change goes to the API at once.
   */
  onDraft?: (change: { agentId: string; toolId: string; level: ToolAccessLevel }) => void;
  /** While the screen saves what was drafted, nothing changes. */
  disabled?: boolean;
};

const CHOICES: Array<{ level: ToolAccessLevel; label: string }> = [
  { level: "read_only", label: "Read only" },
  { level: "read_write", label: "Read and write" },
  { level: "ask", label: "Ask for approval" },
];

const EFFECT: Record<ToolAccessLevel, string> = {
  read_only: "Only reads. It is never offered a write.",
  read_write: "Reads and writes run without asking. A Sensitive one still waits for approval.",
  ask: "Reads run. Every write waits for someone in the Room to approve it.",
};

/**
 * ADR-0168: each agent's access level on a Tool, or an agent's on each Tool, as a choice of three per row, drawn as the
 * operation's (Controls / Tab): one of three, so radios to assistive technology. A change goes to the API at once; a
 * refusal goes back to the level kept and says so. For an Owner, who alone manages the Tools.
 */
export function ToolAccessLevels({ client, by, failureText, onSignedOut, onDraft, disabled = false }: Props) {
  const [items, setItems] = useState<Item[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [changeError, setChangeError] = useState<string | null>(null);
  const [changing, setChanging] = useState(false);
  const byTool = "toolId" in by;
  const key = byTool ? by.toolId : by.agentId;

  useEffect(() => {
    const controller = new AbortController();
    let current = true;
    const read = byTool
      ? fetchToolAccess(client, key, controller.signal)
      : fetchAgentToolAccess(client, key, controller.signal);
    void read.then((result) => {
      if (!current) return;
      if (result.ok) setItems(result.value.items);
      else if (result.failure === "unauthenticated") onSignedOut();
      else setLoadError(failureText(result.failure));
    });
    return () => {
      controller.abort();
      current = false;
    };
  }, [client, byTool, key, failureText, onSignedOut]);

  const nameOf = (item: Item) => (byTool ? item.agent.name : item.tool.name);

  async function change(item: Item, level: ToolAccessLevel) {
    const kept = item.level;
    const same = (each: Item) => each.agent.id === item.agent.id && each.tool.id === item.tool.id;
    setChangeError(null);
    setItems((current) => current?.map((each) => (same(each) ? { ...each, level } : each)) ?? null);
    if (onDraft) return onDraft({ agentId: item.agent.id, toolId: item.tool.id, level });
    setChanging(true);
    const result = await setAgentToolAccess(client, item.tool.id, item.agent.id, level);
    setChanging(false);
    if (result.ok) return;
    if (result.failure === "unauthenticated") return onSignedOut();
    setItems((current) => current?.map((each) => (same(each) ? { ...each, level: kept } : each)) ?? null);
    setChangeError(`Couldn't change the access of ${nameOf(item)}.`);
  }

  // By agent, a Tool its version does not have is not listed: the editor's list of Tools gives it.
  const shown = items?.filter((item) => byTool || item.level !== null) ?? null;

  return (
    <section aria-labelledby="tool-access-levels" className="flex flex-col gap-2">
      <h3 id="tool-access-levels" className="text-13 leading-4.25 font-medium">
        {byTool ? "Agent access" : "Access to Tools"}
      </h3>
      <p className="text-xs leading-normal text-muted-foreground">
        {byTool
          ? "Every active agent got this Tool at Read and write. Narrow it for each agent here."
          : "How far this agent may go in each of its Tools."}
      </p>
      {loadError !== null && (
        <p role="alert" className="text-13 leading-5 text-destructive">
          {loadError}
        </p>
      )}
      {changeError !== null && (
        <p role="alert" className="text-13 leading-5 text-destructive">
          {changeError}
        </p>
      )}
      {shown === null && loadError === null && <Skeleton className="h-12 w-full" />}
      {shown !== null && shown.length === 0 && (
        <p className="text-13 leading-5 text-muted-foreground">{byTool ? "No active agents yet." : "No Tools yet."}</p>
      )}
      {shown !== null && shown.length > 0 && (
        <ul
          aria-label={byTool ? "Agent access" : "Access to Tools"}
          className="flex flex-col rounded-lg border border-border p-1"
        >
          {shown.map((item) => {
            const name = nameOf(item);
            return (
              <li
                key={`${item.agent.id}:${item.tool.id}`}
                className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-md px-3 py-2"
              >
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <span className="text-sm leading-normal font-medium">{name}</span>
                  <p className="text-13 leading-5 text-muted-foreground">
                    {item.level === null
                      ? `${item.agent.name} doesn't have ${item.tool.name}: give it in the agent's editor.`
                      : EFFECT[item.level]}
                  </p>
                </div>
                {item.level !== null && (
                  <div
                    role="radiogroup"
                    aria-label={`Access of ${name}`}
                    className="flex max-w-full flex-wrap gap-1 rounded-lg bg-muted p-1"
                  >
                    {CHOICES.map((choice) => (
                      <label
                        key={choice.level}
                        className={cn(
                          "flex h-7 cursor-pointer items-center rounded-md px-3 text-13 leading-5 font-medium has-disabled:cursor-default has-focus-visible:ring-3 has-focus-visible:ring-ring/50",
                          item.level === choice.level
                            ? "border border-border bg-background text-foreground shadow-sm"
                            : "text-muted-foreground hover:text-foreground",
                        )}
                      >
                        <input
                          type="radio"
                          name={`tool-access-${item.agent.id}-${item.tool.id}`}
                          checked={item.level === choice.level}
                          onChange={() => void change(item, choice.level)}
                          disabled={changing || disabled}
                          className="sr-only"
                        />
                        {choice.label}
                      </label>
                    ))}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
