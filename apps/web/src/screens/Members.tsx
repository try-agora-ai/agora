import type { MeResponse } from "@agora/contracts";
import { UserPlus } from "lucide-react";
import { type CSSProperties, useState } from "react";
import { AppSidebar } from "@/components/agora/app-sidebar.tsx";
import { ConnectionBanner } from "@/components/agora/connection-banner.tsx";
import { InviteLinkDialog } from "@/components/agora/invite-link-dialog.tsx";
import { InvitePeopleDialog } from "@/components/agora/invite-people-dialog.tsx";
import { LibraryFilters } from "@/components/agora/library-filters.tsx";
import { LibraryHeading } from "@/components/agora/library-heading.tsx";
import { LibraryListContent } from "@/components/agora/library-list-content.tsx";
import { MembersConfirmation } from "@/components/agora/members-confirmation.tsx";
import { PendingInvites, PeopleList } from "@/components/agora/members-lists.tsx";
import { Notice } from "@/components/agora/notice.tsx";
import { Button } from "@/components/ui/button";
import { SidebarProvider } from "@/components/ui/sidebar";
import { useConnectionBanner } from "@/hooks/use-connection-banner.ts";
import type { ApiClient, ApiFailure } from "@/lib/api.ts";
import type { Realtime } from "@/lib/realtime.ts";
import { useMembers } from "@/lib/use-members.ts";

type Props = {
  client: ApiClient;
  /** Only for the connection band (#121): Manage follows no Room, so it shows the browser being offline. */
  realtime: Realtime;
  user: MeResponse["user"];
  workspace: NonNullable<MeResponse["workspace"]>;
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
  /** Resolves with the message to show when the session was not ended, or `null` when it was. */
  onSignOut: () => Promise<string | null>;
  onOpenWork: () => void;
  onOpenLibrary: () => void;
  /** Manage → All rooms (#21). */
  onOpenAllRooms: () => void;
  onOpenRuns: () => void;
  /** The person left the workspace or stopped being an Owner: who they are has to be read again. */
  onOwnAccessChanged: () => void;
};

// pen.dev: Navigation / AppSidebar is 272 px wide.
const SIDEBAR_WIDTH: CSSProperties & { "--sidebar-width": string } = { "--sidebar-width": "17rem" };

/**
 * pen.dev: Manage / Members (`members.pen`). The people of the workspace and the pending invites, with what an Owner
 * may do to each. Only Owners reach it (#123): the caller decides by the session's role, and the API refuses the rest.
 */
export function Members({
  client,
  realtime,
  user,
  workspace,
  failureText,
  onSignedOut,
  onSignOut,
  onOpenWork,
  onOpenLibrary,
  onOpenAllRooms,
  onOpenRuns,
  onOwnAccessChanged,
}: Props) {
  const list = useMembers({ client, user, workspace, failureText, onSignedOut, onOwnAccessChanged });
  const { members, error } = list;
  const connection = useConnectionBanner(realtime);
  const [inviting, setInviting] = useState(false);
  // #433: the search of a Library list, which only narrows what shows; who is the last Owner counts everyone.
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const matches = (...texts: string[]) => texts.some((text) => text.toLowerCase().includes(needle));
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);

  async function signOut() {
    setSigningOut(true);
    setSignOutError(await onSignOut());
    setSigningOut(false);
  }

  return (
    <SidebarProvider className="min-h-svh" style={SIDEBAR_WIDTH}>
      <AppSidebar
        area="manage"
        page="members"
        onOpenMembers={() => undefined}
        onOpenAllRooms={onOpenAllRooms}
        onOpenRuns={onOpenRuns}
        user={user}
        workspace={workspace}
        onOpenWork={onOpenWork}
        onOpenLibrary={onOpenLibrary}
        onOpenManage={() => undefined}
        onSignOut={signOut}
        signingOut={signingOut}
        signOutError={signOutError}
      />
      <main className="min-w-0 flex-1 bg-background">
        <div className="flex h-svh flex-col overflow-y-auto px-7 pt-12 pb-8">
          <div className="mx-auto flex w-full max-w-230 flex-col gap-6">
            <LibraryHeading
              title="People"
              description={`People in ${workspace.name} and the invites waiting for an answer.`}
              action={
                <Button onClick={() => setInviting(true)} disabled={members === null}>
                  <UserPlus aria-hidden />
                  Invite people
                </Button>
              }
            />
            {/* #121: under the header of every area, in the page flow. */}
            {connection.state && <ConnectionBanner state={connection.state} onTryNow={connection.tryNow} />}
            {members !== null && error !== null && <Notice>{error}</Notice>}
            <LibraryFilters query={query} onQuery={setQuery} placeholder="Search people…" searchLabel="Search people" />
            {members === null ? (
              <LibraryListContent
                noun="people"
                error={error}
                pending={list.pending}
                onRetry={() => void list.reload()}
              />
            ) : (
              <>
                <PeopleList
                  people={members.members}
                  shown={(person) => matches(person.name, person.email)}
                  userId={user.id}
                  workspaceName={workspace.name}
                  busy={list.busy}
                  onAsk={list.ask}
                  onAllowAgents={(person, allowed) => void list.allowAgents(person, allowed)}
                />
                {members.invites.some((invite) => matches(invite.email)) && (
                  <PendingInvites
                    invites={members.invites.filter((invite) => matches(invite.email))}
                    resentAt={list.resentAt}
                    userName={user.name}
                    busy={list.busy}
                    onResend={(invite) => void list.resend(invite)}
                    onAsk={list.ask}
                  />
                )}
              </>
            )}
          </div>
        </div>
      </main>
      {members !== null && (
        <InvitePeopleDialog
          open={inviting}
          onClose={() => setInviting(false)}
          workspaceName={workspace.name}
          memberEmails={members.members.map((person) => person.email.toLowerCase())}
          pendingEmails={members.invites.map((invite) => invite.email)}
          invite={list.invite}
          onInvited={() => void list.reload()}
        />
      )}
      <InviteLinkDialog
        open={list.resentLink !== null}
        onClose={list.closeResentLink}
        links={list.resentLink === null ? [] : [list.resentLink]}
      />
      <MembersConfirmation
        confirming={list.confirming}
        workspaceName={workspace.name}
        submitting={list.submitting}
        submitError={list.submitError}
        onConfirm={() => void list.confirm()}
        onClose={list.cancel}
      />
    </SidebarProvider>
  );
}
