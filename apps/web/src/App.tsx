import type { MeResponse } from "@agora/contracts";
import { useCallback, useEffect, useState } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import {
  type ApiClient,
  type ApiFailure,
  createWorkspace,
  fetchMe,
  sendSignInLink,
  signInUrl,
  signOut,
} from "@/lib/api.ts";
import type { Realtime } from "@/lib/realtime.ts";
import { isManagePath, MEMBERS_PATH } from "@/lib/route.ts";
import { CreateWorkspace } from "@/screens/CreateWorkspace.tsx";
import { Members } from "@/screens/Members.tsx";
import { SignIn } from "@/screens/SignIn.tsx";
import { Work } from "@/screens/Work.tsx";

const failureText: Record<Exclude<ApiFailure, "unauthenticated">, string> = {
  unreachable: "Could not reach the API.",
  unexpected: "The API answered in an unexpected format.",
};
const textOf = (failure: Exclude<ApiFailure, "unauthenticated">) => failureText[failure];

/** The page the login lands on when it does not finish (the API redirects there with `?error=`). */
const SIGN_IN_PATH = "/sign-in";

type State =
  | { kind: "loading" }
  | { kind: "signed-out" }
  | { kind: "signed-in"; me: MeResponse }
  | { kind: "failed"; failure: Exclude<ApiFailure, "unauthenticated"> };

type Props = {
  client: ApiClient;
  /** The tab's one realtime connection, shared by the Rooms it opens. */
  realtime: Realtime;
  /** Where the browser is; only tests pass it. */
  location?: { pathname: string; search: string };
  /** Leaves the web for the login; only tests pass it. */
  navigate?: (url: string) => void;
};

export default function App({
  client,
  realtime,
  location = window.location,
  navigate = (url) => window.location.assign(url),
}: Props) {
  const [state, setState] = useState<State>({ kind: "loading" });
  const [path, setPath] = useState(location.pathname);
  const signedOut = useCallback(() => setState({ kind: "signed-out" }), []);

  useEffect(() => {
    const onPopState = () => setPath(window.location.pathname);
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const go = useCallback((next: string) => {
    window.history.pushState(null, "", next);
    setPath(next);
  }, []);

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
    return (
      <SignIn
        error={error}
        onSignIn={(provider) => navigate(signInUrl(provider, returnTo))}
        onEmailLink={async (email) => {
          const result = await sendSignInLink(client, email, returnTo);
          if (result.ok) return "sent";
          return result.failure === "rate_limited" ? "rate_limited" : "failed";
        }}
      />
    );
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

  async function endSession() {
    const result = await signOut(client);
    // Only a confirmed sign-out shows the sign-in page; otherwise the session may still be open.
    if (!result.ok)
      return result.failure === "unreachable" ? failureText.unreachable : "Could not sign out. Try again.";
    setState({ kind: "signed-out" });
    return null;
  }

  // #123: only Owners see Manage; a member at its address gets Work, as if it did not exist.
  if (me.workspace.role === "owner" && isManagePath(path)) {
    return (
      <Members
        client={client}
        user={me.user}
        workspace={me.workspace}
        failureText={textOf}
        onSignedOut={signedOut}
        onSignOut={endSession}
        onOpenWork={() => go("/")}
        onLeft={() => {
          go("/");
          void load();
        }}
      />
    );
  }

  return (
    <Work
      client={client}
      realtime={realtime}
      user={me.user}
      workspace={me.workspace}
      initialPath={path}
      failureText={textOf}
      onSignedOut={signedOut}
      onSignOut={endSession}
      onOpenManage={() => go(MEMBERS_PATH)}
    />
  );
}
