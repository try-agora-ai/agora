import type { WorkspaceRole } from "../platform/auth-context.ts";
import type { Logger } from "../platform/logger.ts";

// Who the person is: login with Google, Microsoft or a link by email, the session in a cookie and the workspace the session acts
// in. ADR-0020: Better Auth implements it in `adapters/better-auth/`; no type of the library appears here.

export type SignInProvider = "google" | "microsoft";

/** The signed-in person, as the session says. Ids are the database form (UUID), without prefix. */
export type IdentitySession = {
  user: {
    id: string;
    name: string;
    email: string;
    /** The provider or the email link proved the person owns the address (Google always; Microsoft not always). */
    emailVerified: boolean;
  };
  /** The workspace the session acts in; `null` until the person creates or joins one. */
  activeWorkspaceId: string | null;
  /** #1412 (ADR-0172): the session's own id, which the return of a checkout is bound to; never its token. */
  sessionId: string;
};

/** A person one can sign in as directly, with the workspace they belong to (`null` when none). */
type DirectSignInPerson = { id: string; name: string; email: string; workspaceName: string | null };

/** Signing in as a person without going through Google or Microsoft. */
type DirectSignIn = {
  /** Every person one can sign in as, by workspace and then by name. */
  listPeople(): Promise<DirectSignInPerson[]>;
  /** Opens a session for the person and answers the redirect to `returnTo`; `null` when there is no such person. */
  signInAs(request: Request, input: { userId: string; returnTo: string }, log: Logger): Promise<Response | null>;
  /** Creates a person one can then sign in as. */
  createPerson(input: { name: string; email: string }): Promise<{ userId: string }>;
  /**
   * Puts the person in the workspace with `role`; one removed from it comes back in their kept row (ADR-0024). Not a
   * Manager: the login library knows only its own roles, and an Owner names a Manager afterwards (ADR-0107).
   */
  addToWorkspace(input: {
    userId: string;
    workspaceId: string;
    role: Exclude<WorkspaceRole, "manager">;
  }): Promise<void>;
};

export type IdentityProvider = {
  /**
   * Starts the login: answers the redirect to the provider. On the way back the person lands on `returnTo`,
   * a path of the web, or on the sign-in page with an `error` parameter.
   */
  startSignIn(request: Request, input: { provider: SignInProvider; returnTo: string }, log: Logger): Promise<Response>;
  /** The provider's redirect back: opens the session and answers the redirect to the web. */
  finishSignIn(request: Request, provider: SignInProvider, log: Logger): Promise<Response>;
  /**
   * Ends the session on the server: the cookie stops working. A refusal answers 403 (a request from an untrusted
   * origin) or 429 (rate limited) with a body that is not ours; the API answers those in its own format.
   */
  signOut(request: Request, log: Logger): Promise<Response>;
  /**
   * Emails a sign-in link to `email` (glossary: link por email). It answers the same whether or not the address
   * has an account. The link works once and for a few minutes, and lands on `returnTo`.
   */
  sendSignInLink(
    request: Request,
    input: { email: string; returnTo: string },
    log: Logger,
  ): Promise<{ ok: true } | { ok: false; reason: "rate_limited" }>;
  /** The person opened the emailed link: opens the session and answers the redirect to the web. */
  finishEmailSignIn(request: Request, log: Logger): Promise<Response>;
  /** The session of the request, or `null` without a valid one. */
  readSession(headers: Headers): Promise<IdentitySession | null>;
  /** Present only when the provider offers it; whoever uses it does not know why. */
  directSignIn?: DirectSignIn;
};
