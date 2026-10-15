import type { MeResponse } from "@agora/contracts";
import { useCallback, useEffect, useState } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { type ApiClient, type ApiFailure, createWorkspace, fetchMe, signInUrl, signOut } from "@/lib/api.ts";
import { CreateWorkspace } from "@/screens/CreateWorkspace.tsx";
import { SignIn } from "@/screens/SignIn.tsx";
import { WorkspaceHome } from "@/screens/WorkspaceHome.tsx";

const failureText: Record<Exclude<ApiFailure, "unauthenticated">, string> = {
  unreachable: "Could not reach the API.",
  unexpected: "The API answered in an unexpected format.",
};

/** The page the login lands on when it does not finish (the API redirects there with `?error=`). */
const SIGN_IN_PATH = "/sign-in";

type State =
  | { kind: "loading" }
  | { kind: "signed-out" }
  | { kind: "signed-in"; me: MeResponse }
  | { kind: "failed"; failure: Exclude<ApiFailure, "unauthenticated"> };

type Props = {
  client: ApiClient;
  /** Where the browser is; only tests pass it. */
  location?: { pathname: string; search: string };
  /** Leaves the web for the login; only tests pass it. */
  navigate?: (url: string) => void;
};

export default function App({
  client,
  location = window.location,
  navigate = (url) => window.location.assign(url),
}: Props) {
  const [state, setState] = useState<State>({ kind: "loading" });

  const load = useCallback(async () => {
    const result = await fetchMe(client);
    if (result.ok) setState({ kind: "signed-in", me: result.value });
    else if (result.failure === "unauthenticated") setState({ kind: "signed-out" });
    else setState({ kind: "failed", failure: result.failure });
  }, [client]);

  useEffect(() => {
    void load();
  }, [load]);

  if (state.kind === "loading") return <Skeleton className="m-6 h-24" />;
  if (state.kind === "failed") {
    return (
      <p role="alert" className="m-6">
        {failureText[state.failure]}
      </p>
    );
  }

  if (state.kind === "signed-out") {
    const onSignInPage = location.pathname === SIGN_IN_PATH;
    // After the login the person comes back to the page they were opening; from the sign-in page itself, home.
    const returnTo = onSignInPage ? "/" : `${location.pathname}${location.search}`;
    const error = onSignInPage ? new URLSearchParams(location.search).get("error") : null;
    return <SignIn error={error} onSignIn={(provider) => navigate(signInUrl(provider, returnTo))} />;
  }

  const { me } = state;
  if (!me.workspace) {
    return (
      <CreateWorkspace
        userName={me.user.name}
        onCreate={async (name) => {
          const result = await createWorkspace(client, name);
          if (result.ok) {
            await load();
            return null;
          }
          if (result.failure === "unauthenticated") {
            setState({ kind: "signed-out" });
            return null;
          }
          return result.failure === "refused" ? result.message : failureText[result.failure];
        }}
      />
    );
  }

  return (
    <WorkspaceHome
      user={me.user}
      workspace={me.workspace}
      onSignOut={async () => {
        const result = await signOut(client);
        // Only a confirmed sign-out shows the sign-in page; otherwise the session may still be open.
        if (!result.ok)
          return result.failure === "unreachable" ? failureText.unreachable : "Could not sign out. Try again.";
        setState({ kind: "signed-out" });
        return null;
      }}
    />
  );
}
