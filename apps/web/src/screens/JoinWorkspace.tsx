import type { SignUpState } from "@agora/contracts";
import { UsersRound } from "lucide-react";
import { useState } from "react";
import { AuthHeader, AuthPage } from "@/components/agora/auth-page.tsx";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";

type Props = {
  invitedTo: SignUpState["invitedTo"];
  /** Resolves with the message to show when the person did not join, or `null` when they did. */
  onJoin: (workspaceId: string) => Promise<string | null>;
  /** Resolves with the message to show when the session could not be ended, or `null`. */
  onSignOut: () => Promise<string | null>;
};

/**
 * #1413 (ADR-0173): the first access of a person a member invited, instead of "Create workspace": they join the
 * workspace that invited them, without the invite's link, and create none of their own.
 */
export function JoinWorkspace({ invitedTo, onJoin, onSignOut }: Props) {
  const [joining, setJoining] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const pending = joining !== null;

  async function join(workspaceId: string) {
    setJoining(workspaceId);
    setMessage(null);
    setMessage(await onJoin(workspaceId));
    setJoining(null);
  }

  async function signOut() {
    setJoining("");
    setMessage(await onSignOut());
    setJoining(null);
  }

  return (
    <AuthPage>
      <AuthHeader title="You've been invited" icon={{ glyph: UsersRound, tone: "accent" }}>
        {invitedTo.length === 1
          ? "A teammate invited you to their workspace on Agora. Join it to work with your team and its agents."
          : "Teammates invited you to these workspaces on Agora. Choose the one to join."}
      </AuthHeader>
      <div className="flex flex-col gap-2">
        {invitedTo.map((each) => (
          <Button
            key={each.workspaceId}
            className="h-10"
            onClick={() => void join(each.workspaceId)}
            disabled={pending}
            aria-busy={joining === each.workspaceId}
          >
            {joining === each.workspaceId && <Spinner aria-hidden="true" />}
            Join {each.workspaceName}
          </Button>
        ))}
      </div>
      {message !== null && (
        <p role="alert" className="text-xs text-destructive">
          {message}
        </p>
      )}
      <Button variant="link" className="self-start px-0" onClick={() => void signOut()} disabled={pending}>
        Sign out
      </Button>
    </AuthPage>
  );
}
