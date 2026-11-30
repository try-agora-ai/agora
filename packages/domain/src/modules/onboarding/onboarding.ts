import { createHash } from "node:crypto";
import { type CompanyArea, toPublicId } from "@agora/contracts";
import type { Deps } from "../../deps.ts";
import type { AuthContext } from "../../platform/auth-context.ts";
import { err, ok, type Result } from "../../platform/result.ts";
import { countActiveAgents } from "../agents/index.ts";
import { startTrialIn, type TrialStarted } from "../billing/index.ts";
import {
  dangerouslyFindMembershipOfUser,
  hasTeammates,
  signUpRefusalOf,
  updateWorkspaceName,
  type Viewer,
} from "../identity/index.ts";
import { createWorkspaceWithDefaultRoom, hasActiveTool, hasKnowledgeConnection } from "../library/index.ts";
import { canSetUpWorkspace, type SignUpRefusal } from "../policy/index.ts";
import { findActiveTeamRoom, findDefaultRoomId, findMembership } from "../rooms/index.ts";
import { hasRequestedRun } from "../runs/index.ts";
import { findOnboarding, insertOnboarding, type OnboardingRecord, updateOnboarding } from "./onboarding.repo.ts";

/** The steps of the first run, in order (#1412, ADR-0172); `done` once all five are answered. */
type OnboardingStep = "company" | "team" | "knowledge" | "invite" | "plan" | "done";

type ChecklistItemId = "team" | "tool" | "knowledge" | "invite" | "ask";

export type OnboardingView = {
  step: OnboardingStep;
  companyDescription: string | null;
  companyArea: CompanyArea | null;
  teamTemplate: string | null;
  /** #1412 (ADR-0172): the Room the end of the first run opens; `null` when the Owner is in none of them. */
  landingRoomId: string | null;
  checklist: { dismissed: boolean; items: Array<{ id: ChecklistItemId; done: boolean }> };
};

type OnboardingNotFound = { code: "onboarding_not_found" };

/**
 * Launch pack (ADR-0121): the workspace, with General, Company and the row of its first-run setup, in one transaction.
 * Only the web's creation starts it; the sample and demo workspaces have none, and show no steps. #1074 (ADR-0127): it
 * is also the creation that sign-up by invitation gates. #1352 (ADR-0157): it also starts the workspace's Trial, with
 * its promotional credits; `trial` is what the caller counts. #1413 (ADR-0173): with open sign-up, each network
 * address the request came from tries at most `signUpLimits.perIpPerDay` creations a day, counted in Valkey by a hash of
 * the address; and all addresses together take at most `signUpLimits.perDay` Trials, counted in the database by
 * `takeSignUp`.
 */
export async function createWorkspaceWithOnboarding(
  deps: Pick<Deps, "db" | "redis" | "clock" | "logger" | "signUp" | "signUpLimits">,
  viewer: { user: Pick<Viewer["user"], "id"> },
  input: { name: string },
  origin: { clientIp?: string | undefined } = {},
) {
  if (deps.signUp === "open") {
    // A person in a workspace gets the answer the creation gives them (#9), not a sign-up refusal.
    const refusalOf = async () =>
      (await dangerouslyFindMembershipOfUser(deps.db, viewer.user.id))
        ? { code: "already_in_workspace" as const }
        : signUpRefusalOf(deps, viewer.user.id);
    const limited = await overSignUpLimits(deps, origin.clientIp, refusalOf);
    if (limited) return err(limited);
  }
  let trial: TrialStarted | undefined;
  const created = await createWorkspaceWithDefaultRoom(
    deps,
    viewer,
    input,
    async (tx, auth) => {
      await insertOnboarding(tx, auth, deps.clock.now());
      trial = await startTrialIn(tx, deps, auth);
    },
    { mode: deps.signUp, trialsPerDay: deps.signUpLimits.perDay },
  );
  if (!created.ok) return created;
  if (trial === undefined) throw new Error("the workspace was created without its trial");
  return ok({ ...created.value, trial });
}

/**
 * Where the first run is and what is left to do, read from the workspace's own data: a step is done by its answer or
 * by what it asks for already existing (an agent, a second person), so it resumes wherever the Owner left it, on any
 * device. Only an Owner sees it (`canSetUpWorkspace`); anyone else, and a workspace from before it, gets not found.
 */
export async function getOnboarding(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
): Promise<Result<OnboardingView, OnboardingNotFound>> {
  if (!canSetUpWorkspace(auth)) return err({ code: "onboarding_not_found" });
  const record = await findOnboarding(deps.db, auth);
  if (!record) return err({ code: "onboarding_not_found" });
  return ok(await viewOf(deps, auth, record));
}

async function viewOf(deps: Pick<Deps, "db">, auth: AuthContext, record: OnboardingRecord): Promise<OnboardingView> {
  const [agents, tool, knowledge, teammates, asked] = await Promise.all([
    countActiveAgents(deps.db, auth),
    hasActiveTool(deps.db, auth),
    hasKnowledgeConnection(deps.db, auth),
    hasTeammates(deps.db, auth),
    hasRequestedRun(deps.db, auth),
  ]);
  const team = agents > 0;
  // #1412 (ADR-0172): a file sent to the Company makes the Files' knowledge Connection, so it counts as `knowledge`.
  const step: OnboardingStep =
    record.companyAnsweredAt === null
      ? "company"
      : record.teamTemplate === null && !team
        ? "team"
        : record.knowledgeStepDoneAt === null && !tool && !knowledge
          ? "knowledge"
          : record.inviteStepDoneAt === null && !teammates
            ? "invite"
            : record.planStepDoneAt === null
              ? "plan"
              : "done";
  return {
    step,
    companyDescription: record.companyDescription,
    companyArea: record.companyArea,
    teamTemplate: record.teamTemplate,
    landingRoomId: await landingRoomOf(deps, auth, record.teamTemplate),
    checklist: {
      dismissed: record.checklistDismissedAt !== null,
      items: [
        { id: "team", done: team },
        { id: "tool", done: tool },
        { id: "knowledge", done: knowledge },
        { id: "invite", done: teammates },
        { id: "ask", done: asked },
      ],
    },
  };
}

/**
 * #1412 (ADR-0172): where the first run ends: the Room of the first team applied, else General, each only while the
 * Owner is an active member of it; `null` when neither (all skipped and General left), and Work opens at its home.
 */
async function landingRoomOf(
  deps: Pick<Deps, "db">,
  auth: AuthContext,
  teamTemplate: string | null,
): Promise<string | null> {
  const team = teamTemplate === null ? undefined : (await findActiveTeamRoom(deps.db, auth, teamTemplate))?.id;
  for (const roomId of [team, await findDefaultRoomId(deps.db, auth)]) {
    if (roomId === undefined) continue;
    const membership = await findMembership(deps.db, auth, roomId, auth.userId);
    if (membership?.status === "active") return roomId;
  }
  return null;
}

/** A change of the first run by its Owner, then the state it leaves. */
async function change(
  deps: Pick<Deps, "db" | "clock" | "logger">,
  auth: AuthContext,
  what: string,
  changeOf: (now: Date) => Parameters<typeof updateOnboarding>[2],
): Promise<Result<OnboardingView, OnboardingNotFound>> {
  if (!canSetUpWorkspace(auth)) return err({ code: "onboarding_not_found" });
  if (!(await updateOnboarding(deps.db, auth, changeOf(deps.clock.now()))))
    return err({ code: "onboarding_not_found" });
  // The step, never the description: it is the company's own text (as the Rooms' messages, kept out of logs).
  deps.logger.info("onboarding step done", { workspaceId: toPublicId("workspace", auth.workspaceId), step: what });
  return getOnboarding(deps, auth);
}

/**
 * The workspace step: what the company does, in one sentence or `null` to skip it; #1412 (ADR-0172): its area and,
 * when given, a new name for the workspace. `description` and `name` come trimmed by the contract.
 */
export async function answerCompanyStep(
  deps: Pick<Deps, "db" | "clock" | "logger">,
  auth: AuthContext,
  input: { description: string | null; area?: CompanyArea | null | undefined; name?: string | undefined },
): Promise<Result<OnboardingView, OnboardingNotFound>> {
  if (!canSetUpWorkspace(auth)) return err({ code: "onboarding_not_found" });
  const { name } = input;
  if (name !== undefined) {
    if (!(await findOnboarding(deps.db, auth))) return err({ code: "onboarding_not_found" });
    await updateWorkspaceName(deps.db, auth, name);
  }
  return change(deps, auth, input.description === null ? "company_skipped" : "company", (now) => ({
    companyDescription: input.description === "" ? null : input.description,
    ...(input.area === undefined ? {} : { companyArea: input.area }),
    companyAnsweredAt: now,
  }));
}

/** #1412 (ADR-0172): the knowledge step skipped; a file in the Company, a knowledge Connection or a Tool also ends it. */
export const finishKnowledgeStep = (deps: Pick<Deps, "db" | "clock" | "logger">, auth: AuthContext) =>
  change(deps, auth, "knowledge_skipped", (now) => ({ knowledgeStepDoneAt: now }));

/** The optional invite step left, whether the Owner invited someone or not. */
export const finishInviteStep = (deps: Pick<Deps, "db" | "clock" | "logger">, auth: AuthContext) =>
  change(deps, auth, "invite", (now) => ({ inviteStepDoneAt: now }));

/**
 * #1412 (ADR-0172): the plan step left, on the Trial or after the checkout. It never changes the plan: only the
 * provider's webhook does (ADR-0150).
 */
export const finishPlanStep = (deps: Pick<Deps, "db" | "clock" | "logger">, auth: AuthContext) =>
  change(deps, auth, "plan", (now) => ({ planStepDoneAt: now }));

/** The checklist closed for good; its rows are still done by the data. */
export const dismissChecklist = (deps: Pick<Deps, "db" | "clock" | "logger">, auth: AuthContext) =>
  change(deps, auth, "checklist_dismissed", (now) => ({ checklistDismissedAt: now }));

const DAY_SECONDS = 24 * 60 * 60;

/**
 * Whether the address's daily limit stops this attempt, or why sign-up refuses it, if either. The readable refusal comes
 * after the address is counted, so that an address trying again and again is held whatever the answer; the budget of
 * new Trials is counted in the creation's transaction, by the Trials given. Without an address (a request that did not
 * come through the proxy, as in development) only the refusal is read.
 */
async function overSignUpLimits(
  deps: Pick<Deps, "redis" | "signUpLimits">,
  clientIp: string | undefined,
  refusalOf: () => Promise<SignUpRefusal | { code: "already_in_workspace" } | undefined>,
): Promise<SignUpRefusal | { code: "already_in_workspace" } | { code: "signup_rate_limited" } | undefined> {
  if (clientIp) {
    // The hash keeps the network address out of Valkey's keys; the day is a window from the first attempt.
    const ip = createHash("sha256").update(clientIp).digest("hex");
    const attempts = await deps.redis.countInWindow(`signup-ip-limit:${ip}`, DAY_SECONDS);
    if (attempts.count > deps.signUpLimits.perIpPerDay) return { code: "signup_rate_limited" };
  }
  return refusalOf();
}
