import type { MeResponse, SignInPeopleResponse } from "@agora/contracts";
import { useCallback, useEffect, useState } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import {
  type ApiClient,
  type ApiFailure,
  createWorkspace,
  fetchMe,
  fetchSignInPeople,
  sendSignInLink,
  signInAsUrl,
  signInUrl,
  signOut,
} from "@/lib/api.ts";
import { forgetInviteToken, keepInviteToken, readInviteToken } from "@/lib/invite-token.ts";
import type { Realtime } from "@/lib/realtime.ts";
import {
  AGENTS_PATH,
  ALL_ROOMS_PATH,
  INVITE_PATH,
  isManagePath,
  MEMBERS_PATH,
  RUNS_PATH,
  roomPath,
} from "@/lib/route.ts";
import { forgetSignInEmail, readSignInEmail, rememberSignInEmail } from "@/lib/sign-in-email.ts";
import { AcceptInvite } from "@/screens/AcceptInvite.tsx";
import { CreateWorkspace } from "@/screens/CreateWorkspace.tsx";
import { ManageAllRooms } from "@/screens/ManageAllRooms.tsx";
import { ManageRuns } from "@/screens/ManageRuns.tsx";
import { Members } from "@/screens/Members.tsx";
import { type EmailLinkOutcome, SignIn } from "@/screens/SignIn.tsx";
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
  location?: { pathname: string; search: string; hash?: string };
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
  const [path, setPath] = useState(() => {
    // The invite link's token leaves the address at once: it is kept in the browser until the invite is answered.
    if (location.pathname === INVITE_PATH && keepInviteToken(location.hash ?? "")) {
      window.history.replaceState(null, "", INVITE_PATH);
    }
    return location.pathname;
  });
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
    if (result.ok) {
      forgetSignInEmail();
      setState({ kind: "signed-in", me: result.value });
    } else if (result.failure === "unauthenticated") setState({ kind: "signed-out" });
    else setState({ kind: "failed", failure: result.failure });
  }, [client]);

  useEffect(() => {
    void load();
  }, [load]);

  const [people, setPeople] = useState<SignInPeopleResponse["people"]>([]);
  const signedOutNow = state.kind === "signed-out";
  useEffect(() => {
    // #133: only a development build asks for people to sign in as without a provider; `vite build` drops this.
    if (!signedOutNow || !import.meta.env.DEV) return;
    let current = true;
    // Any failure, the 404 of an API that does not offer it included, leaves the page with the providers only.
    void fetchSignInPeople(client).then((result) => {
      if (current && result.ok) setPeople(result.value.people);
    });
    return () => {
      current = false;
    };
  }, [signedOutNow, client]);

  async function emailLink(email: string, returnTo: string): Promise<EmailLinkOutcome> {
    const result = await sendSignInLink(client, email, returnTo);
    if (result.ok) {
      rememberSignInEmail(email);
      return "sent";
    }
    return result.failure === "rate_limited" ? "rate_limited" : "failed";
  }

  if (state.kind === "loading") return <Skeleton className="m-6 h-24" />;
  if (state.kind === "failed") {
    return (
      <p role="alert" className="m-6">
        {failureText[state.failure]}
      </p>
    );
  }

  if (state.kind === "signed-out") {
    const onSignInPage = path === SIGN_IN_PATH;
    const invited = path === INVITE_PATH;
    // After the login the person comes back to the page they were opening; from the sign-in page itself (a login
    // that did not finish, or an expired link), to the invite still kept in the browser, else home. The invite's token
    // stays out of the address (ADR-0026).
    const home = readInviteToken() === null ? "/" : INVITE_PATH;
    const returnTo = onSignInPage ? home : invited ? INVITE_PATH : `${path}${location.search}`;
    const error = onSignInPage ? new URLSearchParams(location.search).get("error") : null;
    return (
      <SignIn
        error={error}
        notice={
          invited
            ? "You've been invited to a workspace on Agora. Sign in with the email address the invite was sent to."
            : undefined
        }
        onSignIn={(provider) => navigate(signInUrl(provider, returnTo))}
        lastEmail={readSignInEmail()}
        onEmailLink={(email) => emailLink(email, returnTo)}
        people={people}
        onSignInAs={(userId) => navigate(signInAsUrl(userId, returnTo))}
      />
    );
  }

  const { me } = state;

  async function endSession() {
    const result = await signOut(client);
    // Only a confirmed sign-out shows the sign-in page; otherwise the session may still be open.
    if (!result.ok)
      return result.failure === "unreachable" ? failureText.unreachable : "Could not sign out. Try again.";
    setState({ kind: "signed-out" });
    return null;
  }

  const leaveTo = (next: string) => {
    window.history.replaceState(null, "", next);
    setPath(next);
  };

  if (path === INVITE_PATH) {
    return (
      <AcceptInvite
        client={client}
        user={me.user}
        token={readInviteToken()}
        onJoined={() => {
          forgetInviteToken();
          leaveTo("/");
          void load();
        }}
        onLeave={() => {
          forgetInviteToken();
          leaveTo("/");
        }}
        onSignOut={endSession}
        onEmailLink={(email) => emailLink(email, INVITE_PATH)}
      />
    );
  }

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

  // #123: only Owners see Manage; a member at its address gets Work, as if it did not exist.
  if (me.workspace.role === "owner" && path.replace(/\/$/, "") === ALL_ROOMS_PATH) {
    return (
      <ManageAllRooms
        client={client}
        realtime={realtime}
        user={me.user}
        workspace={me.workspace}
        failureText={textOf}
        onSignedOut={signedOut}
        onSignOut={endSession}
        onOpenWork={() => go("/")}
        onOpenLibrary={() => go(AGENTS_PATH)}
        onOpenMembers={() => go(MEMBERS_PATH)}
        onOpenRuns={() => go(RUNS_PATH)}
        onOpenRoom={(roomId) => go(roomPath(roomId))}
      />
    );
  }
  if (me.workspace.role === "owner" && path.replace(/\/$/, "") === RUNS_PATH) {
    return (
      <ManageRuns
        client={client}
        realtime={realtime}
        user={me.user}
        workspace={me.workspace}
        onSignedOut={signedOut}
        onSignOut={endSession}
        onOpenWork={() => go("/")}
        onOpenLibrary={() => go(AGENTS_PATH)}
        onOpenMembers={() => go(MEMBERS_PATH)}
        onOpenAllRooms={() => go(ALL_ROOMS_PATH)}
      />
    );
  }
  if (me.workspace.role === "owner" && isManagePath(path)) {
    return (
      <Members
        client={client}
        realtime={realtime}
        user={me.user}
        workspace={me.workspace}
        failureText={textOf}
        onSignedOut={signedOut}
        onSignOut={endSession}
        onOpenWork={() => go("/")}
        onOpenLibrary={() => go(AGENTS_PATH)}
        onOpenAllRooms={() => go(ALL_ROOMS_PATH)}
        onOpenRuns={() => go(RUNS_PATH)}
        onOwnAccessChanged={() => {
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
      initialSearch={location.search}
      navigate={navigate}
      failureText={textOf}
      onSignedOut={signedOut}
      onSignOut={endSession}
      onOpenManage={() => go(MEMBERS_PATH)}
    />
  );
}
