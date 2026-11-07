import type { CollectionGroupsResponse } from "@agora/contracts";
import { Users } from "lucide-react";
import { useCallback, useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Skeleton } from "@/components/ui/skeleton";
import { useReadRetry } from "@/hooks/use-read-retry.ts";
import {
  type ApiClient,
  type ApiFailure,
  fetchCollectionGroups,
  revokeCollectionGroup,
  setCollectionGroupRole,
} from "@/lib/api.ts";
import { dayOf } from "@/lib/collections.ts";
import { AccessRow } from "./access-row.tsx";
import { collectionRole } from "./collection-presentation.ts";
import { ConfirmDialog } from "./confirm-dialog.tsx";
import { FormDialog } from "./form-dialog.tsx";
import { LoadError } from "./load-error.tsx";
import { Notice } from "./notice.tsx";

type Props = {
  client: ApiClient;
  collectionId: string;
  collectionName: string;
  /** The message of a failure to show, or `null` when the session ended and the page goes. */
  messageOf: (failure: ApiFailure) => string | null;
};

type Grant = CollectionGroupsResponse["grants"][number];
type Role = "reader" | "maintainer";
type Change = Awaited<ReturnType<typeof setCollectionGroupRole>>;

const people = (n: number) => `${n} ${n === 1 ? "person" : "people"}`;

/**
 * #961 (ADR-0105): the groups with access to a Collection, on its Access tab, for its Owners and maintainers. Whoever
 * is in a group reads the Collection, or also maintains it, as the group's role says.
 */
export function CollectionGroups({ client, collectionId, collectionName, messageOf }: Props) {
  const [data, setData] = useState<CollectionGroupsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [changeError, setChangeError] = useState<string | null>(null);
  const [giving, setGiving] = useState(false);
  const [revoking, setRevoking] = useState<Grant | null>(null);
  const [busy, setBusy] = useState(false);
  const [revokeError, setRevokeError] = useState<string | null>(null);

  const reading = useReadRetry(
    useCallback((signal: AbortSignal) => fetchCollectionGroups(client, collectionId, signal), [client, collectionId]),
    (result) => {
      if (result.ok) {
        setData(result.value);
        setError(null);
      } else setError(messageOf(result.failure));
    },
  );

  /** `null` once the change is done and the groups are read again; otherwise the message to show. */
  async function settle(result: Change): Promise<string | null> {
    if (result.ok) {
      await reading.retry();
      return null;
    }
    return result.failure === "refused" ? result.message : messageOf(result.failure);
  }

  async function changeRole(grant: Grant, role: Role) {
    setBusy(true);
    setChangeError(await settle(await setCollectionGroupRole(client, collectionId, grant.group.id, role)));
    setBusy(false);
  }

  async function revoke(grant: Grant) {
    setBusy(true);
    setRevokeError(null);
    const failure = await settle(await revokeCollectionGroup(client, collectionId, grant.group.id));
    setBusy(false);
    if (failure === null) setRevoking(null);
    else setRevokeError(failure);
  }

  return (
    <section aria-labelledby="collection-groups" className="flex flex-col gap-3">
      <div className="flex flex-col items-start gap-3 sm:flex-row sm:items-center sm:gap-4">
        <h2 id="collection-groups" className="flex-1 text-sm leading-normal font-semibold">
          Groups
        </h2>
        <Button variant="outline" onClick={() => setGiving(true)} disabled={data === null || data.groups.length === 0}>
          <Users aria-hidden />
          Give a group access
        </Button>
      </div>
      {changeError !== null && <Notice>{changeError}</Notice>}
      {data === null ? (
        error !== null ? (
          <LoadError message={error} pending={reading.pending} onRetry={reading.retry} />
        ) : (
          <Skeleton role="status" aria-label="Loading groups" className="h-16" />
        )
      ) : data.grants.length === 0 ? (
        <p className="text-13 leading-normal text-muted-foreground">
          {data.groups.length === 0
            ? "No groups yet. Owners and Managers create them in Manage → People → Groups."
            : "No group has access yet."}
        </p>
      ) : (
        <ul aria-label="Groups with access" className="@container flex flex-col rounded-xl border border-border p-1">
          {data.grants.map((grant) => (
            <AccessRow
              key={grant.group.id}
              kind="person"
              name={grant.group.name}
              email={people(grant.group.memberCount)}
              detail={`Given by ${grant.grantedBy.name ?? "a former member"} on ${dayOf(grant.grantedAt)}`}
              accessRole={grant.role}
              onRoleChange={(role) => void changeRole(grant, role)}
              busy={busy}
              onRemove={() => {
                setRevokeError(null);
                setRevoking(grant);
              }}
            />
          ))}
        </ul>
      )}
      {giving && data !== null && (
        <GiveGroupAccessDialog
          collectionName={collectionName}
          groups={data.groups}
          onClose={() => setGiving(false)}
          onGive={async (groupId, role) => settle(await setCollectionGroupRole(client, collectionId, groupId, role))}
        />
      )}
      {revoking !== null && (
        <ConfirmDialog
          open
          onClose={() => setRevoking(null)}
          title={`Remove ${revoking.group.name}'s access?`}
          description={`Whoever is in ${revoking.group.name} can't use ${collectionName} through the group anymore. Access given to a person directly stays.`}
          confirmLabel="Remove access"
          submittingLabel="Removing…"
          submittingText="Removing access…"
          onConfirm={() => void revoke(revoking)}
          submitting={busy}
          submitError={revokeError}
        />
      )}
    </section>
  );
}

function GiveGroupAccessDialog({
  collectionName,
  groups,
  onClose,
  onGive,
}: {
  collectionName: string;
  groups: CollectionGroupsResponse["groups"];
  onClose: () => void;
  /** Resolves with the message to show when the access was not given, or `null`. */
  onGive: (groupId: string, role: Role) => Promise<string | null>;
}) {
  // Stryker disable next-line OptionalChaining: the dialog opens only with a group to choose.
  // Stryker disable next-line StringLiteral: the dialog opens only with a group to choose.
  const [groupId, setGroupId] = useState(groups[0]?.id ?? "");
  const [role, setRole] = useState<Role>("reader");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  async function submit() {
    setSubmitting(true);
    setSubmitError(null);
    const failure = await onGive(groupId, role);
    setSubmitting(false);
    if (failure === null) onClose();
    else setSubmitError(failure);
  }

  return (
    <FormDialog
      open
      onClose={onClose}
      title={`Give a group access to ${collectionName}`}
      description={`Whoever is in the group can use ${collectionName} and link it to the Rooms they admin.`}
      submitLabel="Give access"
      submittingText="Giving access…"
      onSubmit={() => void submit()}
      submitting={submitting}
      submitError={submitError}
    >
      <div className="flex flex-col gap-4">
        <Field>
          <FieldLabel htmlFor="collection-group">Group</FieldLabel>
          <select
            id="collection-group"
            value={groupId}
            onChange={(event) => setGroupId(event.target.value)}
            disabled={submitting}
            className="h-10 rounded-md border border-input bg-background px-3 text-sm"
          >
            {groups.map((group) => (
              <option key={group.id} value={group.id}>
                {`${group.name} · ${people(group.memberCount)}`}
              </option>
            ))}
          </select>
        </Field>
        <Field>
          <FieldLabel htmlFor="collection-group-role">Access role</FieldLabel>
          <select
            id="collection-group-role"
            value={role}
            onChange={(event) => setRole(collectionRole(event.target.value))}
            disabled={submitting}
            className="h-10 rounded-md border border-input bg-background px-3 text-sm"
          >
            <option value="reader">Reader</option>
            <option value="maintainer">Maintainer</option>
          </select>
          <p className="text-13 text-muted-foreground">
            Maintainers can edit the name and description and manage access to this Collection.
          </p>
        </Field>
      </div>
    </FormDialog>
  );
}
