import type { MeResponse } from "@agora/contracts";
import type { ReactNode } from "react";
import { AllRooms } from "@/components/agora/all-rooms.tsx";
import { WorkspaceModels } from "@/components/agora/workspace-models.tsx";
import { WorkspaceRuns } from "@/components/agora/workspace-runs.tsx";
import { WorkspaceUsage } from "@/components/agora/workspace-usage.tsx";
import type { ApiClient, ApiFailure } from "@/lib/api.ts";
import { type ManagePage, RUNS_PATH, roomPath } from "@/lib/route.ts";
import { Governance } from "./Governance.tsx";
import { Members } from "./Members.tsx";
import { Security } from "./Security.tsx";

type Props = {
  page: ManagePage;
  client: ApiClient;
  user: MeResponse["user"];
  workspace: NonNullable<MeResponse["workspace"]>;
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
  /** The connection band, under the header (#121). */
  banner?: ReactNode;
  /** Moves within Work's shell, to a Room or back to Runs. */
  go: (path: string) => void;
  /** #441: the Owner archived, from All rooms, a Room they are in. */
  onRoomArchived: (room: { id: string; name: string }) => void;
  /** The person left the workspace or stopped being an Owner: who they are has to be read again. */
  onOwnAccessChanged: () => void;
};

/**
 * #474: Manage's pages (People, All rooms, Governance, Runs, #950 Models, #949 Usage, #997 Security) in Work's shell, beside its sidebar, as Library's are. Only Owners
 * reach it: Work decides by the session's role, and the API refuses the rest.
 */
export function ManageArea({
  page,
  client,
  user,
  workspace,
  failureText,
  onSignedOut,
  banner,
  go,
  onOwnAccessChanged,
  onRoomArchived,
}: Props) {
  if (page.page === "members") {
    return (
      <Members
        client={client}
        user={user}
        workspace={workspace}
        failureText={failureText}
        onSignedOut={onSignedOut}
        banner={banner}
        onOwnAccessChanged={onOwnAccessChanged}
      />
    );
  }
  if (page.page === "governance") {
    return (
      <Governance
        client={client}
        workspace={workspace}
        failureText={failureText}
        onSignedOut={onSignedOut}
        banner={banner}
      />
    );
  }
  if (page.page === "security") {
    return (
      <Security
        client={client}
        workspace={workspace}
        failureText={failureText}
        onSignedOut={onSignedOut}
        banner={banner}
      />
    );
  }
  if (page.page === "all-rooms") {
    return (
      <AllRooms
        client={client}
        workspaceName={workspace.name}
        failureText={failureText}
        onSignedOut={onSignedOut}
        onOpenRoom={(roomId) => go(roomPath(roomId))}
        onArchived={onRoomArchived}
        banner={banner}
      />
    );
  }
  if (page.page === "models") {
    return (
      <WorkspaceModels
        client={client}
        workspaceName={workspace.name}
        failureText={failureText}
        onSignedOut={onSignedOut}
        banner={banner}
      />
    );
  }
  if (page.page === "usage") {
    return (
      <WorkspaceUsage
        client={client}
        workspaceName={workspace.name}
        onSignedOut={onSignedOut}
        banner={banner}
        // ADR-0107: Runs read the Rooms; a Manager sees Usage without the way on to them.
        {...(workspace.role === "owner" ? { onOpenRuns: () => go(RUNS_PATH) } : {})}
      />
    );
  }
  return (
    <WorkspaceRuns
      client={client}
      workspaceName={workspace.name}
      onSignedOut={onSignedOut}
      banner={banner}
      openingRunId={page.runId}
      onOpeningClosed={() => go(RUNS_PATH)}
    />
  );
}
