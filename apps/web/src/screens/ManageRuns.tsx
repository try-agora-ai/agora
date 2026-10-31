import type { MeResponse } from "@agora/contracts";
import { type CSSProperties, useState } from "react";
import { AppSidebar } from "@/components/agora/app-sidebar.tsx";
import { ConnectionBanner } from "@/components/agora/connection-banner.tsx";
import { WorkspaceRuns } from "@/components/agora/workspace-runs.tsx";
import { SidebarProvider } from "@/components/ui/sidebar";
import { useConnectionBanner } from "@/hooks/use-connection-banner.ts";
import type { ApiClient } from "@/lib/api.ts";
import type { Realtime } from "@/lib/realtime.ts";

type Props = {
  client: ApiClient;
  /** Only for the connection band (#121): Manage follows no Room, so it shows the browser being offline. */
  realtime: Realtime;
  user: MeResponse["user"];
  workspace: NonNullable<MeResponse["workspace"]>;
  onSignedOut: () => void;
  /** Resolves with the message to show when the session was not ended, or `null` when it was. */
  onSignOut: () => Promise<string | null>;
  onOpenWork: () => void;
  onOpenLibrary: () => void;
  onOpenMembers: () => void;
  onOpenAllRooms: () => void;
  /** #648: the run whose detail the address opens, and closing it. */
  openingRunId?: string | null;
  onOpeningClosed?: () => void;
};

// pen.dev: Navigation / AppSidebar is 272 px wide.
const SIDEBAR_WIDTH: CSSProperties & { "--sidebar-width": string } = { "--sidebar-width": "17rem" };

/**
 * pen.dev: Manage / Runs (`design/22-runs/runs.pen`, #22), beside the sidebar of Manage. Only Owners reach it: the
 * caller decides by the session's role, and the API refuses the rest.
 */
export function ManageRuns({
  client,
  realtime,
  user,
  workspace,
  onSignedOut,
  onSignOut,
  onOpenWork,
  onOpenLibrary,
  onOpenMembers,
  onOpenAllRooms,
  openingRunId,
  onOpeningClosed,
}: Props) {
  const connection = useConnectionBanner(realtime);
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
        page="runs"
        onOpenMembers={onOpenMembers}
        onOpenAllRooms={onOpenAllRooms}
        onOpenRuns={() => undefined}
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
        <WorkspaceRuns
          client={client}
          workspaceName={workspace.name}
          onSignedOut={onSignedOut}
          banner={connection.state && <ConnectionBanner state={connection.state} onTryNow={connection.tryNow} />}
          openingRunId={openingRunId}
          onOpeningClosed={onOpeningClosed}
        />
      </main>
    </SidebarProvider>
  );
}
