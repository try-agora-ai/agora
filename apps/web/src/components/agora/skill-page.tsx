import type { SkillResponse } from "@agora/contracts";
import { Bot, ChevronLeft, Layers, Wrench } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useReadRetry } from "@/hooks/use-read-retry.ts";
import {
  type ApiClient,
  type ApiFailure,
  archiveSkill,
  fetchCollections,
  fetchSkill,
  restoreSkill,
} from "@/lib/api.ts";
import { ConfirmDialog } from "./confirm-dialog.tsx";
import { ConnectionNotFound } from "./connection-page.tsx";
import { LibraryEmpty } from "./library-empty.tsx";
import { LibraryHeading } from "./library-heading.tsx";
import { LibraryListContent } from "./library-list-content.tsx";
import { SkillEditor } from "./skill-editor.tsx";

type Props = {
  client: ApiClient;
  skillId: string;
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
  onBack: () => void;
  /** The connection band, under the header (#121). */
  banner?: ReactNode;
};

/**
 * Prototype: the detail of `skills-library.tsx` (#645): "All skills", the Skill's name and description, its state,
 * Edit and Archive (or Restore), and the tabs Info and Used by. Archiving keeps the Skill working for the agents that
 * have it and takes it out of new choices (#644, ADR-0080).
 */
export function SkillPage({ client, skillId, failureText, onSignedOut, onBack, banner }: Props) {
  const [skill, setSkill] = useState<SkillResponse | null>(null);
  const [state, setState] = useState<"reading" | "missing" | string>("reading");
  const [editing, setEditing] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  /** The active Collections of the Library, to mark one the Skill has that was removed since; `null` until read. */
  const [activeCollections, setActiveCollections] = useState<Set<string> | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void fetchCollections(client, controller.signal).then((result) => {
      if (!controller.signal.aborted && result.ok) {
        setActiveCollections(new Set(result.value.collections.map((each) => each.id)));
      }
    });
    return () => controller.abort();
  }, [client]);

  const reading = useReadRetry(
    useCallback((signal: AbortSignal) => fetchSkill(client, skillId, signal), [client, skillId]),
    (result) => {
      if (result.ok) {
        setSkill(result.value);
        setState("read");
      } else if (result.failure === "unauthenticated") onSignedOut();
      else if (result.failure === "refused") setState("missing");
      else setState(failureText(result.failure));
    },
  );

  async function change(action: typeof archiveSkill) {
    setBusy(true);
    setActionError(null);
    const result = await action(client, skillId);
    setBusy(false);
    if (result.ok) {
      setSkill(result.value);
      setArchiving(false);
    } else if (result.failure === "unauthenticated") onSignedOut();
    else setActionError(result.failure === "refused" ? result.message : failureText(result.failure));
  }

  const back = (
    <Button variant="ghost" className="self-start" onClick={onBack}>
      <ChevronLeft aria-hidden />
      All skills
    </Button>
  );
  if (state === "missing") {
    return (
      <ConnectionNotFound
        action={
          <Button variant="outline" onClick={onBack}>
            Go to Skills
          </Button>
        }
      />
    );
  }
  if (skill === null) {
    return (
      <div className="flex h-svh flex-col overflow-y-auto px-7 pt-12 pb-8">
        <div className="mx-auto flex w-full max-w-230 flex-col gap-6">
          {back}
          <LibraryListContent
            noun="the skill"
            error={state === "reading" ? null : state}
            pending={reading.pending}
            onRetry={reading.retry}
          />
        </div>
      </div>
    );
  }

  const section = (title: string, children: ReactNode) => (
    <section className="flex flex-col gap-2">
      <h2 className="text-sm leading-normal font-semibold">{title}</h2>
      {children}
    </section>
  );
  const named = (icon: ReactNode, items: Array<{ id: string; name: string; unavailable?: boolean }>) => (
    <ul className="flex flex-col gap-1.5">
      {items.map((item) => (
        <li key={item.id} className="flex items-center gap-2 text-sm">
          {icon}
          {item.name}
          {item.unavailable && <span className="text-xs text-destructive">Unavailable · removed from the Library</span>}
        </li>
      ))}
    </ul>
  );
  const iconClass = "size-4 text-muted-foreground";

  return (
    <div className="flex h-svh flex-col overflow-y-auto px-7 pt-12 pb-8">
      <div className="mx-auto flex w-full max-w-230 flex-col gap-6">
        {back}
        <LibraryHeading
          title={skill.name}
          description={skill.description}
          action={
            <div className="flex gap-2">
              {skill.archived ? (
                <Button variant="outline" disabled={busy} onClick={() => void change(restoreSkill)}>
                  Restore skill
                </Button>
              ) : (
                <>
                  <Button variant="outline" onClick={() => setEditing(true)}>
                    Edit
                  </Button>
                  <Button
                    variant="outline"
                    onClick={() => {
                      setActionError(null);
                      setArchiving(true);
                    }}
                  >
                    Archive
                  </Button>
                </>
              )}
            </div>
          }
        />
        {banner}
        <span className="self-start rounded-md border border-border px-2 py-0.5 text-xs text-muted-foreground">
          {skill.archived ? "Archived" : `Workspace skill · v${skill.version}`}
        </span>
        {actionError !== null && !archiving && (
          <p role="alert" className="text-xs text-destructive">
            {actionError}
          </p>
        )}
        <Tabs defaultValue="info">
          <TabsList aria-label="Skill details" className="h-10">
            <TabsTrigger value="info" className="text-muted-foreground px-3">
              Info
            </TabsTrigger>
            <TabsTrigger value="used-by" className="text-muted-foreground px-3">
              {`Used by · ${skill.usedBy.length}`}
            </TabsTrigger>
          </TabsList>
          <TabsContent value="info" className="flex flex-col gap-6 pt-4">
            {section("When to use", <p className="text-sm whitespace-pre-line">{skill.whenToUse}</p>)}
            {section("Instructions", <p className="text-sm whitespace-pre-line">{skill.instructions}</p>)}
            {skill.collections.length > 0 &&
              section(
                "Collections",
                named(
                  <Layers aria-hidden className={iconClass} />,
                  skill.collections.map((each) => ({
                    ...each,
                    unavailable: activeCollections !== null && !activeCollections.has(each.id),
                  })),
                ),
              )}
            {skill.tools.length > 0 &&
              section("Tools", named(<Wrench aria-hidden className={iconClass} />, skill.tools))}
          </TabsContent>
          <TabsContent value="used-by" className="pt-4">
            {skill.usedBy.length === 0 ? (
              <LibraryEmpty title="Not used yet" description="Add this skill from an agent's editor." />
            ) : (
              <ul aria-label="Agents using this skill" className="flex flex-col border-t border-border">
                {skill.usedBy.map((agent) => (
                  <li key={agent.id} className="flex min-h-14 items-center gap-3 border-b border-border px-4 text-sm">
                    <Bot aria-hidden className={iconClass} />
                    <span className="flex-1 font-medium">{agent.name}</span>
                    {agent.archived && <span className="text-xs text-muted-foreground">Archived agent</span>}
                  </li>
                ))}
              </ul>
            )}
          </TabsContent>
        </Tabs>
      </div>
      {editing && (
        <SkillEditor
          client={client}
          skill={skill}
          failureText={failureText}
          onSignedOut={onSignedOut}
          onClose={() => setEditing(false)}
          onSaved={(saved) => {
            setEditing(false);
            setSkill(saved);
          }}
        />
      )}
      <ConfirmDialog
        open={archiving}
        onClose={() => setArchiving(false)}
        title={`Archive ${skill.name}?`}
        description={
          skill.usedBy.length === 0
            ? "It leaves the skills agents can pick. You can restore it from Archived."
            : `It leaves the skills agents can pick. ${skill.usedBy.map((agent) => agent.name).join(", ")} keep using it as it is now. You can restore it from Archived.`
        }
        confirmLabel="Archive"
        submittingLabel="Archiving…"
        submittingText={`Archiving ${skill.name}…`}
        onConfirm={() => void change(archiveSkill)}
        submitting={busy}
        submitError={archiving ? actionError : null}
      />
    </div>
  );
}
