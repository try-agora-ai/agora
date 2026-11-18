import type { MeResponse } from "@agora/contracts";
import { UserPlus } from "lucide-react";
import { type ReactNode, useState } from "react";
import { DataDeletionRule } from "@/components/agora/data-deletion-rule.tsx";
import { InviteLinkDialog } from "@/components/agora/invite-link-dialog.tsx";
import { InvitePeopleDialog } from "@/components/agora/invite-people-dialog.tsx";
import { LibraryFilters } from "@/components/agora/library-filters.tsx";
import { LibraryHeading } from "@/components/agora/library-heading.tsx";
import { LibraryListContent } from "@/components/agora/library-list-content.tsx";
import { MembersConfirmation } from "@/components/agora/members-confirmation.tsx";
import { PendingInvites, PeopleList } from "@/components/agora/members-lists.tsx";
import { Notice } from "@/components/agora/notice.tsx";
import { WorkspaceGroups } from "@/components/agora/workspace-groups.tsx";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { ApiClient, ApiFailure } from "@/lib/api.ts";
import { useMembers } from "@/lib/use-members.ts";

type Props = {
  client: ApiClient;
  user: MeResponse["user"];
  workspace: NonNullable<MeResponse["workspace"]>;
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
  /** The connection band, under the header (#121). */
  banner?: ReactNode;
  /** The person left the workspace or stopped being an Owner: who they are has to be read again. */
  onOwnAccessChanged: () => void;
};

/**
 * pen.dev: Manage / Members (`members.pen`). The people of the workspace and the pending invites, with what the viewer
 * may do to each. Only Owners and Managers reach it (#123, ADR-0107): the caller decides by the session's role, and
 * the API refuses the rest.
 */
export function Members({ client, user, workspace, failureText, onSignedOut, banner, onOwnAccessChanged }: Props) {
  const list = useMembers({ client, user, workspace, failureText, onSignedOut, onOwnAccessChanged });
  const { members, error } = list;
  const [inviting, setInviting] = useState(false);
  // #433: the search of a Library list, which only narrows what shows; who is the last Owner counts everyone.
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const matches = (...texts: string[]) => texts.some((text) => text.toLowerCase().includes(needle));
  // #474: in Work's shell, beside its sidebar; the dialogs after the page.
  return (
    <>
      {/* #433: the top, the side and the width of Library's pages: 920 px in the middle, 28 px apart. */}
      <div className="flex h-svh flex-col gap-6 overflow-y-auto px-[max(--spacing(7),calc((100%-(--spacing(230)))/2))] pt-12 pb-8">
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
        {banner}
        {members !== null && error !== null && <Notice>{error}</Notice>}
        {members === null && (
          <>
            <LibraryFilters query={query} onQuery={setQuery} placeholder="Search people…" searchLabel="Search people" />
            <LibraryListContent noun="people" error={error} pending={list.pending} onRetry={list.reload} />
          </>
        )}
        {members !== null && (
          // #961 (ADR-0105): Owners and Managers, the only ones who reach People, also manage the groups here.
          <Tabs defaultValue="people" className="gap-6">
            <TabsList className="w-fit">
              <TabsTrigger className="text-muted-foreground" value="people">
                People
              </TabsTrigger>
              <TabsTrigger className="text-muted-foreground" value="groups">
                Groups
              </TabsTrigger>
            </TabsList>
            <TabsContent value="people" className="flex flex-col gap-6">
              <LibraryFilters
                query={query}
                onQuery={setQuery}
                placeholder="Search people…"
                searchLabel="Search people"
              />
              <PeopleList
                people={members.members}
                shown={(person) => matches(person.name, person.email)}
                userId={user.id}
                viewerRole={workspace.role}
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
            </TabsContent>
            <TabsContent value="groups">
              <WorkspaceGroups
                client={client}
                people={members.members}
                failureText={failureText}
                onSignedOut={onSignedOut}
                onChanged={() => void list.reload()}
              />
            </TabsContent>
          </Tabs>
        )}
        <DataDeletionRule />
      </div>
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
    </>
  );
}
