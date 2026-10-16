import type { MeResponse } from "@agora/contracts";
import { type CSSProperties, useState } from "react";
import { AllRooms } from "@/components/agora/all-rooms.tsx";
import { WorkSidebar } from "@/components/agora/work-sidebar.tsx";
import { SidebarProvider } from "@/components/ui/sidebar";
import type { ApiClient, ApiFailure } from "@/lib/api.ts";

type Props = {
  client: ApiClient;
  user: MeResponse["user"];
  workspace: NonNullable<MeResponse["workspace"]>;
  failureText: (failure: Exclude<ApiFailure, "unauthenticated">) => string;
  onSignedOut: () => void;
  /** Resolves with the message to show when the session was not ended, or `null` when it was. */
  onSignOut: () => Promise<string | null>;
  onOpenWork: () => void;
  onOpenLibrary: () => void;
  onOpenMembers: () => void;
  /** A Room chosen in the list: it opens in Work, read-only when the Owner is not a member (#21). */
  onOpenRoom: (roomId: string) => void;
};

// Figma: the AppSidebar is 272 px wide.
const SIDEBAR_WIDTH: CSSProperties & { "--sidebar-width": string } = { "--sidebar-width": "17rem" };

/**
 * pen.dev: Manage / All rooms (`all-rooms.pen`, #21), beside the sidebar of Manage. Only Owners reach it: the caller
 * decides by the session's role, and the API refuses the rest.
 */
export function ManageAllRooms({
  client,
  user,
  workspace,
  failureText,
  onSignedOut,
  onSignOut,
  onOpenWork,
  onOpenLibrary,
  onOpenMembers,
  onOpenRoom,
}: Props) {
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);

  async function signOut() {
    setSigningOut(true);
    setSignOutError(await onSignOut());
    setSigningOut(false);
  }

  return (
    <SidebarProvider className="min-h-svh" style={SIDEBAR_WIDTH}>
      <WorkSidebar
        area="manage"
        page="all-rooms"
        onOpenMembers={onOpenMembers}
        onOpenAllRooms={() => undefined}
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
        <AllRooms
          client={client}
          workspaceName={workspace.name}
          failureText={failureText}
          onSignedOut={onSignedOut}
          onOpenRoom={onOpenRoom}
        />
      </main>
    </SidebarProvider>
  );
}
