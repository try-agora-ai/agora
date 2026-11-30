import type { MeResponse, SignInPeopleResponse } from "@agora/contracts";
import { type ComponentType, Suspense, startTransition, useCallback, useEffect, useRef, useState } from "react";
import { AreaLoading } from "@/components/agora/area-loading.tsx";
import { RenderBoundary } from "@/components/agora/render-boundary.tsx";
import { useReadRetry } from "@/hooks/use-read-retry.ts";
import {
  type ApiClient,
  type ApiFailure,
  createWorkspace,
  fetchMe,
  fetchSignInPeople,
  joinInvitedWorkspace,
  joinWaitlist,
  sendSignInLink,
  signInAsUrl,
  signInUrl,
  signOut,
} from "@/lib/api.ts";
import { forgetComposerDrafts, resumeComposerDrafts } from "@/lib/composer-draft.ts";
import { forgetInviteToken, keepInviteToken, readInviteToken } from "@/lib/invite-token.ts";
import { keepListsOf } from "@/lib/list-memory.ts";
import { followLocation } from "@/lib/location.ts";
import { readFailureText } from "@/lib/read-failure.ts";
import type { Realtime } from "@/lib/realtime.ts";
import { type RoomOpening, startRoomOpening } from "@/lib/room-opening.ts";
import { INVITE_PATH, PEOPLE_PATH, routeOf } from "@/lib/route.ts";
import { forgetSignInEmail, readSignInEmail, rememberSignInEmail } from "@/lib/sign-in-email.ts";
import { useTheme } from "@/lib/theme.ts";
import { work } from "@/screens/areas.ts";
import type { EmailLinkOutcome } from "@/screens/SignIn.tsx";

// #706: the screens outside Work are a chunk of their own, out of the entry. It downloads as the entry runs, beside the
// reading of the session (and beside the entry itself on the sign-in page's document, `build/app-html.ts`), so any of
// them draws at once, with no Suspense to throttle; drawn before the chunk is in, one waits for it on its own.
const outside = import("@/screens/outside.tsx");
let arrived: Awaited<typeof outside> | null = null;
void outside.then((module) => {
  arrived = module;
});
/**
 * A screen of that chunk. Drawn before the chunk is in, it waits within a Suspense of its own: the one of `App` would
 * hide the screens around it and run their effects again when they show, reading the session once more.
 */
function outsideScreen<P extends object>(pick: (module: Awaited<typeof outside>) => ComponentType<P>) {
  function Screen(props: P) {
    if (arrived === null) throw outside;
    const Picked = pick(arrived);
    return <Picked {...props} />;
  }
  return function OutsideScreen(props: P) {
    return (
      <Suspense fallback={null}>
        <Screen {...props} />
      </Suspense>
    );
  };
}
const SignIn = outsideScreen((module) => module.SignIn);
const AcceptInvite = outsideScreen((module) => module.AcceptInvite);
const CreateWorkspace = outsideScreen((module) => module.CreateWorkspace);
const InviteOnly = outsideScreen((module) => module.InviteOnly);
const JoinWorkspace = outsideScreen((module) => module.JoinWorkspace);
const SessionFailed = outsideScreen((module) => module.SessionFailed);

const { Area: Work } = work;

/** The page the login lands on when it does not finish (the API redirects there with `?error=`). */
const SIGN_IN_PATH = "/sign-in";

/** #457: the area an address opens for a person signed in, whose chunk downloads once the session says there is one. */
function areaAt(pathname: string) {
  const path = pathname.replace(/\/$/, "");
  if (path === SIGN_IN_PATH || path === INVITE_PATH) return null;
  // #474: every other page is in Work's shell, Library's and Manage's too.
  return work;
}

type State =
  | { kind: "loading" }
  | { kind: "signed-out" }
  | { kind: "signed-in"; me: MeResponse; roomOpening: RoomOpening | undefined }
  | { kind: "failed"; failure: Exclude<ApiFailure, "unauthenticated"> };

type Props = {
  client: ApiClient;
  /** The tab's one realtime connection, shared by the Rooms it opens. */
  realtime: Realtime;
  /** #470: the session started before rendering, shared by StrictMode's effects; subsequent reads are fresh. */
  initialSession?: ReturnType<typeof fetchMe>;
  /** Where the browser is; only tests pass it. */
  location?: { pathname: string; search: string; hash?: string };
  /** Leaves the web for the login; only tests pass it. */
  navigate?: (url: string) => void;
};

export default function App(props: Props) {
  useTheme();
  // #457: a screen rendered before its chunk is in, other than by going to it (`go`), waits here.
  return (
    <RenderBoundary scope="app">
      <Suspense
        fallback={
          <div className="p-6">
            <AreaLoading className="h-24 animate-pulse rounded-md bg-muted" />
          </div>
        }
      >
        <Screens {...props} />
      </Suspense>
    </RenderBoundary>
  );
}

function Screens({
  client,
  realtime,
  initialSession,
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
  const [openingPath] = useState(location.pathname);
  const opening = areaAt(openingPath);
  const firstSession = useRef(initialSession);
  // #1231: a session that ended in this tab, signed out or answered 401, forgets the tab's drafts, so the next person
  // in it finds none; a session that only expired loses them too. It runs after the Room's composer is gone, since
  // leaving keeps its draft.
  useEffect(() => {
    if (state.kind === "signed-out") forgetComposerDrafts();
  }, [state.kind]);

  // #418: saved Members links open People without adding another stop to browser history.
  useEffect(() => {
    if (path.replace(/\/$/, "") !== "/manage/members") return;
    window.history.replaceState(null, "", `${PEOPLE_PATH}${window.location.search}${window.location.hash}`);
    setPath(PEOPLE_PATH);
  }, [path]);

  // #474: the address Work opens at, and the invite, as the browser moves before Work is open; Work follows it then.
  useEffect(() => followLocation((next) => startTransition(() => setPath(next))));

  const reading = useReadRetry(
    useCallback(
      async (signal: AbortSignal) => {
        const route = routeOf(openingPath);
        // #470: a Room opened by its link is asked for with its events at once, beside /me, and the area's chunk starts
        // downloading too; neither waits for the session. The API still decides who reads the Room: without a session
        // or a workspace, the answers are dropped, and the Room is read again for whoever signs in.
        const early =
          opening === work && route.kind === "room" ? startRoomOpening(client, route.roomId, signal) : undefined;
        // Only for a Room's link: `/` is also the sign-in page, which must not download Work for a person signed out.
        const preloading = early !== undefined && opening && !opening.loaded() ? opening.preload() : undefined;
        // Awaited below only for a person with a workspace; a failed download is not left unhandled meanwhile.
        preloading?.catch(() => undefined);
        const result = await (firstSession.current ?? fetchMe(client, signal));
        firstSession.current = undefined;
        let roomOpening: RoomOpening | undefined;
        if (result.ok && result.value.workspace && opening === work && !signal.aborted) {
          roomOpening = early;
        } else early?.controller.abort();
        if (result.ok && result.value.workspace && opening && !opening.loaded())
          await (preloading ?? opening.preload());
        return { result, roomOpening };
      },
      [client, opening, openingPath],
    ),
    ({ result, roomOpening }) => {
      if (result.ok) {
        forgetSignInEmail();
        // #1231: a session confirmed in this tab lets its composers keep drafts again after one that ended.
        resumeComposerDrafts();
        setState({ kind: "signed-in", me: result.value, roomOpening });
      } else if (result.failure === "unauthenticated") setState({ kind: "signed-out" });
      else setState({ kind: "failed", failure: result.failure });
    },
  );
  const load = reading.load;

  const [people, setPeople] = useState<SignInPeopleResponse["people"]>([]);
  const signedOutNow = state.kind === "signed-out";
  useEffect(() => {
    const controller = new AbortController();
    // #133: only a development build asks for people to sign in as without a provider; `vite build` drops this.
    if (!signedOutNow || !import.meta.env.DEV) return;
    let current = true;
    // Any failure, the 404 of an API that does not offer it included, leaves the page with the providers only.
    void fetchSignInPeople(client, controller.signal).then((result) => {
      if (current && result.ok) setPeople(result.value.people);
    });
    return () => {
      controller.abort();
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

  if (state.kind === "loading") {
    // Padding, not a margin: a margin collapses through the body, which moves when the screen replaces it (#457, CLS).
    return (
      <div className="p-6">
        <AreaLoading className="h-24 animate-pulse rounded-md bg-muted" />
      </div>
    );
  }
  if (state.kind === "failed") {
    return <SessionFailed message={readFailureText(state.failure)} pending={reading.pending} onRetry={reading.retry} />;
  }

  if (state.kind === "signed-out") {
    // #476: no one is signed in to a workspace: the lists kept for one are forgotten.
    keepListsOf(null);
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
      return result.failure === "unreachable" ? readFailureText("unreachable") : "Could not sign out. Try again.";
    setState({ kind: "signed-out" });
    return null;
  }

  const leaveTo = (next: string) => {
    window.history.replaceState(null, "", next);
    startTransition(() => setPath(next));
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

  // #1413 (ADR-0173): a member invited the person; they join that workspace instead of creating one.
  if (!me.workspace && me.signUp && me.signUp.invitedTo.length > 0) {
    return (
      <JoinWorkspace
        invitedTo={me.signUp.invitedTo}
        onJoin={async (workspaceId) => {
          const result = await joinInvitedWorkspace(client, workspaceId);
          if (result.ok) {
            await load();
            return null;
          }
          if (result.failure === "unauthenticated") {
            setState({ kind: "signed-out" });
            return null;
          }
          return result.failure === "refused" ? result.message : readFailureText(result.failure);
        }}
        onSignOut={endSession}
      />
    );
  }

  // #1074 (ADR-0127): sign-up by invitation; absent from an API before it, as `allowed`.
  if (!me.workspace && me.signUp && me.signUp.status !== "allowed") {
    return (
      <InviteOnly
        email={me.user.email}
        status={me.signUp.status}
        waitlisted={me.signUp.waitlisted}
        onJoinWaitlist={async () => (await joinWaitlist(client)).ok}
        onSignOut={endSession}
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
          return result.failure === "refused" ? result.message : readFailureText(result.failure);
        }}
      />
    );
  }

  // #476: the lists are kept for the workspace open, and forgotten for another.
  keepListsOf(me.workspace.id);
  // #123: only Owners see Manage; a member at its address gets Work, as if it did not exist.
  return (
    <Work
      client={client}
      realtime={realtime}
      user={me.user}
      workspace={me.workspace}
      initialPath={path}
      initialOpening={state.roomOpening}
      initialSearch={location.search}
      navigate={navigate}
      failureText={readFailureText}
      onSignedOut={signedOut}
      onSignOut={endSession}
      onSessionChanged={() => void load()}
    />
  );
}
