import {
  RenameRoomBody,
  type RoomAgentKnowledgeResponse,
  type RoomKnowledgeResponse,
  type RoomResponse,
  type RoomToolListResponse,
} from "@agora/contracts";
import { Archive, Bot, ChevronRight, Pencil, UserPlus } from "lucide-react";
import {
  type ComponentProps,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { LinkedCollection as Linked } from "@/hooks/use-room-collections.ts";
import type { RoomPermissions } from "@/hooks/use-room-permissions.ts";
import { connectionKindsText } from "@/lib/collections.ts";
import { SETTINGS_SECTIONS, type SettingsSection, type SettingsStep } from "@/lib/room-settings.ts";
import { AgentRow } from "./agent-row.tsx";
import { LinkedCollection } from "./linked-collection.tsx";
import { type MemberAction, MemberRow, type MemberRowItem } from "./member-row.tsx";
import { Notice } from "./notice.tsx";
import { RefreshButton } from "./refresh-button.tsx";
import { RoomAgentSuspension } from "./room-agent-suspension.tsx";
import { RoomSettingsStep } from "./room-settings-step.tsx";
import { RoomToolRow } from "./room-tool-row.tsx";
import { SidePanelHeader } from "./side-panel-header.tsx";

type Member = RoomResponse["members"][number];
type Agent = RoomResponse["agents"][number];

type Props = {
  roomName: string;
  section: SettingsSection;
  onSection: (section: SettingsSection) => void;
  onClose: () => void;
  /** The step of adding open in place of the sections (#421), or `null`. */
  step: SettingsStep | null;
  onStep: (step: SettingsStep | null) => void;
  /** What each step reads and sends. */
  adding: Omit<ComponentProps<typeof RoomSettingsStep>, "step" | "roomName" | "query" | "onQuery" | "onBack">;
  /** What the person may change, as the API decided it (#420). */
  permissions: RoomPermissions;
  userId: string;
  members: Member[];
  /** Who has the Room open now (#15), the person included. */
  present: ReadonlySet<string>;
  /** The userId of the row whose action is on its way, and why the last change of role failed. */
  busy: string | null;
  error: string | null;
  onAction: (action: MemberAction, member: Member) => void;
  /** ADR-0135: "Message" opens the direct message with another person of the Room. */
  canMessage?: boolean;
  agents: Agent[];
  knowledge?: RoomAgentKnowledgeResponse | null;
  knowledgeError?: string | null;
  knowledgePending: boolean;
  onRefreshKnowledge: () => void;
  onRequestKnowledgeAccess?: (agentId: string) => Promise<string | null>;
  busyAgent: string | null;
  onRemoveAgent: (agent: Agent) => void;
  /** #635: "About" on an agent, which opens Library → Agents; without it, the rows have no About. */
  onAboutAgent?: () => void;
  /** #422: the Tools of the Room's agents, `null` while read the first time, and why they could not be read. */
  tools: RoomToolListResponse | null;
  toolsError: string | null;
  /** "Manage in Library → Tools", for who the API lets manage the Tools. */
  onOpenTools?: () => void;
  /** The Room's Collections, `null` while read the first time, and why they could not be read. */
  collections: Linked[] | null;
  /** #758: which agents brought each Collection and what the Room requires, read with them. */
  roomKnowledge?: RoomKnowledgeResponse | null;
  collectionsError: string | null;
  /** Resolves with the message to show when the Room was not renamed, or `null` when it was. */
  onRename: (name: string) => Promise<string | null>;
  /** An Owner who only reads the Room (#21): "Join Room" in the summary. */
  onJoin?: () => void;
  /** #441: the Room is archived, read-only (#439). */
  archived?: boolean;
  /** #1328: in Settings, how the Room's agents join the conversation; absent, the section is not shown. */
  turnTaking?: ReactNode;
  /** #1294: the Calls section, the Room's calls and each one's page; absent, the panel has no Calls. */
  calls?: ReactNode;
  /** "Archive Room", for who the API lets archive it: never in the General. Opens its confirmation. */
  onArchive?: () => void;
};

const TITLES: Record<SettingsSection, string> = {
  people: "People",
  agents: "Agents",
  collections: "Knowledge",
  tools: "Tools",
  calls: "Calls",
  settings: "Settings",
};
const MAX_NAME = RenameRoomBody.shape.name.maxLength ?? 80;
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * What a person may do on a row (#14). Who manages members: "Make admin" on a member, "Remove admin role" on any
 * admin, and "Remove from Room" on anyone else. Leaving lives only in Settings. The only active admin sees
 * their role turned off, with the reason (#138); the API decides again. #310: on a suspended member,
 * only the removal.
 */
function itemsFor(
  member: Member,
  userId: string,
  manage: boolean,
  onlyAdmin: boolean,
  roomName: string,
  message: boolean,
): MemberRowItem[] {
  const own = member.userId === userId;
  if (member.status === "suspended") return manage && !own ? [{ action: "remove" as const }] : [];
  // ADR-0135: anyone of the Room messages another active person of it directly.
  const messaging: MemberRowItem[] = message && !own ? [{ action: "message" }] : [];
  if (!manage) return messaging;
  const lastAdmin = onlyAdmin && member.role === "admin";
  const items: MemberRowItem[] = [
    ...messaging,
    member.role === "member"
      ? { action: "make-admin" }
      : lastAdmin
        ? {
            action: "remove-admin-role",
            unavailable: `${roomName} needs at least one admin. Make someone else an admin first.`,
          }
        : { action: "remove-admin-role" },
  ];
  if (!own) items.push({ action: "remove" });

  return items;
}

function SectionHeading({ title, action }: { title: string; action?: ReactNode }) {
  return (
    <div className="flex min-w-0 items-center justify-between gap-2">
      <h3 className="min-w-0 text-sm leading-normal font-semibold">{title}</h3>
      {action}
    </div>
  );
}

/**
 * agora-design-system, RoomSettings (#419): the 400 px panel beside the conversation, part of the layout and not an
 * overlay. The Room's name, renamed in place, and its summary over the sections; each section's controls follow the
 * flags the API answered. Adding opens a step in place of the sections (#421), and Tools comes with #422.
 */
export function RoomSettings(props: Props) {
  const { roomName, permissions, userId, members, collections } = props;
  // #1294: a Room that shows no calls has no Calls section, and an address naming it opens People.
  const shown = SETTINGS_SECTIONS.filter((known) => known !== "calls" || props.calls !== undefined);
  const section = shown.includes(props.section) ? props.section : "people";
  const agents = props.knowledge?.agents ?? props.agents;
  // #758: the Knowledge panel groups the Room's Collections by the active agents that brought them; a suspended agent
  // brings none until it comes back (#757).
  const suspendedAgents = props.knowledge?.agents.filter((agent) => agent.status === "suspended") ?? [];
  const activeAgents = agents.filter(
    (agent) => !suspendedAgents.some((suspended) => suspended.agentId === agent.agentId),
  );
  const broughtBy = (collectionId: string) =>
    props.roomKnowledge?.brought.find((each) => each.collectionId === collectionId)?.agentIds ?? [];
  const panel = useRef<HTMLElement>(null);
  const [title, setTitle] = useState<HTMLHeadingElement | null>(null);
  const sections = useRef<Partial<Record<SettingsSection, HTMLElement | null>>>({});
  const [draft, setDraft] = useState<string | null>(null);
  const [renameError, setRenameError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // #421: what each step searched, kept while the panel is open so Back and opening the step again do not lose it.
  const [queries, setQueries] = useState<Record<SettingsStep, string>>({ people: "", agents: "" });
  const adds = useRef<Partial<Record<SettingsStep, HTMLButtonElement | null>>>({});
  const backFrom = useRef<SettingsStep | null>(null);
  // A step stays open only while the person may still add there: losing the role while in it shows the sections.
  const step =
    props.step === "people" && permissions.canManageMembers
      ? "people"
      : props.step === "agents" && permissions.canManageAgents
        ? "agents"
        : null;
  useEffect(() => {
    if (step !== null || title === null) return;
    title.focus();
  }, [step, title]);
  useEffect(() => {
    if (step !== null) return;
    // Not returned: in Chrome scrollIntoView answers a Promise, which React would take for the clean-up.
    void sections.current[section]?.scrollIntoView({ block: "start" });
    // Back gives the focus to the Add that opened the step.
    if (backFrom.current !== null) adds.current[backFrom.current]?.focus();
    backFrom.current = null;
  }, [section, step]);
  const openStep = (opened: SettingsStep) => {
    props.onSection(opened);
    props.onStep(opened);
  };

  const self = members.find((member) => member.userId === userId && member.status === "active");
  // #3, P8: a suspended admin cannot take over, and the API counts only the active ones.
  // #304: who lost access to a Collection of the Room; the Access section says how they come back.
  const suspended = members.filter((member) => member.status === "suspended").length;
  const onlyAdmin = members.filter((member) => member.role === "admin" && member.status === "active").length === 1;
  const lastAdmin = onlyAdmin && self?.role === "admin";

  async function rename(event: FormEvent) {
    event.preventDefault();
    if (draft === null || !draft.trim()) return;
    setSaving(true);
    const failure = await props.onRename(draft);
    setSaving(false);
    setRenameError(failure);
    if (failure === null) setDraft(null);
  }
  function closeOnEscape(event: KeyboardEvent) {
    // A menu or dialog opened from the panel is portalled outside it, and closes on its own Esc.
    if (event.key === "Escape" && event.target instanceof Node && panel.current?.contains(event.target))
      props.onClose();
  }

  return (
    <aside
      ref={panel}
      aria-label="Room details"
      onKeyDown={closeOnEscape}
      data-scale="interface"
      // #419: the whole panel on `muted`, not only its fixed top. #1310: 96 units of the interface role, 432 px: the
      // 400 of #846 a type step up, short of stealing the conversation.
      className="flex h-svh w-96 max-w-full shrink-0 max-xl:absolute max-xl:inset-0 max-xl:z-30 max-xl:w-full flex-col overflow-y-auto border-l border-border bg-muted text-13 leading-normal"
    >
      {/* Above the presence mark of the faces scrolled under it, which shadcn's Avatar raises to z-10. */}
      <div className="sticky top-0 z-30 bg-muted">
        <SidePanelHeader title="Room details" titleRef={setTitle} onClose={props.onClose} />
      </div>
      <div className="flex flex-1 flex-col">
        <div className="sticky top-13 z-20 bg-muted">
          {step === null && (
            <>
              <div className="flex flex-col gap-2 px-5 pt-6 pb-4">
                {draft !== null && permissions.canRename && section === "settings" ? (
                  <form onSubmit={(event) => void rename(event)} className="flex flex-col gap-2">
                    <Input
                      autoFocus
                      aria-label="Room name"
                      value={draft}
                      maxLength={MAX_NAME}
                      onChange={(event) => setDraft(event.target.value)}
                      onKeyDown={(event) => {
                        // Esc here cancels the rename only; the panel stays as it was.
                        if (event.key !== "Escape" || saving) return;
                        event.stopPropagation();
                        setDraft(null);
                        setRenameError(null);
                      }}
                    />
                    {renameError !== null && (
                      <p role="alert" className="text-xs text-destructive">
                        {renameError}
                      </p>
                    )}
                    <div className="flex gap-2">
                      <Button type="submit" size="sm" disabled={!draft.trim() || saving}>
                        {saving ? "Saving…" : "Save"}
                      </Button>
                      <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={() => setDraft(null)}>
                        Cancel
                      </Button>
                    </div>
                  </form>
                ) : (
                  <div className="flex min-w-0 items-center justify-between gap-2">
                    <h2 className="min-w-0 font-sans text-26 leading-display wrap-anywhere">{roomName}</h2>
                    {permissions.canRename && section === "settings" && (
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label="Rename Room"
                        onClick={() => {
                          setRenameError(null);
                          setDraft(roomName);
                        }}
                      >
                        <Pencil className="size-3.5" />
                      </Button>
                    )}
                  </div>
                )}
                <p className="text-muted-foreground">
                  {count(members.length, "person", "people")} · {count(agents.length, "agent")} ·{" "}
                  {count(collections?.length ?? 0, "Collection")}
                </p>
                {props.onJoin && (
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-muted-foreground">Read-only · Workspace Owner</p>
                    <Button onClick={props.onJoin}>Join Room</Button>
                  </div>
                )}
              </div>
              <nav aria-label="Room details sections" className="flex flex-wrap gap-1 border-b border-border px-5 pb-4">
                {shown.map((known) => (
                  <button
                    key={known}
                    type="button"
                    aria-current={known === section ? "location" : undefined}
                    onClick={() => props.onSection(known)}
                    className="rounded-md px-2 py-1.5 text-left text-muted-foreground hover:bg-accent hover:text-foreground aria-[current]:bg-accent aria-[current]:text-foreground"
                  >
                    {TITLES[known]}
                  </button>
                ))}
              </nav>
            </>
          )}
        </div>
        {step !== null ? (
          <RoomSettingsStep
            {...props.adding}
            key={step}
            step={step}
            roomName={roomName}
            query={queries[step]}
            onQuery={(query) => setQueries((current) => ({ ...current, [step]: query }))}
            onBack={() => {
              backFrom.current = step;
              props.onStep(null);
            }}
          />
        ) : (
          shown
            .filter((known) => known === section)
            .map((known) => (
              <section
                key={known}
                aria-label={TITLES[known]}
                ref={(element) => {
                  sections.current[known] = element;
                }}
                className="flex scroll-mt-64 flex-col gap-3 border-b border-border p-5"
              >
                {known === "people" && (
                  <>
                    <SectionHeading
                      title="People"
                      action={
                        permissions.canManageMembers && (
                          <Button
                            ref={(element) => {
                              adds.current.people = element;
                            }}
                            variant="outline"
                            size="sm"
                            onClick={() => openStep("people")}
                          >
                            <UserPlus aria-hidden />
                            Add people
                          </Button>
                        )
                      }
                    />
                    {props.error !== null && <Notice>{props.error}</Notice>}
                    <ul className="flex flex-col gap-1">
                      {members.map((member) => (
                        <MemberRow
                          key={member.userId}
                          name={member.userId === userId ? `${member.name} (you)` : member.name}
                          role={member.role}
                          state={member.status === "suspended" ? "suspended" : "default"}
                          presence={props.present.has(member.userId) ? "online" : "none"}
                          photo={{ userId: member.userId, version: member.photoVersion }}
                          items={itemsFor(
                            member,
                            userId,
                            permissions.canManageMembers,
                            onlyAdmin,
                            roomName,
                            props.canMessage === true,
                          )}
                          busy={props.busy === member.userId}
                          onAction={(action) => props.onAction(action, member)}
                        />
                      ))}
                    </ul>
                  </>
                )}
                {known === "agents" && (
                  <>
                    <SectionHeading
                      title="Agents"
                      action={
                        <div className="flex shrink-0 items-center gap-2">
                          <RefreshButton
                            label="Refresh access"
                            pending={props.knowledgePending}
                            onRefresh={props.onRefreshKnowledge}
                          />
                          {permissions.canManageAgents && (
                            <Button
                              ref={(element) => {
                                adds.current.agents = element;
                              }}
                              variant="outline"
                              size="sm"
                              onClick={() => openStep("agents")}
                            >
                              <Bot aria-hidden />
                              Add agent
                            </Button>
                          )}
                        </div>
                      }
                    />
                    {props.knowledgeError && <Notice>{props.knowledgeError}</Notice>}
                    {props.knowledgePending ? (
                      <p role="status" className="text-muted-foreground">
                        Reading current access…
                      </p>
                    ) : agents.length === 0 ? (
                      <p className="text-muted-foreground">
                        {permissions.canManageAgents
                          ? "No agents yet. Add one to make it available to mention."
                          : "No agents yet."}
                      </p>
                    ) : (
                      <ul className="flex flex-col gap-1">
                        {agents.map((agent) => {
                          const current = props.knowledge?.agents.find((known) => known.agentId === agent.agentId);
                          return (
                            <AgentRow
                              key={agent.agentId}
                              agentId={agent.agentId}
                              name={agent.name}
                              archived={agent.archived}
                              canRemove={permissions.canManageAgents}
                              busy={props.busyAgent === agent.agentId}
                              onRemove={() => props.onRemoveAgent(agent)}
                              onAbout={props.onAboutAgent}
                              suspended={current?.status === "suspended"}
                            >
                              {current?.status === "suspended" && (
                                <RoomAgentSuspension
                                  agent={current}
                                  userId={userId}
                                  onRequest={props.onRequestKnowledgeAccess}
                                />
                              )}
                            </AgentRow>
                          );
                        })}
                      </ul>
                    )}
                  </>
                )}
                {known === "collections" && (
                  <>
                    {/* #758 (ADR-0082): read only; the agents bring the Room's Collections, and nobody adds or removes one here. */}
                    <SectionHeading title="Knowledge" />
                    <p className="text-muted-foreground">
                      Each agent in this Room brings the Collections it knows and searches only those. Only people with
                      access to all of them can be in the Room.
                    </p>
                    {props.collectionsError !== null && <Notice>{props.collectionsError}</Notice>}
                    {/* Which agents are suspended is read with the current access: until then, nothing is said of them. */}
                    {props.knowledgeError && <Notice>{props.knowledgeError}</Notice>}
                    {props.knowledgePending || (!props.knowledge && !props.knowledgeError) ? (
                      <p role="status" className="text-muted-foreground">
                        Reading current access…
                      </p>
                    ) : !props.knowledge ? null : agents.length === 0 ? (
                      <p className="text-muted-foreground">
                        No agents yet. Collections come with the agents in the Room.
                      </p>
                    ) : null}
                    {!props.knowledgePending &&
                      activeAgents.map((agent) => {
                        const brought = (collections ?? []).filter((collection) =>
                          broughtBy(collection.id).includes(agent.agentId),
                        );
                        return (
                          <section key={agent.agentId} aria-label={agent.name} className="flex flex-col gap-1">
                            <h4 className="text-sm leading-normal font-medium">{agent.name}</h4>
                            {collections !== null && props.roomKnowledge && brought.length === 0 ? (
                              <p className="text-muted-foreground">Knows no Collections.</p>
                            ) : (
                              <ul className="flex flex-col gap-1">
                                {brought.map((collection) => (
                                  <LinkedCollection
                                    key={collection.id}
                                    name={collection.name}
                                    origin={connectionKindsText(collection.connectionKinds)}
                                  />
                                ))}
                              </ul>
                            )}
                          </section>
                        );
                      })}
                    {suspendedAgents.length > 0 && (
                      <section aria-label="Suspended agents" className="flex flex-col gap-2">
                        <h4 className="text-sm leading-normal font-medium">Suspended</h4>
                        <ul className="flex flex-col gap-2">
                          {suspendedAgents.map((agent) => (
                            <li key={agent.agentId} className="flex flex-col gap-1">
                              <span className="font-medium">{agent.name}</span>
                              <RoomAgentSuspension
                                agent={agent}
                                userId={userId}
                                onRequest={props.onRequestKnowledgeAccess}
                              />
                            </li>
                          ))}
                        </ul>
                      </section>
                    )}
                    {/* ADR-0053, P9: the requirement as it is, a Collection that left after an agent answered with it included. */}
                    {(props.roomKnowledge?.required.length ?? 0) > 0 && (
                      <section aria-label="Required to join" className="flex flex-col gap-1">
                        <h4 className="text-sm leading-normal font-medium">Required to join</h4>
                        <ul className="flex flex-col gap-1">
                          {props.roomKnowledge?.required.map((collection) => (
                            <li key={collection.collectionId} className="text-muted-foreground">
                              {collection.name}
                            </li>
                          ))}
                        </ul>
                      </section>
                    )}
                  </>
                )}
                {known === "tools" && (
                  <>
                    {/* #422, decision 7 of 2026-10-25: read only for everyone who reads the Room; the Room turns no Tool on. */}
                    <SectionHeading title="Tools" />
                    <p className="text-muted-foreground">Chosen by agents, filtered by this Room.</p>
                    {props.toolsError !== null && <Notice>{props.toolsError}</Notice>}
                    {props.tools?.tools.length === 0 && (
                      <p className="text-muted-foreground">No Tools configured by the agents in this Room.</p>
                    )}
                    <ul className="flex flex-col gap-2">
                      {(props.tools?.tools ?? []).map((tool) => (
                        <RoomToolRow key={tool.id} tool={tool} />
                      ))}
                    </ul>
                    <p className="text-muted-foreground">
                      Any active member of this Room can approve or decline an action, except one made with a person's
                      own account, which only that person decides. Requests expire after 24 h.
                    </p>
                    {props.tools?.canManageTools && props.onOpenTools && (
                      <Button variant="ghost" className="self-start" onClick={props.onOpenTools}>
                        Manage in Library → Tools
                        <ChevronRight aria-hidden />
                      </Button>
                    )}
                  </>
                )}
                {known === "calls" && props.calls}
                {known === "settings" && (
                  <section aria-label="Access" className="flex flex-col gap-3">
                    <SectionHeading title="Access" />
                    <p className="text-muted-foreground">
                      Only people with access to every Collection in this Room can join.
                    </p>
                    {/* #21: every member knows the access exists and that each opening is recorded; never who, nor when. */}
                    <p className="text-muted-foreground">
                      <span>Workspace Owners can read this conversation.</span> <span>Each opening is recorded.</span>
                    </p>
                    {suspended > 0 && (
                      <p className="text-muted-foreground">
                        {`${count(suspended, "person", "people")} ${suspended === 1 ? "is" : "are"} suspended. They come back on their own when an Owner gives access again.`}
                      </p>
                    )}
                  </section>
                )}
                {known === "settings" && props.turnTaking}
                {known === "settings" && (
                  <section aria-label="Leave and archive" className="flex flex-col gap-3 border-t border-border pt-5">
                    <SectionHeading title="Leave and archive" />
                    {self ? (
                      <>
                        <Button
                          variant="outline"
                          className="self-start"
                          disabled={lastAdmin || props.busy === userId}
                          onClick={() => props.onAction("leave", self)}
                        >
                          Leave Room
                        </Button>
                        {lastAdmin && (
                          <p className="text-muted-foreground">
                            {roomName} needs at least one admin. Make someone else an admin first.
                          </p>
                        )}
                      </>
                    ) : (
                      <p className="text-muted-foreground">You're not a member of this Room.</p>
                    )}
                    {/* #441: the archive, after leaving, as the Dust puts the lasting actions last. */}
                    {props.archived ? (
                      <p className="text-muted-foreground">
                        This Room is archived. Everyone in it reads it, and nobody writes; an admin restores it from the
                        bar under the conversation.
                      </p>
                    ) : (
                      props.onArchive && (
                        <>
                          <Button variant="outline" className="self-start" onClick={props.onArchive}>
                            <Archive aria-hidden />
                            Archive Room
                          </Button>
                          <p className="text-muted-foreground">
                            The Room becomes read-only and moves to Archived for everyone in it. Queued runs, runs in
                            progress and pending approvals are canceled.
                          </p>
                        </>
                      )
                    )}
                  </section>
                )}
              </section>
            ))
        )}
      </div>
    </aside>
  );
}
