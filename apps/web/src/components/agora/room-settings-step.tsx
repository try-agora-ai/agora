import type { AgentResponse, RoomAgentEntryResponse } from "@agora/contracts";
import { ArrowLeft, Check } from "lucide-react";
import { type ReactNode, type Ref, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { LinkableCollection, LinkFailure } from "@/hooks/use-room-collections.ts";
import type { AddFailure, AgentAddFailure, Candidates } from "@/hooks/use-room-members.ts";
import { connectionKindsText, itemCountText, listOf, namedAndHidden } from "@/lib/collections.ts";
import type { SettingsStep } from "@/lib/room-settings.ts";
import { CandidateRow } from "./candidate-row.tsx";
import { CollectionOption } from "./collection-option.tsx";
import { KnowledgeMissingAccess } from "./knowledge-missing-access.tsx";
import { MentionOption } from "./mention-option.tsx";
import { Notice } from "./notice.tsx";

type Person = Candidates["people"][number];

type Props = {
  step: SettingsStep;
  roomName: string;
  workspaceName: string;
  /** The search of the step, kept by the panel so Back and opening the step again do not lose it. */
  query: string;
  onQuery: (query: string) => void;
  onBack: () => void;
  /** People: the workspace outside the Room and what the Room requires, or the message to show. */
  loadPeople: (signal: AbortSignal) => Promise<Candidates | string>;
  /** Adds one person; resolves with why they were not added, or `null`. */
  onAddPerson: (userId: string) => Promise<AddFailure | null>;
  /** "Request access" (#309): resolves with the Collections asked for, or the message to show. */
  onRequestAccess: (userId: string) => Promise<{ requested: string[] } | string>;
  /** #959: asks the Owners for a member who keeps the agent out of the Room; `null`, or the message to show. */
  onRequestAgentEntryAccess: (agentId: string, userId: string) => Promise<string | null>;
  /** Agents: the catalog's active agents outside the Room when read, or the message to show. */
  loadAgents: (signal: AbortSignal) => Promise<AgentResponse[] | string>;
  /** The Room's agents now, as the log has them: one added meanwhile leaves the list without reading it again. */
  agentsInRoom: string[];
  /** #945: before an agent that brings Collections is chosen, who in the Room does not read them, or the message. */
  onPreviewAgent: (agentId: string) => Promise<RoomAgentEntryResponse["missingAccess"] | string>;
  /** Adds one agent; resolves with why it was not added, or `null`. */
  onAddAgent: (agentId: string) => Promise<AgentAddFailure | null>;
  /** Collections: what the admin may link, or the message to show. */
  loadCollections: (signal: AbortSignal) => Promise<LinkableCollection[] | string>;
  /** The Room's Collections now, as the log has them. */
  collectionsInRoom: string[];
  /** Links one Collection with the `eventId` of its attempt; resolves with why it was not linked, or `null`. */
  onAddCollection: (collectionId: string, eventId: string) => Promise<LinkFailure | null>;
  /** The name the Room knows a member by, for a refusal that names them by id. */
  memberName: (userId: string) => string;
};

// The refusal lists the first five and counts the rest (design/299-room-access, decision 4).
const SHOWN = 5;

const labelOf = (count: number, one: string, many: string) => {
  if (count === 0) return `Add ${many}`;
  return count === 1 ? `Add 1 ${one}` : `Add ${count} ${many}`;
};

/** "launch-plan uses Product docs and Sales playbook. Only people with access to both can join." */
function requirementText(roomName: string, requirement: string[]) {
  const whom = requirement.length === 1 ? "it" : requirement.length === 2 ? "both" : "all of them";
  return `${roomName} uses ${listOf(requirement)}. Only people with access to ${whom} can join.`;
}

/** pen.dev: Room / Collection option, Meta: "From Notion, Google Drive and Files · 5 items" (#285). */
function metaOf(option: Pick<LinkableCollection, "connectionKinds" | "itemCount">): string {
  const origin = option.connectionKinds.length > 0 ? `From ${connectionKindsText(option.connectionKinds)}` : "";
  const count = option.itemCount === null ? "" : itemCountText(option.itemCount);
  return [origin, count].filter(Boolean).join(" · ");
}

const matches = (needle: string, ...texts: string[]) => texts.some((text) => text.toLowerCase().includes(needle));

/**
 * What the step offers and what was chosen. The candidates are read once, when the step opens (#421, audit finding
 * 18): a change of the Room heard live neither empties nor reads them again, so the loader goes through a ref. What
 * joined the Room meanwhile (`inRoom`, as the log has it) leaves the selection.
 */
function useStep<T>(
  load: (signal: AbortSignal) => Promise<T | string>,
  onBack: () => void,
  inRoom: readonly string[] = [],
) {
  const [loaded, setLoaded] = useState<T | null>(null);
  const [chosen, setChosen] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const loadRef = useRef(load);
  // Closed (Back, the X, another step) while an add is on its way: its answer neither updates nor leaves this step.
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);
  // Set while rendering, not in an effect, so no frame counts it (react.dev: adjusting state on a prop change).
  if (chosen.some((id) => inRoom.includes(id))) setChosen(chosen.filter((id) => !inRoom.includes(id)));
  useEffect(() => {
    const controller = new AbortController();
    let current = true;
    void loadRef.current(controller.signal).then((answer) => {
      if (!current) return;
      if (typeof answer === "string") setError(answer);
      else setLoaded(answer);
    });
    return () => {
      controller.abort();
      current = false;
    };
  }, []);

  const toggle = (id: string) =>
    setChosen((current) => (current.includes(id) ? current.filter((each) => each !== id) : [...current, id]));

  /** One at a time, in the order chosen: whoever is in leaves the selection, so trying again sends the rest. */
  async function addAll(add: (id: string) => Promise<boolean>) {
    setSubmitting(true);
    setError(null);
    for (const id of chosen) {
      const added = await add(id);
      if (!open.current) return;
      if (!added) {
        setSubmitting(false);
        return;
      }
      setChosen((current) => current.filter((each) => each !== id));
    }
    setSubmitting(false);
    onBack();
  }

  return { loaded, setLoaded, chosen, setChosen, toggle, submitting, error, setError, addAll };
}

type FrameProps = {
  title: string;
  /** The title takes the focus when the control that had it goes away (Request access turning Requested). */
  titleRef?: Ref<HTMLHeadingElement>;
  hint?: string;
  search: string;
  query: string;
  onQuery: (query: string) => void;
  onBack: () => void;
  submitting: boolean;
  error: string | null;
  /** What sits between the search and the list: the notice of a request, the refusal of a Collection. */
  notice?: ReactNode;
  listLabel: string;
  /** What the list says when it shows nothing; `null` while it is read. */
  empty: string | null;
  children: ReactNode;
  action: string;
  onAction: () => void;
  actionDisabled: boolean;
};

/** Back, the title, the hint, the search, the list under its label, and the action that counts what was chosen. */
function StepFrame(props: FrameProps) {
  return (
    <section aria-labelledby="room-settings-step" className="flex flex-col gap-4 px-5 pt-6 pb-5">
      <Button variant="ghost" size="sm" className="self-start" disabled={props.submitting} onClick={props.onBack}>
        <ArrowLeft aria-hidden />
        Back
      </Button>
      <div className="flex flex-col gap-2">
        <h2
          ref={props.titleRef}
          id="room-settings-step"
          tabIndex={-1}
          className="font-sans text-26 leading-display wrap-anywhere outline-none"
        >
          {props.title}
        </h2>
        {props.hint && <p className="text-muted-foreground">{props.hint}</p>}
      </div>
      <Input
        type="search"
        // The step takes the place of the section that opened it: the search is where the person goes on.
        autoFocus
        aria-label={props.search}
        placeholder={`${props.search}…`}
        value={props.query}
        onChange={(event) => props.onQuery(event.target.value)}
        autoComplete="off"
      />
      {props.notice}
      {props.error !== null && <Notice>{props.error}</Notice>}
      <div className="flex flex-col gap-1">
        <p className="text-xs leading-normal font-medium text-muted-foreground">{props.listLabel}</p>
        {props.empty !== null && <p className="text-muted-foreground">{props.empty}</p>}
        <ul className="flex flex-col gap-1">{props.children}</ul>
      </div>
      {props.submitting && (
        <p role="status" className="text-13 leading-5 text-muted-foreground">
          Adding…
        </p>
      )}
      <Button className="self-start" disabled={props.actionDisabled || props.submitting} onClick={props.onAction}>
        {props.action}
      </Button>
    </section>
  );
}

/**
 * agora-design-system, RoomSettingsStep (#419): adding people, agents or Collections inside Room settings, in place of
 * its sections, never a dialog over it (docs/DESIGN.md, "a dialog does not open another; use a step"). What is chosen
 * is added one at a time, and the step goes back to its section once all of it is in.
 */
export function RoomSettingsStep(props: Props) {
  if (props.step === "people") return <PeopleStep {...props} />;
  if (props.step === "agents") return <AgentsStep {...props} />;
  return <CollectionsStep {...props} />;
}

/**
 * #309 (design/299-room-access): who lacks a Collection the Room requires is turned off with Request access, which
 * turns the row to Requested and says what the Owners were told; losing access after being chosen names the
 * Collection and leaves the selection.
 */
function PeopleStep(props: Props) {
  const { roomName, query } = props;
  const state = useStep(props.loadPeople, props.onBack);
  const { loaded, chosen } = state;
  const [requested, setRequested] = useState<string[]>([]);
  const [requesting, setRequesting] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const people = loaded?.people ?? [];
  const needle = query.trim().toLowerCase();
  const shown = people.filter((person) => matches(needle, person.name, person.email));

  async function add(userId: string) {
    const failure = await props.onAddPerson(userId);
    if (failure === null) return true;
    if (typeof failure === "string") {
      state.setError(failure);
      return false;
    }
    const person = people.find((each) => each.userId === userId);
    state.setLoaded(
      (current) =>
        current && {
          ...current,
          people: current.people.map((each) =>
            each.userId === userId ? { ...each, missingCollections: failure.missing } : each,
          ),
        },
    );
    state.setChosen((current) => current.filter((id) => id !== userId));
    const lost = listOf(failure.missing.map((collection) => collection.name));
    state.setError(`${person?.name ?? "This person"} lost access to ${lost}, so they weren't added.`);
    return false;
  }

  async function request(person: Person) {
    setRequesting(person.userId);
    state.setError(null);
    const answer = await props.onRequestAccess(person.userId);
    setRequesting(null);
    if (typeof answer === "string") {
      state.setError(answer);
      return;
    }
    // The button turns Requested and can no longer hold the focus: it stays in the step, where Esc still closes it.
    title.current?.focus();
    setRequested((current) => [...current, person.userId]);
    setNotice(`We emailed the Owners. ${person.name} can join once they have access to ${listOf(answer.requested)}.`);
  }

  const requirement = loaded?.requirement ?? [];
  return (
    <StepFrame
      title={`Add people to ${roomName}`}
      titleRef={title}
      hint={requirement.length > 0 ? requirementText(roomName, requirement) : undefined}
      search="Search people"
      query={query}
      onQuery={props.onQuery}
      onBack={props.onBack}
      submitting={state.submitting}
      error={state.error}
      notice={notice !== null && <Notice variant="info">{notice}</Notice>}
      listLabel={`People in ${props.workspaceName} workspace`}
      empty={
        loaded === null || shown.length > 0
          ? null
          : people.length === 0
            ? "Everyone in the workspace is already in this Room."
            : "No matching people."
      }
      action={labelOf(chosen.length, "member", "members")}
      onAction={() => void state.addAll(add)}
      actionDisabled={chosen.length === 0}
    >
      {shown.map((person) => {
        const lacks = person.missingCollections.map((collection) => collection.name);
        return (
          <CandidateRow
            key={person.userId}
            name={person.name}
            email={person.email}
            state={
              lacks.length > 0
                ? requested.includes(person.userId)
                  ? "requested"
                  : "missing-access"
                : chosen.includes(person.userId)
                  ? "checked"
                  : "unchecked"
            }
            missing={lacks.length > 0 ? `Missing access · ${lacks.join(", ")}` : undefined}
            onToggle={() => state.toggle(person.userId)}
            onRequest={() => void request(person)}
            requesting={requesting === person.userId}
            disabled={state.submitting}
          />
        );
      })}
    </StepFrame>
  );
}

/** #756: "Brings Sales playbook, Product docs": what the agent brings into the Room; `undefined` when nothing. */
function bringsText(agent: Pick<AgentResponse, "collections" | "hiddenCollectionCount">) {
  const brought = namedAndHidden(
    agent.collections.map((collection) => collection.name),
    agent.hiddenCollectionCount,
  );
  return brought.length === 0 ? undefined : `Brings ${brought.join(", ")}`;
}

type Missing = RoomAgentEntryResponse["missingAccess"];

/** #959: a member the Owners were asked for, for an agent. */
const askedKey = (agentId: string, userId: string) => `${agentId}:${userId}`;

/**
 * #945: before an agent is chosen, who in the Room cannot read what it knows; nothing when everyone can. #959: the
 * admin asks the Owners for all of them at once; the warning then says it went.
 */
function EntryWarning({
  agentId,
  name,
  missing,
  asked,
  asking,
  onAsk,
}: {
  agentId: string;
  name: string;
  missing: Missing | undefined;
  asked: ReadonlySet<string>;
  asking: boolean;
  onAsk: (missing: Missing) => void;
}) {
  if (!missing) return null;
  const done = missing.every((person) => asked.has(askedKey(agentId, person.userId)));
  return (
    <div
      role="status"
      aria-label={`${name} can't join`}
      className="flex flex-col gap-1 rounded-lg border border-border p-3 text-13 leading-5"
    >
      <p>{`${name} would be unavailable in this Room. These people can't read what it knows:`}</p>
      <KnowledgeMissingAccess missing={missing} />
      {done ? (
        <p>{`We emailed the Owners. Add ${name} once they have access.`}</p>
      ) : (
        <>
          <p>{`Ask an Owner to give them access, then add ${name}.`}</p>
          <Button variant="outline" size="sm" className="self-start" disabled={asking} onClick={() => onAsk(missing)}>
            Ask Owners for access
          </Button>
        </>
      )}
    </div>
  );
}

/**
 * #17: the catalog's active agents outside the Room (#945: those the admin sees), each an Agents / Mention option with
 * what it brings, or else what it does. #756 (ADR-0082): an agent whose Collections members of the Room cannot read is
 * refused. #945: choosing one that brings Collections asks first, and one some members cannot read stays unchosen,
 * with who lacks what; a refusal on adding is access that changed in between. Those people cannot see the agent, so
 * the step tells the admin to ask an Owner for them.
 */
function AgentsStep(props: Props) {
  const { roomName, query } = props;
  const state = useStep(props.loadAgents, props.onBack, props.agentsInRoom);
  const { loaded, chosen } = state;
  const [refusal, setRefusal] = useState<{ agentId: string; failure: Exclude<AgentAddFailure, string> } | null>(null);
  const [warnings, setWarnings] = useState<Record<string, Missing>>({});
  const [previewing, setPreviewing] = useState<string | null>(null);
  // #959: the members the Owners were already asked for, per agent, so asking again sends only for the others.
  const [asked, setAsked] = useState<ReadonlySet<string>>(new Set());
  const [asking, setAsking] = useState<string | null>(null);
  const needle = query.trim().toLowerCase();
  const offered = (loaded ?? []).filter((agent) => !props.agentsInRoom.includes(agent.id));
  const shown = offered.filter((agent) => matches(needle, agent.name, agent.description));
  // The catalog as read, which keeps the refused agent.
  const refused = loaded?.find((agent) => agent.id === refusal?.agentId)?.name;

  async function add(agentId: string) {
    const failure = await props.onAddAgent(agentId);
    if (failure === null) return true;
    if (typeof failure === "string") state.setError(failure);
    else {
      // Nothing to try again until they get access or leave the Room, as a refused Collection.
      setRefusal({ agentId, failure });
      state.setChosen((current) => current.filter((each) => each !== agentId));
    }
    return false;
  }

  /** Choosing an agent that brings Collections waits for who in the Room would keep it out (#945). */
  async function choose(agent: AgentResponse) {
    const brings = agent.collections.length + agent.hiddenCollectionCount > 0;
    if (state.chosen.includes(agent.id) || !brings) {
      state.toggle(agent.id);
      return;
    }
    setPreviewing(agent.id);
    const missing = await props.onPreviewAgent(agent.id);
    setPreviewing(null);
    if (typeof missing === "string") state.setError(missing);
    else if (missing.length > 0) setWarnings((current) => ({ ...current, [agent.id]: missing }));
    else state.toggle(agent.id);
  }

  /** #959: asks the Owners for each member the warning names, one request each, stopping at the first that fails. */
  async function ask(agentId: string, missing: Missing) {
    setAsking(agentId);
    state.setError(null);
    for (const person of missing) {
      const key = askedKey(agentId, person.userId);
      if (asked.has(key)) continue;
      const failure = await props.onRequestAgentEntryAccess(agentId, person.userId);
      if (failure !== null) {
        state.setError(failure);
        break;
      }
      setAsked((current) => new Set(current).add(key));
    }
    setAsking(null);
  }
  const rest = (refusal?.failure.userIds.length ?? 0) - SHOWN;
  return (
    <StepFrame
      title={`Add agents to ${roomName}`}
      hint="An agent acts only when someone in the Room mentions it."
      search="Search agents"
      query={query}
      onQuery={props.onQuery}
      onBack={props.onBack}
      submitting={state.submitting}
      error={state.error}
      notice={
        refusal && (
          <div role="alert" className="flex flex-col gap-1 rounded-lg border border-border p-4">
            <p className="font-semibold">{`Can't add ${refused}`}</p>
            <p>{`These people can't read what ${refused} knows:`}</p>
            <ul>
              {refusal.failure.userIds.slice(0, SHOWN).map((userId) => (
                <li key={userId}>{props.memberName(userId)}</li>
              ))}
            </ul>
            {rest > 0 && <p>{`+${rest} more`}</p>}
            <p>
              {`They need access to ${listOf(
                namedAndHidden(
                  refusal.failure.collections.map((collection) => collection.name),
                  refusal.failure.hiddenCollectionCount,
                ),
              )}. Ask an Owner to give it to them, then add ${refused} again.`}
            </p>
          </div>
        )
      }
      listLabel={`Agents in ${props.workspaceName} workspace`}
      empty={
        loaded === null || shown.length > 0
          ? null
          : offered.length === 0
            ? "Every active agent of the workspace is already in this Room."
            : "No matching agents."
      }
      action={labelOf(chosen.length, "agent", "agents")}
      onAction={() => {
        setRefusal(null);
        void state.addAll(add);
      }}
      actionDisabled={chosen.length === 0}
    >
      {shown.map((agent) => (
        <li key={agent.id} className="flex flex-col gap-1">
          <label className="flex w-full cursor-pointer items-center gap-2 rounded-md hover:bg-muted has-focus-visible:ring-3 has-focus-visible:ring-ring/50">
            <input
              type="checkbox"
              checked={chosen.includes(agent.id)}
              onChange={() => void choose(agent)}
              disabled={state.submitting || previewing === agent.id}
              aria-label={agent.name}
              className="sr-only"
            />
            <MentionOption
              kind="agent"
              agentId={agent.id}
              state="default"
              name={agent.name}
              detail={bringsText(agent) ?? (agent.description || agent.model.name)}
            />
            <span className="mr-2 flex size-5 shrink-0 items-center justify-center text-primary" aria-hidden>
              {chosen.includes(agent.id) && <Check className="size-5" />}
            </span>
          </label>
          <EntryWarning
            agentId={agent.id}
            name={agent.name}
            missing={warnings[agent.id]}
            asked={asked}
            asking={asking === agent.id}
            onAsk={(missing) => void ask(agent.id, missing)}
          />
        </li>
      ))}
    </StepFrame>
  );
}

/**
 * design/242-room-collections: the Collections the admin may link and the Room does not use yet. #301: linking one that
 * active members cannot read is refused; the step names the first five, counts the rest and says what to do.
 */
function CollectionsStep(props: Props) {
  const { roomName, query } = props;
  const state = useStep(props.loadCollections, props.onBack, props.collectionsInRoom);
  const { loaded, chosen } = state;
  // ADR-0030: each chosen Collection keeps the `eventId` of its attempt while it is tried again; unchecked or linked,
  // it leaves with it, so choosing it again is a new attempt.
  const eventIds = useRef(new Map<string, string>());
  const [refusal, setRefusal] = useState<{ name: string; userIds: string[] } | null>(null);
  const inRoom = new Set(props.collectionsInRoom);
  for (const id of eventIds.current.keys()) if (!chosen.includes(id)) eventIds.current.delete(id);

  const needle = query.trim().toLowerCase();
  const offered = (loaded ?? []).filter((collection) => !inRoom.has(collection.id));
  const shown = offered
    .filter((collection) => matches(needle, collection.name))
    .sort((a, b) => a.name.localeCompare(b.name));

  async function add(id: string) {
    let eventId = eventIds.current.get(id);
    if (eventId === undefined) {
      eventId = crypto.randomUUID();
      eventIds.current.set(id, eventId);
    }
    const failure = await props.onAddCollection(id, eventId);
    if (failure === null) return true;
    if (typeof failure === "string") state.setError(failure);
    else {
      // Nothing to try again until they get access or leave the Room (design decision 4).
      const name = offered.find((collection) => collection.id === id)?.name ?? "the Collection";
      setRefusal({ name, userIds: failure.withoutAccess });
      state.setChosen((current) => current.filter((each) => each !== id));
    }
    return false;
  }

  const rest = (refusal?.userIds.length ?? 0) - SHOWN;
  return (
    <StepFrame
      title={`Add Collections to ${roomName}`}
      hint="Every active member must have access. Suspended members do not count when adding a Collection."
      search="Search Collections"
      query={query}
      onQuery={props.onQuery}
      onBack={props.onBack}
      submitting={state.submitting}
      error={state.error}
      notice={
        refusal && (
          <div role="alert" className="flex flex-col gap-1 rounded-lg border border-border p-4">
            <p className="font-semibold">{`Can't add ${refusal.name}`}</p>
            <p>These people need access:</p>
            <ul>
              {refusal.userIds.slice(0, SHOWN).map((userId) => (
                <li key={userId}>{props.memberName(userId)}</li>
              ))}
            </ul>
            {rest > 0 && <p>{`+${rest} more`}</p>}
            <p>{`Ask an Owner to give them access in Library → Collections, then add ${refusal.name} again.`}</p>
          </div>
        )
      }
      listLabel={`Collections in ${props.workspaceName} workspace`}
      empty={
        loaded === null || shown.length > 0
          ? null
          : offered.length === 0
            ? "No Collections available to add. An Owner gives access in Library → Collections."
            : "No matching Collections."
      }
      action={labelOf(chosen.length, "Collection", "Collections")}
      onAction={() => {
        setRefusal(null);
        void state.addAll(add);
      }}
      actionDisabled={chosen.length === 0}
    >
      {shown.map((collection) => (
        <li key={collection.id}>
          <CollectionOption
            name={collection.name}
            meta={metaOf(collection)}
            state={chosen.includes(collection.id) ? "checked" : "unchecked"}
            onToggle={() => state.toggle(collection.id)}
            disabled={state.submitting}
          />
        </li>
      ))}
    </StepFrame>
  );
}
