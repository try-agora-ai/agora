import type {
  CollectionGrantListResponse,
  CollectionResponse,
  CollectionRoomsResponse,
  DataSourceListResponse,
  MemberResponse,
} from "@agora/contracts";
import { ChevronLeft, Layers, Pencil, Trash2, UserPlus } from "lucide-react";
import { type ReactNode, useCallback, useState } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useReadRetry } from "@/hooks/use-read-retry.ts";
import { useReadSignal } from "@/hooks/use-read-signal.ts";
import {
  type ApiClient,
  type ApiFailure,
  fetchCollection,
  fetchCollectionPeople,
  fetchCollectionRooms,
  fetchDataSources,
  fetchGrants,
  fetchMembers,
  grantAccess,
  removeCollection,
  revokeAccess,
  setCollectionGrantRole,
} from "@/lib/api.ts";
import { dayOf, itemPath, originOf } from "@/lib/collections.ts";
import { AccessRow } from "./access-row.tsx";
import { ConfirmDialog } from "./confirm-dialog.tsx";
import { GiveAccessDialog } from "./give-access-dialog.tsx";
import { LibraryNotFound } from "./library-not-found.tsx";
import { LoadError } from "./load-error.tsx";
import { Notice } from "./notice.tsx";
import { collectionOutcomeOf, RemoveDialog } from "./remove-dialog.tsx";
import { RoomsUsedBy, roomCount } from "./rooms-used-by.tsx";
import { itemIcon, SelectedItem } from "./selected-item.tsx";

type Props = {
  client: ApiClient;
  collectionId: string;
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
  /** Back to Library → Collections. */
  onBack: () => void;
  onEdit: () => void;
  onRemoved: () => void;
  /** #429: opens a Room of Used by. */
  onOpenRoom: (roomId: string) => void;
  /** The connection band, under the header (#121). */
  banner?: ReactNode;
};

type Grant = CollectionGrantListResponse["grants"][number];

type State =
  | { kind: "loading" }
  | { kind: "not-found" }
  | { kind: "failed"; message: string }
  | { kind: "loaded"; collection: CollectionResponse };

/** Who no longer has a name: they left the workspace after the access was given. */
const nameOf = (person: Grant["person"]) => person.name ?? "Former member";

/**
 * The page of a Collection (#258), as `access.pen` draws it (design/241-library-collections). An Owner sees who has
 * access, in the Access tab, and what it picks, in Content, with Edit, Remove and Give access; a member sees only what
 * it picks. A Collection the person cannot see reads "Page not found", as one that does not exist.
 */
export function CollectionPage({
  client,
  collectionId,
  failureText,
  onSignedOut,
  onBack,
  onEdit,
  onRemoved,
  onOpenRoom,
  banner,
}: Props) {
  const readSignal = useReadSignal(client, collectionId);
  const [state, setState] = useState<State>({ kind: "loading" });
  const [dataSources, setDataSources] = useState<DataSourceListResponse["dataSources"] | null>(null);
  const [members, setMembers] = useState<MemberResponse[] | null>(null);
  const [grants, setGrants] = useState<Grant[] | null>(null);
  const [grantsError, setGrantsError] = useState<string | null>(null);
  const [giving, setGiving] = useState(false);
  const [revoking, setRevoking] = useState<Grant | null>(null);
  const [revokeBusy, setRevokeBusy] = useState(false);
  const [revokeError, setRevokeError] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const [rooms, setRooms] = useState<CollectionRoomsResponse | null>(null);
  const [roomsError, setRoomsError] = useState<string | null>(null);

  /** The message of a failure to show, or `null` when the session ended and the page goes. */
  const messageOf = useCallback(
    (failure: ApiFailure) => {
      if (failure !== "unauthenticated") return failureText(failure);
      onSignedOut();
      return null;
    },
    [failureText, onSignedOut],
  );

  const grantsReading = useReadRetry(
    useCallback((signal: AbortSignal) => fetchGrants(client, collectionId, signal), [client, collectionId]),
    (result) => {
      if (result.ok) {
        setGrants(result.value.grants);
        setGrantsError(null);
      } else setGrantsError(messageOf(result.failure));
    },
    false,
    () => {
      setGrants(null);
      setGrantsError(null);
    },
  );
  const loadGrants = grantsReading.load;

  // #429: Used by, read for whoever sees the Collection; a failure stays in its tab.
  const roomsReading = useReadRetry(
    useCallback((signal: AbortSignal) => fetchCollectionRooms(client, collectionId, signal), [client, collectionId]),
    (result) => {
      if (result.ok) {
        setRooms(result.value);
        setRoomsError(null);
      } else setRoomsError(messageOf(result.failure));
    },
  );

  const reading = useReadRetry(
    useCallback((signal: AbortSignal) => fetchCollection(client, collectionId, signal), [client, collectionId]),
    (result, current) => {
      if (result.ok) {
        setState({ kind: "loaded", collection: result.value });
        // Only an Owner manages: these auxiliary readings belong to their loaded Collection.
        if (!result.value.canManage) return;
        if (result.value.canManageContent !== false)
          void fetchDataSources(client, readSignal()).then((sources) => {
            if (current() && sources.ok) setDataSources(sources.value.dataSources);
          });
        if (result.value.canManageContent === false)
          void fetchCollectionPeople(client, collectionId, readSignal()).then((people) => {
            if (current() && people.ok) setMembers(people.value.people);
            else if (current() && !people.ok) setGrantsError(messageOf(people.failure));
          });
        else
          void fetchMembers(client, readSignal()).then((people) => {
            if (current() && people.ok) setMembers(people.value.members);
          });
        void loadGrants();
      } else if (result.failure === "not_found") setState({ kind: "not-found" });
      else {
        const message = messageOf(result.failure);
        if (message !== null) setState({ kind: "failed", message });
      }
    },
    true,
    () => {
      setState({ kind: "loading" });
    },
  );

  async function give(userId: string, role: "reader" | "maintainer" = "reader"): Promise<string | null> {
    const result =
      role === "reader"
        ? await grantAccess(client, collectionId, userId)
        : await setCollectionGrantRole(client, collectionId, userId, role);
    if (result.ok) {
      await reading.retry();
      return null;
    }
    return result.failure === "refused" ? result.message : messageOf(result.failure);
  }

  async function changeRole(grant: Grant, role: "reader" | "maintainer") {
    const result = await setCollectionGrantRole(client, collectionId, grant.person.id, role);
    if (result.ok) {
      await reading.retry();
    } else setGrantsError(result.failure === "refused" ? result.message : messageOf(result.failure));
  }

  async function revoke(grant: Grant) {
    setRevokeBusy(true);
    setRevokeError(null);
    const result = await revokeAccess(client, collectionId, grant.person.id);
    setRevokeBusy(false);
    if (result.ok) {
      setRevoking(null);
      await reading.retry();
      return;
    }
    setRevokeError(result.failure === "refused" ? result.message : messageOf(result.failure));
  }

  async function remove() {
    const outcome = collectionOutcomeOf(await removeCollection(client, collectionId), failureText);
    if (outcome === null) onSignedOut();
    else if (outcome.kind === "removed") onRemoved();
    return outcome ?? { kind: "removed" as const };
  }

  const back = (
    <Button
      variant="ghost"
      size="sm"
      className="w-fit gap-1 px-1 text-13 text-muted-foreground max-md:ml-6"
      onClick={onBack}
    >
      <ChevronLeft aria-hidden />
      Collections
    </Button>
  );

  if (state.kind === "not-found") {
    return <LibraryNotFound destination="Collections" onBack={onBack} />;
  }

  const collection = state.kind === "loaded" ? state.collection : null;
  const revokeKind = collection?.audience === "open" ? "role" : "access";
  const owners = (members ?? []).filter((person) => person.role === "owner");
  // A member made Owner keeps the grant they had; as an Owner they already have access, so the grant is not shown.
  const given = (grants ?? []).filter((grant) => !owners.some((owner) => owner.userId === grant.person.id));
  const emailOf = (userId: string) => members?.find((person) => person.userId === userId)?.email ?? "";
  const usedBy = roomCount(rooms);
  const content = collection && (
    <ul aria-label="Content" className="flex flex-col rounded-xl border border-border p-1">
      {collection.items.map((item) => (
        <SelectedItem
          key={`${item.dataSourceId}:${item.nodeId ?? ""}`}
          icon={itemIcon(item.nodeKind, dataSources?.find((source) => source.id === item.dataSourceId)?.kind)}
          name={item.title}
          path={itemPath(item, dataSources)}
        />
      ))}
    </ul>
  );

  return (
    <div className="flex h-svh flex-col gap-5 overflow-y-auto px-7 pt-4 pb-5">
      {back}
      {banner}
      {state.kind === "loading" && <Skeleton className="h-13" />}
      {state.kind === "failed" && (
        <LoadError message={state.message} pending={reading.pending} onRetry={reading.retry} />
      )}
      {collection !== null && (
        <>
          <header className="flex flex-wrap items-center gap-4 sm:flex-nowrap">
            <span aria-hidden className="flex size-10 shrink-0 items-center justify-center rounded-md bg-muted">
              <Layers className="size-5 text-muted-foreground" />
            </span>
            <div className="flex min-w-0 flex-1 basis-3/4 flex-col gap-0.5 sm:basis-auto">
              <h1 className="min-w-0 text-lg leading-normal font-semibold wrap-anywhere sm:truncate">
                {collection.name}
              </h1>
              <p className="text-13 leading-normal wrap-anywhere text-muted-foreground sm:truncate">
                {originOf(collection.items, dataSources)}
              </p>
            </div>
            {collection.canManage && (
              <>
                <Button variant="outline" onClick={onEdit}>
                  <Pencil aria-hidden />
                  Edit
                </Button>
                {(collection.canManageContent ?? collection.canManage) && (
                  <Button variant="outline" onClick={() => setRemoving(true)}>
                    <Trash2 aria-hidden />
                    Remove
                  </Button>
                )}
              </>
            )}
          </header>
          {collection.description && (
            <p className="max-w-180 text-sm leading-normal whitespace-pre-wrap text-muted-foreground">
              {collection.description}
            </p>
          )}
          {collection.audience && (
            <p className="text-13 text-muted-foreground">
              {collection.audience === "open" ? "Open to everyone" : "Restricted"}
            </p>
          )}
          {collection.maintainers && collection.maintainers.length > 0 && (
            <p className="text-13 text-muted-foreground">
              Maintained by {collection.maintainers.map((person) => person.name).join(", ")}
            </p>
          )}
          <Tabs defaultValue={collection.canManage ? "access" : "content"} className="gap-5">
            <TabsList className="w-fit">
              {collection.canManage && (
                <TabsTrigger className="text-muted-foreground" value="access">
                  {collection.audience === "open" ? "Access" : `Access · ${owners.length + given.length}`}
                </TabsTrigger>
              )}
              <TabsTrigger
                className="text-muted-foreground"
                value="content"
              >{`Content · ${collection.items.length}`}</TabsTrigger>
              <TabsTrigger className="text-muted-foreground" value="used-by">
                {usedBy === null ? "Used by" : `Used by · ${usedBy}`}
              </TabsTrigger>
            </TabsList>
            {collection.canManage && (
              <TabsContent value="access" className="flex flex-col gap-4">
                <div className="flex items-center gap-4">
                  <p className="flex-1 text-sm leading-normal text-muted-foreground">
                    {collection.audience === "open"
                      ? "Everyone in this workspace can read this Collection, including people who join later. Maintainers manage its name, description and access."
                      : `People with access can use ${collection.name} and link it to the Rooms they admin. Owners always have access.`}
                  </p>
                  <Button onClick={() => setGiving(true)} disabled={members === null || grants === null}>
                    <UserPlus aria-hidden />
                    Give access
                  </Button>
                </div>
                {grantsError !== null ? (
                  <div className="flex flex-col items-start gap-2">
                    <Notice>{grantsError}</Notice>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={grantsReading.pending}
                      onClick={() => void grantsReading.retry()}
                    >
                      Try again
                    </Button>
                  </div>
                ) : members === null || grants === null ? (
                  <Skeleton className="h-16" />
                ) : (
                  <>
                    <ul
                      aria-label="People with access"
                      className="@container flex flex-col rounded-xl border border-border p-1"
                    >
                      {owners.map((owner) => (
                        <AccessRow key={owner.userId} kind="owner" name={owner.name} email={owner.email} />
                      ))}
                      {given.map((grant) => (
                        <AccessRow
                          key={grant.person.id}
                          kind="person"
                          role={grant.role}
                          onRoleChange={(role) => void changeRole(grant, role)}
                          name={nameOf(grant.person)}
                          email={emailOf(grant.person.id)}
                          detail={`Given by ${grant.grantedBy.name ?? "a former member"} on ${dayOf(grant.grantedAt)}`}
                          busy={revokeBusy && revoking?.person.id === grant.person.id}
                          onRemove={() => {
                            setRevokeError(null);
                            setRevoking(grant);
                          }}
                        />
                      ))}
                    </ul>
                    {given.length === 0 && collection.audience !== "open" && (
                      <p className="text-center text-13 leading-normal text-muted-foreground">
                        {`Only Owners have access to ${collection.name}. Give access to people of the workspace so they can use it in their Rooms.`}
                      </p>
                    )}
                  </>
                )}
              </TabsContent>
            )}
            <TabsContent value="content">{content}</TabsContent>
            <TabsContent value="used-by" className="flex flex-col gap-3">
              <RoomsUsedBy
                rooms={rooms}
                error={roomsError}
                pending={roomsReading.pending}
                onRetry={roomsReading.retry}
                label="Rooms with this Collection"
                empty={{ title: "Not in a Room yet", description: "A Room uses it once it is linked there." }}
                onOpenRoom={onOpenRoom}
              />
            </TabsContent>
          </Tabs>
          {members !== null && grants !== null && (
            <GiveAccessDialog
              open={giving}
              onClose={() => setGiving(false)}
              collectionName={collection.name}
              people={members}
              withAccess={grants.map((grant) => grant.person.id)}
              onGive={give}
            />
          )}
          <ConfirmDialog
            open={revoking !== null}
            onClose={() => setRevoking(null)}
            title={`Remove ${revoking ? nameOf(revoking.person) : ""}'s ${revokeKind}?`}
            description={
              revokeKind === "role"
                ? `${revoking ? nameOf(revoking.person) : ""}'s individual role in ${collection.name} will be removed. They can still read it and link it to Rooms because it is open to everyone in this workspace.`
                : `${revoking ? nameOf(revoking.person) : ""} can't use ${collection.name} or link it to Rooms anymore. You can give access again later.`
            }
            confirmLabel={`Remove ${revokeKind}`}
            submittingLabel="Removing…"
            submittingText={`Removing ${revokeKind}…`}
            onConfirm={() => revoking && void revoke(revoking)}
            submitting={revokeBusy}
            submitError={revokeError}
          />
          <RemoveDialog
            target="collection"
            name={removing ? collection.name : null}
            onClose={() => setRemoving(false)}
            onRemove={remove}
          />
        </>
      )}
    </div>
  );
}
