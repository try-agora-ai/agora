import type { MeResponse, SignInPeopleResponse } from "@agora/contracts";
import { useCallback, useEffect, useState } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import {
  type ApiClient,
  type ApiFailure,
  createWorkspace,
  fetchMe,
  fetchSignInPeople,
  signInAsUrl,
  signInUrl,
  signOut,
} from "@/lib/api.ts";
import type { Realtime } from "@/lib/realtime.ts";
import { CreateWorkspace } from "@/screens/CreateWorkspace.tsx";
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
  /** Asks the API for people to sign in as without a provider; only a development build does (#133). */
  directSignIn?: boolean;
};

export default function App({
  client,
  realtime,
  location = window.location,
  navigate = (url) => window.location.assign(url),
  directSignIn = import.meta.env.DEV,
}: Props) {
  const [state, setState] = useState<State>({ kind: "loading" });
  const signedOut = useCallback(() => setState({ kind: "signed-out" }), []);

  const load = useCallback(async () => {
    const result = await fetchMe(client);
    if (result.ok) setState({ kind: "signed-in", me: result.value });
    else if (result.failure === "unauthenticated") setState({ kind: "signed-out" });
    else setState({ kind: "failed", failure: result.failure });
  }, [client]);

  useEffect(() => {
    void load();
  }, [load]);

  const [people, setPeople] = useState<SignInPeopleResponse["people"]>([]);
  const signedOutNow = state.kind === "signed-out";
  useEffect(() => {
    if (!signedOutNow || !directSignIn) return;
    let current = true;
    // Any failure, the 404 of an API that does not offer it included, leaves the page with the providers only.
    void fetchSignInPeople(client).then((result) => {
      if (current && result.ok) setPeople(result.value.people);
    });
    return () => {
      current = false;
    };
  }, [signedOutNow, directSignIn, client]);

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
        people={people}
        onSignInAs={(userId) => navigate(signInAsUrl(userId, returnTo))}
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

  return (
    <Work
      client={client}
      realtime={realtime}
      user={me.user}
      workspace={me.workspace}
      initialPath={location.pathname}
      failureText={textOf}
      onSignedOut={signedOut}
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
