import {
  GroupNameBody,
  type GroupRemovalImpactResponse,
  type GroupResponse,
  type MemberResponse,
} from "@agora/contracts";
import { Pencil, Plus, Trash2, Users } from "lucide-react";
import { useCallback, useState } from "react";
import { Button } from "@/components/ui/button";
import { DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { useAttempt } from "@/hooks/use-attempt.ts";
import { useReadRetry } from "@/hooks/use-read-retry.ts";
import {
  type ApiClient,
  type ApiFailure,
  addGroupMember,
  createGroup,
  fetchGroupRemovalImpact,
  fetchGroups,
  removeGroup,
  removeGroupMember,
  renameGroup,
} from "@/lib/api.ts";
import { listOf } from "@/lib/collections.ts";
import { ConfirmDialog } from "./confirm-dialog.tsx";
import { FormDialog } from "./form-dialog.tsx";
import { LoadError } from "./load-error.tsx";
import { MenuItem } from "./menu-item.tsx";
import { PersonOption } from "./person-option.tsx";
import { RoomNameDialog } from "./room-name-dialog.tsx";
import { RowMenu } from "./row-menu.tsx";

type Props = {
  client: ApiClient;
  /** The people of the workspace, who can be put in a group. */
  people: MemberResponse[];
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
  /** #1115: a change of the groups is done; who is in them can change who creates agents, which People shows. */
  onChanged: () => void;
};

/** A change as the API answers it: done, refused with the message to show, or failed. */
type Change = { ok: true } | { ok: false; failure: "refused"; message: string } | { ok: false; failure: ApiFailure };

type Open = { kind: "create" } | { kind: "rename" | "people" | "remove"; group: GroupResponse } | null;

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

// The contract's limit, so the field and the API never disagree.
const NAME_LENGTH = 80;

function groupNameProblem(name: string) {
  const checked = GroupNameBody.safeParse({ name });
  if (checked.success) return null;
  // Stryker disable next-line OptionalChaining: a failed parse always has an issue, so the first one is never missing.
  // Stryker disable next-line StringLiteral: the same; this default is only for the type, and no parse reaches it.
  return checked.error.issues[0]?.message ?? "Check the name.";
}

const GROUP_NAME_FIELD = {
  label: "Name",
  placeholder: "e.g. Sales",
  maxLength: NAME_LENGTH,
  check: groupNameProblem,
};

const membersLine = (group: GroupResponse) =>
  group.members.length === 0
    ? "No people yet"
    : `${count(group.members.length, "person", "people")} · ${listOf(group.members.map((person) => person.name))}`;

/**
 * #961 (ADR-0105): Manage → People → Groups. Owners and Managers create, rename and remove the groups of the workspace
 * and choose who is in each; access to Collections is given to a group on the Collection's Access tab.
 */
export function WorkspaceGroups({ client, people, failureText, onSignedOut, onChanged }: Props) {
  const [groups, setGroups] = useState<GroupResponse[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<Open>(null);

  /** The message of a failure to show, or `null` when the session ended and the page goes. */
  function messageOf(failure: ApiFailure) {
    if (failure !== "unauthenticated") return failureText(failure);
    onSignedOut();
    return null;
  }

  const reading = useReadRetry(
    // Stryker disable next-line ArrayDeclaration: the client is the page's for its whole life, so the groups are read once either way.
    useCallback((signal: AbortSignal) => fetchGroups(client, signal), [client]),
    // The error shows only while there are no groups, so a later reading needs no reset of it.
    (result) => (result.ok ? setGroups(result.value.groups) : setError(messageOf(result.failure))),
  );

  /** `null` once the change is done and the groups are read again; otherwise the message to show. */
  async function settle(result: Change): Promise<string | null> {
    if (result.ok) {
      onChanged();
      await reading.retry();
      return null;
    }
    return result.failure === "refused" ? result.message : messageOf(result.failure);
  }

  async function savePeople(group: GroupResponse, add: string[], remove: string[]) {
    // One at a time; both are idempotent, so trying again after a failure sends the rest without harm.
    for (const userId of add) {
      const result = await addGroupMember(client, group.id, userId);
      if (!result.ok) return settle(result);
    }
    for (const userId of remove) {
      const result = await removeGroupMember(client, group.id, userId);
      if (!result.ok) return settle(result);
    }
    return settle({ ok: true });
  }

  const close = () => setOpen(null);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col items-start gap-3 sm:flex-row sm:items-center sm:gap-4">
        <p className="flex-1 text-sm leading-normal text-muted-foreground">
          Give a group access to a Collection, on the Collection's Access tab. Whoever is in the group reads it.
        </p>
        <Button onClick={() => setOpen({ kind: "create" })}>
          <Plus aria-hidden />
          New group
        </Button>
      </div>
      {groups === null ? (
        error !== null ? (
          <LoadError message={error} pending={reading.pending} onRetry={reading.retry} />
        ) : (
          <Skeleton role="status" aria-label="Loading groups" className="h-16" />
        )
      ) : groups.length === 0 ? (
        <p className="text-center text-13 leading-normal text-muted-foreground">
          No groups yet. Create one to give several people access to a Collection at once.
        </p>
      ) : (
        <ul aria-label="Groups" className="flex flex-col rounded-xl border border-border p-1">
          {groups.map((group) => (
            <GroupRow key={group.id} group={group} onOpen={(kind) => setOpen({ kind, group })} />
          ))}
        </ul>
      )}
      <RoomNameDialog
        open={open?.kind === "create"}
        onClose={close}
        title="New group"
        description="Name the group. You choose who is in it next."
        submitLabel="Create group"
        submittingText="Creating group…"
        initialName=""
        field={GROUP_NAME_FIELD}
        onSubmit={async (name) => settle(await createGroup(client, name))}
      />
      {open?.kind === "rename" && (
        <RoomNameDialog
          open
          onClose={close}
          title={`Rename ${open.group.name}`}
          description="The new name shows wherever the group has access."
          submitLabel="Rename"
          submittingText="Renaming…"
          initialName={open.group.name}
          field={GROUP_NAME_FIELD}
          onSubmit={async (name) => settle(await renameGroup(client, open.group.id, name))}
        />
      )}
      {open?.kind === "people" && (
        <GroupPeopleDialog
          group={open.group}
          people={people}
          onClose={close}
          onSave={(add, remove) => savePeople(open.group, add, remove)}
        />
      )}
      {open?.kind === "remove" && (
        <RemoveGroupDialog
          client={client}
          group={open.group}
          messageOf={messageOf}
          onClose={close}
          onRemove={async () => settle(await removeGroup(client, open.group.id))}
        />
      )}
    </div>
  );
}

function GroupRow({ group, onOpen }: { group: GroupResponse; onOpen: (kind: "rename" | "people" | "remove") => void }) {
  const [menuOpen, setMenuOpen] = useState(false);
  return (
    <li aria-label={group.name} className="flex min-h-15 items-center gap-3 rounded-md px-3 py-2">
      <span aria-hidden className="flex size-8 shrink-0 items-center justify-center rounded-full bg-secondary">
        <Users className="size-4 text-muted-foreground" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-sm leading-normal">{group.name}</span>
        <span className="truncate text-13 leading-5 text-muted-foreground">{membersLine(group)}</span>
      </span>
      <RowMenu label={group.name} open={menuOpen} onOpenChange={setMenuOpen} busy={false} contentClassName="w-56">
        <MenuItem icon={Users} label="Manage people" onSelect={() => onOpen("people")} />
        <MenuItem icon={Pencil} label="Rename" onSelect={() => onOpen("rename")} />
        <DropdownMenuSeparator />
        <MenuItem icon={Trash2} label="Remove group" destructive onSelect={() => onOpen("remove")} />
      </RowMenu>
    </li>
  );
}

function GroupPeopleDialog({
  group,
  people,
  onClose,
  onSave,
}: {
  group: GroupResponse;
  people: MemberResponse[];
  onClose: () => void;
  /** Resolves with the message to show when not every change was made, or `null`. */
  onSave: (add: string[], remove: string[]) => Promise<string | null>;
}) {
  const current = group.members.map((person) => person.id);
  const [chosen, setChosen] = useState(current);
  const add = chosen.filter((userId) => !current.includes(userId));
  const remove = current.filter((userId) => !chosen.includes(userId));
  const changed = add.length + remove.length > 0;

  const toggle = (userId: string) =>
    setChosen((now) => (now.includes(userId) ? now.filter((id) => id !== userId) : [...now, userId]));

  const attempt = useAttempt(() => onSave(add, remove), onClose);

  return (
    <FormDialog
      open
      onClose={onClose}
      title={`People in ${group.name}`}
      description={`Whoever is in ${group.name} reads the Collections it has access to, and stops when taken out.`}
      submitLabel="Save"
      submittingText="Saving…"
      onSubmit={attempt.run}
      submitting={attempt.submitting}
      submitDisabled={!changed}
      dirty={changed}
      submitError={attempt.error}
      size="medium"
    >
      <div className="flex max-h-[min(--spacing(93),45vh)] flex-col overflow-y-auto rounded-lg border border-border p-1">
        {people.map((person) => (
          <PersonOption
            key={person.userId}
            name={person.name}
            email={person.email}
            photo={{ userId: person.userId, version: person.photoVersion }}
            // Stryker disable next-line StringLiteral: PersonOption reads any state but checked and has-access as unchecked.
            state={chosen.includes(person.userId) ? "checked" : "unchecked"}
            onToggle={() => toggle(person.userId)}
            disabled={attempt.submitting}
          />
        ))}
      </div>
    </FormDialog>
  );
}

type Impact = GroupRemovalImpactResponse;

function impactSummary(impact: Impact) {
  if (impact.people.length === 0) return "No one would lose access to a Collection.";
  const rooms = impact.roomCount === 0 ? "" : `, and be suspended in ${count(impact.roomCount, "Room", "Rooms")}`;
  return `${count(impact.people.length, "person", "people")} would lose access${rooms}.`;
}

function personImpact(entry: Impact["people"][number]) {
  const collections = listOf(entry.collections.map((collection) => collection.name));
  return entry.roomCount === 0
    ? `Loses ${collections}`
    : `Loses ${collections} · Suspended in ${count(entry.roomCount, "Room", "Rooms")}`;
}

function RemoveGroupDialog({
  client,
  group,
  messageOf,
  onClose,
  onRemove,
}: {
  client: ApiClient;
  group: GroupResponse;
  messageOf: (failure: ApiFailure) => string | null;
  onClose: () => void;
  onRemove: () => Promise<string | null>;
}) {
  const [impact, setImpact] = useState<Impact | null>(null);
  const [impactError, setImpactError] = useState<string | null>(null);
  const reading = useReadRetry(
    // Stryker disable next-line ArrayDeclaration: the dialog is opened for one group and closed after, so it reads once either way.
    useCallback((signal: AbortSignal) => fetchGroupRemovalImpact(client, group.id, signal), [client, group.id]),
    // The error shows only while there is no impact, so a later reading needs no reset of it.
    (result) => (result.ok ? setImpact(result.value) : setImpactError(messageOf(result.failure))),
  );
  const attempt = useAttempt(onRemove, onClose);

  return (
    <ConfirmDialog
      open
      onClose={onClose}
      title={`Remove ${group.name}?`}
      description="The access the group gives to Collections ends. Access given to a person directly stays."
      confirmLabel="Remove group"
      submittingLabel="Removing…"
      submittingText={`Removing ${group.name}…`}
      onConfirm={attempt.run}
      submitting={attempt.submitting}
      submitError={attempt.error}
      confirmDisabled={impact === null}
    >
      {impact === null ? (
        impactError !== null ? (
          <LoadError message={impactError} pending={reading.pending} onRetry={reading.retry} />
        ) : (
          <Skeleton role="status" aria-label="Loading who loses access" className="h-16" />
        )
      ) : (
        <div className="flex min-h-0 flex-col gap-2">
          <p className="text-13 leading-normal">{impactSummary(impact)}</p>
          {impact.people.length > 0 && (
            <ul
              aria-label="Who loses access"
              className="flex max-h-[min(--spacing(60),35vh)] flex-col overflow-y-auto rounded-lg border border-border p-1"
            >
              {impact.people.map((entry) => (
                <li key={entry.person.id} aria-label={entry.person.name} className="flex flex-col px-2 py-1.5">
                  <span className="truncate text-sm leading-normal">{entry.person.name}</span>
                  <span className="text-13 leading-5 wrap-anywhere text-muted-foreground">{personImpact(entry)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </ConfirmDialog>
  );
}
