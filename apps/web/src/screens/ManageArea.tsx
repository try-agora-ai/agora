import type { MeResponse } from "@agora/contracts";
import { type ReactNode, Suspense } from "react";
import { AllRooms } from "@/components/agora/all-rooms.tsx";
import { AreaLoading } from "@/components/agora/area-loading.tsx";
import { WorkspaceRuns } from "@/components/agora/workspace-runs.tsx";
import type { ApiClient, ApiFailure } from "@/lib/api.ts";
import { lazyArea } from "@/lib/lazy-area.tsx";
import { type ManagePage, RUNS_PATH, roomPath } from "@/lib/route.ts";
import { Governance } from "./Governance.tsx";
import { Members } from "./Members.tsx";
import { Security } from "./Security.tsx";

// #1286: Models is only Manage's, and only an Owner opens it, so it downloads the first time it opens; Work's chunk
// stays under its budget (check:bundle).
const { Area: WorkspaceModels } = lazyArea("workspace-models", () =>
  import("@/components/agora/workspace-models.tsx").then((module) => module.WorkspaceModels),
);

// #1340: Usage, now in credits, and Billing download the first time they open, as Models: Work's chunk stays under its
// budget (check:bundle).
const { Area: WorkspaceUsage } = lazyArea("workspace-usage", () =>
  import("@/components/agora/workspace-usage.tsx").then((module) => module.WorkspaceUsage),
);
const { Area: WorkspaceBilling } = lazyArea("workspace-billing", () =>
  import("@/components/agora/workspace-billing.tsx").then((module) => module.WorkspaceBilling),
);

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
 * #474: Manage's pages (People, All rooms, Governance, Runs, #950 Models, #949 Usage, #1340 Billing, #997 Security) in Work's shell, beside its sidebar, as Library's are. Only Owners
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
      <Suspense fallback={<AreaLoading className="m-7 h-13 animate-pulse rounded-md bg-muted" />}>
        <WorkspaceModels
          client={client}
          workspaceName={workspace.name}
          failureText={failureText}
          onSignedOut={onSignedOut}
          banner={banner}
        />
      </Suspense>
    );
  }
  if (page.page === "billing") {
    return (
      <Suspense fallback={<AreaLoading className="m-7 h-13 animate-pulse rounded-md bg-muted" />}>
        <WorkspaceBilling
          client={client}
          workspaceName={workspace.name}
          onSignedOut={onSignedOut}
          banner={banner}
          // ADR-0150: the payment provider's checkout sends the browser back here with its outcome.
          checkoutOutcome={new URLSearchParams(window.location.search).get("checkout")}
        />
      </Suspense>
    );
  }
  if (page.page === "usage") {
    return (
      <Suspense fallback={<AreaLoading className="m-7 h-13 animate-pulse rounded-md bg-muted" />}>
        <WorkspaceUsage
          client={client}
          workspaceName={workspace.name}
          onSignedOut={onSignedOut}
          banner={banner}
          // ADR-0107: Runs read the Rooms; a Manager sees Usage without the way on to them.
          {...(workspace.role === "owner" ? { onOpenRuns: () => go(RUNS_PATH) } : {})}
        />
      </Suspense>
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
