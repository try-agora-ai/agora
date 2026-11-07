import type {
  AgentResponse,
  AgentSkillChoiceListResponse,
  AgentToolChoiceListResponse,
  CollectionListResponse,
  DataSourceListResponse,
} from "@agora/contracts";
import { Blocks, BookOpen, Check, Folder, Grid2x2Plus, X } from "lucide-react";
import { type ReactNode, useState } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { originOf } from "@/lib/collections.ts";
import { SKILLS_PATH, TOOLS_PATH } from "@/lib/route.ts";
import { markOf } from "@/lib/tools.ts";
import { AddKnowledgeDialog } from "./add-knowledge-dialog.tsx";
import { CatalogDialog } from "./catalog-dialog.tsx";
import { ProviderMark } from "./provider-mark.tsx";

/** What the agent's draft holds: the ids of its Tools, of its Skills and of its Collections (#756, ADR-0082). */
export type Capabilities = { toolIds: string[]; skillIds: string[]; collectionIds: string[] };

type Collection = CollectionListResponse["collections"][number];
type DataSource = DataSourceListResponse["dataSources"][number];

type Props = {
  /** The Tools of the workspace (`GET /agents/tools`); left out while read, `"failed"` if not read. */
  tools: AgentToolChoiceListResponse["tools"] | "failed" | undefined;
  /** The active Skills of the workspace (`GET /agents/skills`); left out while read, `"failed"` if not read. */
  skills: AgentSkillChoiceListResponse["skills"] | "failed" | undefined;
  /** #756: the Collections the person reads (`GET /collections`); left out while read, `"failed"` if not read. */
  collections: Collection[] | "failed" | undefined;
  /** Where each Collection's content comes from, which only an Owner reads; `null` for anyone else. */
  dataSources: DataSource[] | null;
  /** The agent as saved, `null` while new: it names what the workspace's lists no longer offer, as an archived Skill. */
  agent: AgentResponse | null;
  selected: Capabilities;
  onChange: (next: Capabilities) => void;
  disabled: boolean;
  /** Why the API, or the contract, refused the Tools, the Skills or the Collections. */
  errors: string[];
  /** The workspace's name, which the empty catalog names. */
  workspaceName: string;
  /** #647: the empty catalog links to Library → Tools and → Skills only for who may open them (an Owner). */
  canOpenLibrary: boolean;
  /** Opens another address of Work. */
  go: (path: string) => void;
};

type Kind = "skill" | "tool";
/**
 * A Skill, a Tool or a Collection as a card. Ids carry their kind's prefix (ADR-0013), so an id alone tells them apart;
 * `kind` is what the filters of Add capabilities read, and a Collection, which they never list, has none.
 */
type Capability = { kind: Kind | null; id: string; name: string; meta: string; mark: ReactNode };
type Filter = "all" | Kind;

const FILTERS: ReadonlyArray<{ value: Filter; label: string }> = [
  { value: "all", label: "All" },
  { value: "skill", label: "Skills" },
  { value: "tool", label: "Tools" },
];

/** The logos of the Tools' catalog (public/assets/providers/README.md), for the strip of the empty block. */
const LOGOS = ["notion", "github", "linear", "atlassian", "intercom", "gitlab", "asana", "supabase"];

const SKILL_MARK = (
  <span
    aria-hidden
    className="flex size-8 shrink-0 items-center justify-center rounded-md border border-border bg-muted text-muted-foreground"
  >
    <Blocks className="size-4" />
  </span>
);

/** A Collection whose Connection the person does not read: a folder. */
const FOLDER_MARK = (
  <span
    aria-hidden
    data-provider="collection"
    className="flex size-8 shrink-0 items-center justify-center rounded-md border border-border bg-muted text-muted-foreground"
  >
    <Folder className="size-4" />
  </span>
);

/** The mark of a Collection: the Connection its content comes from, when the person reads the data sources. */
function collectionMarkOf(collection: Collection, dataSources: DataSource[] | null): ReactNode {
  const source = dataSources?.find((each) => collection.items.some((item) => item.dataSourceId === each.id));
  // #955: the Collection's own folder is no data source anyone lists; its files show as files to everyone.
  if (source === undefined && collection.items.some((item) => item.inCollectionFolder === true))
    return <ProviderMark provider="files" size="small" />;
  if (source === undefined) return FOLDER_MARK;
  // An upload's data source is Files.
  return <ProviderMark provider={source.kind === "upload" ? "files" : source.kind} size="small" />;
}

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
 * catalog, which marks several and adds them at once. #756: Add knowledge, the Collections the person reads (ADR-0082),
 * shown as cards after the Skills and the Tools.
 */
export function CapabilitiesBlock({
  tools,
  skills,
  collections,
  dataSources,
  agent,
  selected,
  onChange,
  disabled,
  errors,
  workspaceName,
  canOpenLibrary,
  go,
}: Props) {
  const [adding, setAdding] = useState(false);
  const [addingKnowledge, setAddingKnowledge] = useState(false);
  const toolList = Array.isArray(tools) ? tools : [];
  const skillList = Array.isArray(skills) ? skills : [];
  const collectionList = Array.isArray(collections) ? collections : [];
  // What the agent has, by id: it names what left the workspace's lists.
  const had = new Map<string, { name: string; archived?: boolean }>();
  if (agent !== null) for (const one of [...agent.tools, ...agent.skills, ...agent.collections]) had.set(one.id, one);
  const collectionOf = (collection: Collection): Capability => ({
    kind: null,
    id: collection.id,
    name: collection.name,
    meta: originOf(collection.items, dataSources),
    mark: collectionMarkOf(collection, dataSources),
  });

  // What the agent has, as cards: the Skills, then the Tools, by the workspace's lists or, when they left them, by the
  // agent. An archived Skill shows only here, to be removed, never to be added anew (#644).
  const chosen: Capability[] = [
    ...selected.skillIds.map((id) => {
      const listed = skillList.find((skill) => skill.id === id);
      if (listed !== undefined) return skillOf(listed);
      const old = had.get(id);
      return {
        kind: "skill" as const,
        id,
        name: old?.name ?? id,
        meta: old?.archived ? "Archived · keeps working for this agent" : "",
        mark: SKILL_MARK,
      };
    }),
    ...selected.toolIds.map((id) => {
      const listed = toolList.find((tool) => tool.id === id);
      if (listed !== undefined) return toolOf(listed);
      const mark = <ProviderMark provider="mcp_server" size="small" />;
      return { kind: "tool" as const, id, name: had.get(id)?.name ?? id, meta: "", mark };
    }),
    ...selected.collectionIds.map((id) => {
      const listed = collectionList.find((collection) => collection.id === id);
      if (listed !== undefined) return collectionOf(listed);
      return { kind: null, id, name: had.get(id)?.name ?? id, meta: "", mark: FOLDER_MARK };
    }),
  ];
  const reading = tools === undefined || skills === undefined || collections === undefined;
  const body = reading ? "reading" : chosen.length === 0 ? "empty" : "chosen";
  // ADR-0082: who does not read every Collection the agent knows cannot save it; their names never reach them.
  const hidden = agent?.hiddenCollectionCount ?? 0;

  // Ids carry their kind (ADR-0013): taking one off both lists takes it off the one it is in.
  function remove(capability: Capability) {
    onChange({
      toolIds: selected.toolIds.filter((id) => id !== capability.id),
      skillIds: selected.skillIds.filter((id) => id !== capability.id),
      collectionIds: selected.collectionIds.filter((id) => id !== capability.id),
    });
  }

  const buttons = (
    <>
      <Button type="button" onClick={() => setAdding(true)} disabled={disabled}>
        <Grid2x2Plus aria-hidden />
        Add capabilities
      </Button>
      <Button type="button" variant="outline" onClick={() => setAddingKnowledge(true)} disabled={disabled}>
        <BookOpen aria-hidden />
        Add knowledge
      </Button>
    </>
  );

  return (
    <section aria-labelledby="agent-capabilities-label" className="flex flex-col gap-3">
      <header className="flex flex-col items-start justify-between gap-3 sm:flex-row">
        <div className="flex min-w-0 flex-col gap-1">
          <h2 id="agent-capabilities-label" className="text-sm leading-normal font-semibold">
            Capabilities and knowledge
          </h2>
          <p className="text-xs leading-normal text-muted-foreground">
            Add skills, tools, and knowledge to enhance your agent's abilities.
          </p>
        </div>
        {body === "chosen" && <div className="flex shrink-0 flex-wrap items-center gap-2">{buttons}</div>}
      </header>
      {hidden > 0 && (
        <p role="alert" className="text-xs leading-normal text-destructive">
          {`Needs access you don't have: this agent knows ${hidden === 1 ? "a Collection" : `${hidden} Collections`} you can't read, so you can't save it. Ask an Owner for access.`}
        </p>
      )}
      {body === "reading" && <Skeleton className="h-36" />}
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
      {collections === "failed" && (
        <p role="alert" className="text-xs leading-normal text-destructive">
          Couldn't read the Collections you can see. Open the editor again; the agent keeps the ones it has.
        </p>
      )}
      {body === "empty" && (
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
          <div className="flex flex-wrap items-center justify-center gap-2">{buttons}</div>
        </div>
      )}
      {body === "chosen" && (
        <ul aria-label="Capabilities of this agent" className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {chosen.map((capability) => (
            <li
              key={capability.id}
              aria-label={capability.name}
              className="flex min-h-16 items-center gap-3 rounded-lg border border-border px-3 py-2"
            >
              {capability.mark}
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="truncate text-sm leading-normal font-medium">{capability.name}</span>
                <span className="truncate text-xs leading-normal text-muted-foreground empty:hidden">
                  {capability.meta}
                </span>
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
          empty={skillList.length + toolList.length === 0}
          workspaceName={workspaceName}
          canOpenLibrary={canOpenLibrary}
          go={go}
          onClose={() => setAdding(false)}
          onAdd={(marked) => {
            onChange({
              ...selected,
              toolIds: [...selected.toolIds, ...marked.filter((one) => one.kind === "tool").map((one) => one.id)],
              skillIds: [...selected.skillIds, ...marked.filter((one) => one.kind === "skill").map((one) => one.id)],
            });
            setAdding(false);
          }}
        />
      )}
      {addingKnowledge && (
        <AddKnowledgeDialog
          offered={collectionList
            .filter((collection) => !selected.collectionIds.includes(collection.id))
            .map(collectionOf)}
          empty={collectionList.length === 0}
          workspaceName={workspaceName}
          canOpenLibrary={canOpenLibrary}
          go={go}
          onClose={() => setAddingKnowledge(false)}
          onAdd={(collectionIds) => {
            onChange({ ...selected, collectionIds: [...selected.collectionIds, ...collectionIds] });
            setAddingKnowledge(false);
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

  function toggle(capability: Capability) {
    setMarked((now) =>
      now.some((one) => one.id === capability.id)
        ? now.filter((one) => one.id !== capability.id)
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
        // The look follows aria-pressed, which the tests read: no class depends on the filter.
        <Button
          key={value}
          type="button"
          size="sm"
          variant="outline"
          aria-pressed={filter === value}
          onClick={() => setFilter(value)}
          className="aria-pressed:bg-secondary aria-pressed:text-secondary-foreground"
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
            A tool works in a Room only when its audience is the workspace or a Collection this agent knows.
          </p>
          <ul aria-label="Catalog" className="grid grid-cols-1 gap-3 empty:hidden sm:grid-cols-3">
            {visible.map((capability) => (
              <li key={capability.id}>
                {/* The look follows aria-pressed, which the tests read: no class depends on the mark. */}
                <button
                  type="button"
                  aria-label={capability.name}
                  aria-pressed={marked.some((one) => one.id === capability.id)}
                  onClick={() => toggle(capability)}
                  className="group flex h-30 w-full cursor-pointer flex-col items-start gap-2 rounded-lg border border-border p-3 text-left hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50 aria-pressed:border-primary"
                >
                  <span className="flex w-full min-w-0 items-center gap-2">
                    {capability.mark}
                    <span className="min-w-0 flex-1 truncate text-sm leading-normal font-medium">
                      {capability.name}
                    </span>
                    <Check aria-hidden className="hidden size-4 shrink-0 text-primary group-aria-pressed:block" />
                  </span>
                  <span className="line-clamp-3 text-xs leading-normal text-muted-foreground">{capability.meta}</span>
                </button>
              </li>
            ))}
          </ul>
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
