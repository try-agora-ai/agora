import { AuthPage } from "@/components/agora/auth-page.tsx";
import { LoadError } from "@/components/agora/load-error.tsx";

/**
 * #706: the screens outside Work's shell (signing in, the invite, a new workspace, the session that could not be read)
 * are a chunk of their own, with the components they draw with, downloaded as the entry runs. The entry keeps only
 * what every page needs, under the budget of `check:bundle`.
 */
export { AcceptInvite } from "./AcceptInvite.tsx";
export { CreateWorkspace } from "./CreateWorkspace.tsx";
export { InviteOnly } from "./InviteOnly.tsx";
export { JoinWorkspace } from "./JoinWorkspace.tsx";
export { SignIn } from "./SignIn.tsx";

/** The session could not be read: why, and Try again. */
export function SessionFailed({
  message,
  pending,
  onRetry,
}: {
  message: string;
  pending: boolean;
  onRetry: () => void;
}) {
  return (
    <AuthPage>
      <LoadError message={message} pending={pending} onRetry={onRetry} />
    </AuthPage>
  );
}
