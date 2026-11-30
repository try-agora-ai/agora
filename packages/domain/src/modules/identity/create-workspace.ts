import { randomBytes } from "node:crypto";
import { toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import type { Tx } from "../../platform/db/tx.ts";
import { uuidv7 } from "../../platform/ids.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import type { SignUpRefusal } from "../policy/index.ts";
import {
  dangerouslyFindMembershipOfUser,
  insertWorkspace,
  nameUnnamedUserByEmail,
  type WorkspaceView,
} from "./identity.repo.ts";
import { isSecondWorkspaceRefusal } from "./invite.repo.ts";
import { insertOwner } from "./member.repo.ts";
import type { Viewer } from "./resolve-viewer.ts";
import { type SignUpGate, takeSignUp } from "./signup-invite.ts";

type CreateWorkspaceError =
  | { code: "workspace_name_required" }
  | { code: "already_in_workspace" }
  | { code: "signup_budget_exhausted" }
  | SignUpRefusal;

/** `"Acme Ltda."` → `"acme-ltda-3f9a1c"`: readable, and unique without asking the database first. */
function slugFor(name: string): string {
  const words = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
  const suffix = randomBytes(3).toString("hex");
  return words ? `${words}-${suffix}` : suffix;
}

/**
 * The first access: the person creates their workspace and becomes its Owner. Belonging to several workspaces
 * is out of scope (#9), so a person who already belongs to one is refused. The workspace, its Owner and what
 * `startRooms` writes (Company and General, composed by Library) commit together (ADR-0103, ADR-0029): a workspace
 * never exists without them. The session needs no change: it acts in the workspace the
 * person belongs to (`resolveViewer`), and a new login lands in it.
 */
export async function createWorkspace<T>(
  deps: Pick<Deps, "db" | "clock" | "logger">,
  // Only who creates it: the workspace is theirs.
  viewer: { user: Pick<Viewer["user"], "id"> },
  input: { name: string },
  startRooms: (tx: Tx, auth: AuthContext) => Promise<T>,
  // #1074 (ADR-0127): the web's creation passes the sign-up mode, and by invitation it takes a sign-up invite. The
  // operator's sample and demo workspaces pass none. #1413 (ADR-0173): with the daily budget of open sign-up.
  signUp?: SignUpGate,
): Promise<Result<{ workspace: WorkspaceView; started: T }, CreateWorkspaceError>> {
  const name = input.name.trim();
  if (name === "") return err({ code: "workspace_name_required" });
  // A readable refusal; the unique index on workspace_member.user_id is what holds under concurrency.
  if (await dangerouslyFindMembershipOfUser(deps.db, viewer.user.id)) return err({ code: "already_in_workspace" });

  const now = deps.clock.now();
  const auth: AuthContext = { userId: viewer.user.id, workspaceId: uuidv7(now), role: "owner" };
  const slug = slugFor(name);
  let outcome: Result<
    { started: T; signupInviteId: string | null },
    SignUpRefusal | { code: "signup_budget_exhausted" }
  >;
  try {
    outcome = await deps.db.transaction(async (tx) => {
      const taken = signUp ? await takeSignUp(tx, signUp, viewer.user.id, now) : ok({ signupInviteId: null });
      if (!taken.ok) return taken;
      await insertWorkspace(tx, auth, { name, slug });
      await insertOwner(tx, auth, uuidv7(now));
      // Before startRooms, whose Room events carry the Owner's name.
      await nameUnnamedUserByEmail(tx, auth.userId);
      return ok({ started: await startRooms(tx, auth), signupInviteId: taken.value.signupInviteId });
    });
  } catch (error) {
    // Two creations at once, or an invite accepted meanwhile: the database decides, with the same answer.
    if (isSecondWorkspaceRefusal(error)) return err({ code: "already_in_workspace" });
    throw error;
  }
  if (!outcome.ok) return outcome;
  const { started, signupInviteId } = outcome.value;
  // The source of the "sign-up invites used" counter.
  if (signupInviteId) {
    deps.logger.info("signup invite used", {
      signupInviteId: toPublicId("signupInvite", signupInviteId),
      workspaceId: toPublicId("workspace", auth.workspaceId),
    });
  }
  deps.logger.info("workspace created", {
    userId: toPublicId("user", auth.userId),
    workspaceId: toPublicId("workspace", auth.workspaceId),
  });
  return ok({ workspace: { id: auth.workspaceId, name, slug }, started });
}
