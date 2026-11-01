import type { AgentResponse, AgentSkillChoiceListResponse, AgentToolChoiceListResponse } from "@agora/contracts";
import { Blocks, BookOpen, Check, Grid2x2Plus, X } from "lucide-react";
import { type ReactNode, useState } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { SKILLS_PATH, TOOLS_PATH } from "@/lib/route.ts";
import { markOf } from "@/lib/tools.ts";
import { cn } from "@/lib/utils.ts";
import { CatalogDialog } from "./catalog-dialog.tsx";
import { ProviderMark } from "./provider-mark.tsx";

/** What the agent's draft holds: the ids of its Tools and of its Skills. */
export type Capabilities = { toolIds: string[]; skillIds: string[] };

type Props = {
  /** The Tools of the workspace (`GET /agents/tools`); left out while read, `"failed"` if not read. */
  tools: AgentToolChoiceListResponse["tools"] | "failed" | undefined;
  /** The active Skills of the workspace (`GET /agents/skills`); left out while read, `"failed"` if not read. */
  skills: AgentSkillChoiceListResponse["skills"] | "failed" | undefined;
  /** What the agent has now: an archived Skill shows only here, to be removed, never to be added anew (#644). */
  current: { tools: AgentResponse["tools"]; skills: AgentResponse["skills"] };
  selected: Capabilities;
  onChange: (next: Capabilities) => void;
  disabled: boolean;
  /** Why the API, or the contract, refused the Tools or the Skills. */
  errors: string[];
  /** The workspace's name, which the empty catalog names. */
  workspaceName: string;
  /** #647: the empty catalog links to Library → Tools and → Skills only for who may open them (an Owner). */
  canOpenLibrary: boolean;
  /** Opens another address of Work. */
  go: (path: string) => void;
};

type Kind = "skill" | "tool";
type Capability = { kind: Kind; id: string; name: string; meta: string; mark: ReactNode };
type Filter = "all" | "skill" | "tool";

const FILTERS: ReadonlyArray<{ value: Filter; label: string }> = [
  { value: "all", label: "All" },
  { value: "skill", label: "Skills" },
  { value: "tool", label: "Tools" },
];

/** The logos of the Tools' catalog (public/assets/providers/README.md), for the strip of the empty block. */
const LOGOS = ["notion", "github", "linear", "atlassian", "intercom", "gitlab", "asana", "canva", "supabase"];

const SKILL_MARK = (
  <span
    aria-hidden
    className="flex size-8 shrink-0 items-center justify-center rounded-md border border-border bg-muted text-muted-foreground"
  >
    <Blocks className="size-4" />
  </span>
);

const toolOf = (tool: AgentToolChoiceListResponse["tools"][number]): Capability => ({
  kind: "tool",
  id: tool.id,
  name: tool.name,
  meta: `Audience: ${tool.audience?.name ?? "Workspace"}`,
  mark: <ProviderMark provider={markOf(tool.serverUrl)} size="small" />,
});
const skillOf = (skill: AgentSkillChoiceListResponse["skills"][number]): Capability => ({
  kind: "skill",
  id: skill.id,
  name: skill.name,
  meta: skill.description,
  mark: SKILL_MARK,
});

/**
 * #740: the agent's Skills and Tools in one block, as Dust's "Capabilities and knowledge"
 * (journeys/dust/09-capabilities-knowledge.png, AgentBuilderCapabilitiesBlock): empty, a card with the strip of logos and
 * the two buttons; with something chosen, a card for each and the buttons in the header. Add capabilities opens the
 * catalog, which marks several and adds them at once. Add knowledge saves nothing yet: an agent's knowledge comes in
 * the slices of ADR-0082.
 */
export function CapabilitiesBlock({
  tools,
  skills,
  current,
  selected,
  onChange,
  disabled,
  errors,
  workspaceName,
  canOpenLibrary,
  go,
}: Props) {
  const [adding, setAdding] = useState(false);
  const [knowledgeAsked, setKnowledgeAsked] = useState(false);
  const toolList = Array.isArray(tools) ? tools : [];
  const skillList = Array.isArray(skills) ? skills : [];

  // What the agent has, as cards: a Skill, then a Tool, each by the workspace's list or, when it left it, by the agent.
  const chosenSkills: Capability[] = selected.skillIds.map((id) => {
    const listed = skillList.find((skill) => skill.id === id);
    if (listed !== undefined) return skillOf(listed);
    const had = current.skills.find((skill) => skill.id === id);
    return {
      kind: "skill",
      id,
      name: had?.name ?? id,
      meta: had?.archived ? "Archived · keeps working for this agent" : "",
      mark: SKILL_MARK,
    };
  });
  const chosenTools: Capability[] = selected.toolIds.map((id) => {
    const listed = toolList.find((tool) => tool.id === id);
    if (listed !== undefined) return toolOf(listed);
    const name = current.tools.find((tool) => tool.id === id)?.name ?? id;
    return { kind: "tool", id, name, meta: "", mark: <ProviderMark provider="mcp_server" size="small" /> };
  });
  const chosen = [...chosenSkills, ...chosenTools];
  const reading = tools === undefined || skills === undefined;

  function remove(capability: Capability) {
    onChange(
      capability.kind === "tool"
        ? { ...selected, toolIds: selected.toolIds.filter((id) => id !== capability.id) }
        : { ...selected, skillIds: selected.skillIds.filter((id) => id !== capability.id) },
    );
  }

  const buttons = (
    <div className={cn("flex items-center gap-2", chosen.length > 0 ? "shrink-0" : "flex-wrap justify-center")}>
      <Button type="button" onClick={() => setAdding(true)} disabled={disabled || reading}>
        <Grid2x2Plus aria-hidden />
        Add capabilities
      </Button>
      <Button type="button" variant="outline" onClick={() => setKnowledgeAsked(true)} disabled={disabled}>
        <BookOpen aria-hidden />
        Add knowledge
      </Button>
    </div>
  );

  return (
    <section aria-labelledby="agent-capabilities-label" className="flex flex-col gap-3">
      <header className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h2 id="agent-capabilities-label" className="text-sm leading-normal font-semibold">
            Capabilities and knowledge
          </h2>
          <p className="text-xs leading-normal text-muted-foreground">
            Add skills, tools, and knowledge to enhance your agent's abilities.
          </p>
        </div>
        {chosen.length > 0 && buttons}
      </header>
      {knowledgeAsked && (
        <p role="status" className="text-xs leading-normal text-muted-foreground">
          Knowledge for agents is coming soon.
        </p>
      )}
      {reading && <Skeleton className="h-36" />}
      {tools === "failed" && (
        <p role="alert" className="text-xs leading-normal text-destructive">
          Couldn't read the Tools of the workspace. Open the editor again; the agent keeps the ones it has.
        </p>
      )}
      {skills === "failed" && (
        <p role="alert" className="text-xs leading-normal text-destructive">
          Couldn't read the skills of the workspace. Open the editor again; the agent keeps the ones it has.
        </p>
      )}
      {!reading && chosen.length === 0 && (
        <div className="flex flex-col items-center gap-5 rounded-xl border border-border px-4 py-6">
          {/* Decoration, as Dust's: each provider is named where it is chosen, so the strip says nothing aloud. */}
          <div
            aria-hidden="true"
            data-testid="capabilities-logos"
            className="flex flex-wrap items-center justify-center gap-3"
          >
            {LOGOS.map((logo) => (
              <span
                key={logo}
                className="flex size-11 items-center justify-center rounded-lg border border-border bg-muted"
              >
                <img src={`/assets/providers/${logo}.svg`} alt="" className="size-6" />
              </span>
            ))}
            <ProviderMark provider="files" />
          </div>
          {buttons}
        </div>
      )}
      {!reading && chosen.length > 0 && (
        <ul aria-label="Capabilities of this agent" className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {chosen.map((capability) => (
            <li
              key={`${capability.kind}:${capability.id}`}
              aria-label={capability.name}
              className="flex min-h-16 items-center gap-3 rounded-lg border border-border px-3 py-2"
            >
              {capability.mark}
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="truncate text-sm leading-normal font-medium">{capability.name}</span>
                {capability.meta !== "" && (
                  <span className="truncate text-xs leading-normal text-muted-foreground">{capability.meta}</span>
                )}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={`Remove ${capability.name}`}
                onClick={() => remove(capability)}
                disabled={disabled}
              >
                <X aria-hidden />
              </Button>
            </li>
          ))}
        </ul>
      )}
      {errors.map((error) => (
        <p key={error} role="alert" className="text-xs leading-normal text-destructive">
          {error}
        </p>
      ))}
      {adding && (
        <AddCapabilitiesDialog
          offered={[
            ...skillList.filter((skill) => !selected.skillIds.includes(skill.id)).map(skillOf),
            ...toolList.filter((tool) => !selected.toolIds.includes(tool.id)).map(toolOf),
          ]}
          empty={skillList.length === 0 && toolList.length === 0}
          workspaceName={workspaceName}
          canOpenLibrary={canOpenLibrary}
          go={go}
          onClose={() => setAdding(false)}
          onAdd={(marked) => {
            onChange({
              toolIds: [...selected.toolIds, ...marked.filter((one) => one.kind === "tool").map((one) => one.id)],
              skillIds: [...selected.skillIds, ...marked.filter((one) => one.kind === "skill").map((one) => one.id)],
            });
            setAdding(false);
          }}
        />
      )}
    </section>
  );
}

/**
 * Add capabilities (#740), Dust's capabilities sheet in the Library's CatalogDialog: a search, the filters All, Skills
 * and Tools, the cards marked and unmarked, and the footer that adds the marked ones at once.
 */
function AddCapabilitiesDialog({
  offered,
  empty,
  workspaceName,
  canOpenLibrary,
  go,
  onClose,
  onAdd,
}: {
  /** What the agent does not have yet: Skills first, then Tools. */
  offered: Capability[];
  /** The workspace has neither Tools nor Skills. */
  empty: boolean;
  workspaceName: string;
  canOpenLibrary: boolean;
  go: (path: string) => void;
  onClose: () => void;
  onAdd: (marked: Capability[]) => void;
}) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [marked, setMarked] = useState<Capability[]>([]);
  const words = query.trim().toLowerCase();
  const visible = offered.filter(
    (capability) => (filter === "all" || capability.kind === filter) && capability.name.toLowerCase().includes(words),
  );
  const isMarked = (capability: Capability) =>
    marked.some((one) => one.kind === capability.kind && one.id === capability.id);

  function toggle(capability: Capability) {
    setMarked((now) =>
      isMarked(capability)
        ? now.filter((one) => one.kind !== capability.kind || one.id !== capability.id)
        : [...now, capability],
    );
  }

  const link = (path: string, text: string) => (
    <a
      href={path}
      className="font-medium text-foreground underline underline-offset-4"
      onClick={(event) => {
        event.preventDefault();
        go(path);
      }}
    >
      {text}
    </a>
  );

  return (
    <CatalogDialog
      title="Add capabilities"
      description="Skills and Tools of the workspace this agent may use."
      searchLabel="Search capabilities"
      searchPlaceholder="Search capabilities…"
      query={query}
      onQueryChange={setQuery}
      filters={FILTERS.map(({ value, label }) => (
        <Button
          key={value}
          type="button"
          size="sm"
          variant={filter === value ? "secondary" : "outline"}
          aria-pressed={filter === value}
          onClick={() => setFilter(value)}
        >
          {label}
        </Button>
      ))}
      footer={
        <Button type="button" disabled={marked.length === 0} onClick={() => onAdd(marked)}>
          {`Add capabilities (${marked.length})`}
        </Button>
      }
      onClose={onClose}
    >
      {empty ? (
        <p className="text-13 leading-5 text-muted-foreground">
          {`No skills or tools in ${workspaceName} yet. `}
          {canOpenLibrary ? (
            <>
              Create them in {link(SKILLS_PATH, "Library → Skills")} and {link(TOOLS_PATH, "Library → Tools")}, then add
              them here.
            </>
          ) : (
            "An Owner adds them in the Library."
          )}
        </p>
      ) : (
        <>
          {/* P8: picking a Tool gives the agent nothing by itself where the Room does not allow it. */}
          <p className="text-xs leading-normal text-muted-foreground">
            A tool works in a Room only when its audience is the workspace or one of the Room's Collections.
          </p>
          {visible.length > 0 && (
            <ul aria-label="Catalog" className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              {visible.map((capability) => {
                const on = isMarked(capability);
                return (
                  <li key={`${capability.kind}:${capability.id}`}>
                    <button
                      type="button"
                      aria-label={capability.name}
                      aria-pressed={on}
                      onClick={() => toggle(capability)}
                      className={cn(
                        "flex h-30 w-full cursor-pointer flex-col items-start gap-2 rounded-lg border p-3 text-left hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50",
                        on ? "border-primary" : "border-border",
                      )}
                    >
                      <span className="flex w-full min-w-0 items-center gap-2">
                        {capability.mark}
                        <span className="min-w-0 flex-1 truncate text-sm leading-normal font-medium">
                          {capability.name}
                        </span>
                        {on && <Check aria-hidden className="size-4 shrink-0 text-primary" />}
                      </span>
                      <span className="line-clamp-3 text-xs leading-normal text-muted-foreground">
                        {capability.kind === "skill" ? "Skill" : "Tool"}
                        {capability.meta !== "" && ` · ${capability.meta}`}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          {visible.length === 0 && (
            <p role="status" className="text-sm leading-normal text-muted-foreground">
              {words === "" ? "This agent already has everything here." : `No capability matches "${query.trim()}".`}
            </p>
          )}
        </>
      )}
    </CatalogDialog>
  );
}
