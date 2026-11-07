import type { SkillResponse } from "@agora/contracts";
import { Blocks, ChevronDown, MessageSquare, Sparkles } from "lucide-react";
import { type ReactNode, useCallback, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useReadRetry } from "@/hooks/use-read-retry.ts";
import { type ApiClient, type ApiFailure, fetchSkills } from "@/lib/api.ts";
import { listMemory, useRemembered } from "@/lib/list-memory.ts";
import { LibraryEmpty } from "./library-empty.tsx";
import { LibraryFilters } from "./library-filters.tsx";
import { LibraryHeading } from "./library-heading.tsx";
import { LibraryListContent } from "./library-list-content.tsx";
import { LibraryRow } from "./library-row.tsx";
import { MenuItem } from "./menu-item.tsx";
import { SkillEditor } from "./skill-editor.tsx";

const SKILL_TABS = ["Workspace", "Archived"] as const;
type SkillTab = (typeof SKILL_TABS)[number];

type Props = {
  client: ApiClient;
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
  onOpen: (skillId: string) => void;
  /** #777: the editor of a new Skill is open over the list, at its own address. */
  creating: boolean;
  /** #764: it opens on Metis (Create skill ▾ With Metis), or on Summary (From scratch). */
  withMetis: boolean;
  /** Opens it: Create skill ▾ With Metis or From scratch. */
  onCreate: (withMetis: boolean) => void;
  /** #848: Create skill ▾ From conversation: to the personal chat, with a message ready. */
  onFromConversation?: (() => void) | undefined;
  /** Closes it, back to the list. */
  onCloseEditor: () => void;
  /** The connection band, under the header (#121). */
  banner?: ReactNode;
};

const matches = (skill: SkillResponse, query: string) => {
  const needle = query.trim().toLocaleLowerCase();
  return `${skill.name} ${skill.description}`.toLocaleLowerCase().includes(needle);
};

/** "1 agent", "3 agents": the agents whose current version uses the Skill. */
const usedByText = (skill: SkillResponse) => `${skill.usedBy.length} ${skill.usedBy.length === 1 ? "agent" : "agents"}`;

// #476: the list of Skills as it showed last, at once on the next visit, while it is read again.
const remembered = listMemory<SkillResponse[]>();

/**
 * Prototype: Agora / SkillsLibrary (`skills-library.tsx`), the list of Library → Skills (#645) in the Library pattern,
 * with the Workspace and Archived tabs of Dust's "Manage skills" (journeys, dust/02). "Agora" skills and importing a
 * file are out of #645. Only an Owner reaches it.
 */
export function SkillsLibrary({
  client,
  failureText,
  onSignedOut,
  onOpen,
  creating,
  withMetis,
  onCreate,
  onFromConversation,
  onCloseEditor,
  banner,
}: Props) {
  const [skills, setSkills] = useRemembered(remembered);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [tab, setTab] = useState<SkillTab>("Workspace");
  const [query, setQuery] = useState("");
  const chosen = useRef<boolean | null>(null);
  const fromConversation = useRef(false);

  const reading = useReadRetry(
    useCallback((signal: AbortSignal) => fetchSkills(client, signal), [client]),
    (result) => {
      if (result.ok) {
        setSkills(result.value.skills);
        setLoadError(null);
      } else if (result.failure === "unauthenticated") onSignedOut();
      else setLoadError(result.failure === "refused" ? result.message : failureText(result.failure));
    },
  );

  const listed = (skills ?? []).filter((skill) => skill.archived === (tab === "Archived") && matches(skill, query));
  const searched = query.trim() !== "";

  return (
    <div className="flex h-svh flex-col overflow-y-auto px-7 pt-12 pb-8">
      <div className="mx-auto flex w-full max-w-230 flex-col gap-6">
        <LibraryHeading
          title="Skills"
          description="Reusable instructions and resources for your agents."
          action={
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button>
                  Create skill
                  <ChevronDown aria-hidden />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                className="w-90 max-w-[calc(100vw-(--spacing(8)))]"
                // #764: the editor opens over this list, so it opens once the menu closed: a menu still open holds the
                // focus, and refuses it to the editor. The menu has given it back to Create skill by now, which is where
                // the editor returns it when it closes.
                onCloseAutoFocus={() => {
                  // Stryker disable next-line OptionalChaining: only the menu item rendered with this callback can select From conversation before this close handler.
                  if (fromConversation.current) onFromConversation?.();
                  else if (chosen.current !== null) onCreate(chosen.current);
                  fromConversation.current = false;
                  chosen.current = null;
                }}
              >
                <MenuItem
                  icon={Blocks}
                  label="From scratch"
                  description="Configure the skill yourself."
                  onSelect={() => {
                    chosen.current = false;
                  }}
                />
                {onFromConversation && (
                  <MenuItem
                    icon={MessageSquare}
                    label="From conversation"
                    description="Tell Metis what you need, then validate its proposal."
                    onSelect={() => {
                      fromConversation.current = true;
                    }}
                  />
                )}
                <MenuItem
                  icon={Sparkles}
                  label="With Metis"
                  description="Draft with Metis in the editor, then review."
                  onSelect={() => {
                    chosen.current = true;
                  }}
                />
              </DropdownMenuContent>
            </DropdownMenu>
          }
        />
        {banner}
        <LibraryFilters
          values={SKILL_TABS}
          value={tab}
          onChange={setTab}
          tabLabel="Skill lists"
          query={query}
          onQuery={setQuery}
          placeholder="Search skills…"
          searchLabel="Search skills"
        />
        {skills === null || loadError !== null ? (
          <LibraryListContent noun="skills" error={loadError} pending={reading.pending} onRetry={reading.retry} />
        ) : (
          <div className="flex flex-col">
            {listed.length > 0 ? (
              <ul aria-label={`${tab} skills`} className="flex flex-col border-t border-border">
                {listed.map((skill) => (
                  <LibraryRow
                    key={skill.id}
                    title={skill.name}
                    description={skill.description}
                    icon={
                      <span className="flex size-8 items-center justify-center rounded-lg border border-border text-muted-foreground">
                        <Blocks aria-hidden className="size-4" />
                      </span>
                    }
                    // #766: a Skill of origin Agora says so, and no agent of the workspace may have it.
                    columns={
                      <span className="shrink-0 text-13 text-muted-foreground">
                        {skill.origin === "agora" ? "By Agora" : usedByText(skill)}
                      </span>
                    }
                    onOpen={() => onOpen(skill.id)}
                  />
                ))}
              </ul>
            ) : (
              <LibraryEmpty
                title={searched ? "No matching skills" : tab === "Archived" ? "No archived skills" : "No skills yet"}
                description={
                  searched
                    ? "Try another name or clear your search."
                    : "Skills you create and archive will appear here."
                }
              >
                {searched && (
                  <Button variant="outline" onClick={() => setQuery("")}>
                    Clear search
                  </Button>
                )}
              </LibraryEmpty>
            )}
            <p role="status" className="mt-4.5 text-right text-xs leading-4.5 text-muted-foreground">
              {listed.length} {listed.length === 1 ? "skill" : "skills"}
            </p>
          </div>
        )}
      </div>
      {creating && (
        <SkillEditor
          client={client}
          skill={null}
          withMetis={withMetis}
          failureText={failureText}
          onSignedOut={onSignedOut}
          onClose={onCloseEditor}
          onSaved={(skill) => onOpen(skill.id)}
        />
      )}
    </div>
  );
}
