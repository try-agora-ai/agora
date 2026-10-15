import type { MeResponse } from "@agora/contracts";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

const roleText = { owner: "Owner", member: "Member" } as const;

type Props = {
  user: MeResponse["user"];
  workspace: NonNullable<MeResponse["workspace"]>;
  /** Resolves with the message to show when the session was not ended, or `null` when it was. */
  onSignOut: () => Promise<string | null>;
};

/** Where a signed-in person lands: the home of their workspace. */
export function WorkspaceHome({ user, workspace, onSignOut }: Props) {
  const [message, setMessage] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function signOut() {
    setPending(true);
    setMessage(await onSignOut());
    setPending(false);
  }

  return (
    <div className="flex min-h-screen flex-col">
      <header className="flex items-center justify-between border-b px-6 py-3">
        <h1 className="text-lg font-semibold">{workspace.name}</h1>
        <div className="flex items-center gap-3 text-sm">
          <span>{user.name}</span>
          <Badge variant="secondary">{roleText[workspace.role]}</Badge>
          <Button variant="ghost" size="sm" onClick={signOut} disabled={pending}>
            Sign out
          </Button>
        </div>
      </header>
      {message !== null && (
        <p role="alert" className="px-6 pt-3 text-sm text-destructive">
          {message}
        </p>
      )}
      <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col justify-center gap-2 p-6">
        <p className="text-muted-foreground">Rooms are on the way. This is where your work with agents will start.</p>
      </main>
    </div>
  );
}
