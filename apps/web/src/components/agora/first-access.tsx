import type {
  BillingOverviewResponse,
  CompanyArea,
  OnboardingResponse,
  TeamTemplateListResponse,
} from "@agora/contracts";
import {
  BadgeCheck,
  Binoculars,
  BookOpen,
  ChartLine,
  Check,
  Code,
  Compass,
  FileUp,
  GitPullRequest,
  Handshake,
  Inbox,
  LifeBuoy,
  Lightbulb,
  ListChecks,
  type LucideIcon,
  Megaphone,
  PenLine,
  Plus,
  Search,
  Send,
  Settings2,
  Share2,
  Siren,
  Sparkles,
  Target,
} from "lucide-react";
import { type FormEvent, type ReactNode, useEffect, useId, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import {
  type ApiClient,
  answerCompanyStep,
  createTeam,
  fetchBillingOverview,
  fetchCollections,
  fetchOnboarding,
  fetchTeamTemplates,
  finishInviteStep,
  finishKnowledgeStep,
  finishPlanStep,
  inviteEmail,
  startPlanCheckout,
  uploadCollectionFile,
} from "@/lib/api.ts";
import { formatCredits } from "@/lib/credits.ts";
import { formatDate } from "@/lib/date-format.ts";
import { PLAN_NAME } from "@/lib/plan-names.ts";
import { TOOLS_PATH } from "@/lib/route.ts";
import { cn } from "@/lib/utils.ts";
import { InviteLink } from "./invite-link-dialog.tsx";

/** The steps the page asks, in order; the server says which one the workspace is at. */
type Step = Exclude<OnboardingResponse["step"], "done">;

const STEP_NUMBER: Record<Step, number> = { company: 1, team: 2, knowledge: 3, invite: 4, plan: 5 };

const AREAS: Array<{ id: CompanyArea; label: string }> = [
  { id: "support", label: "Support" },
  { id: "sales", label: "Sales" },
  { id: "marketing", label: "Marketing" },
  { id: "operations", label: "Operations" },
  { id: "product", label: "Product" },
  { id: "engineering", label: "Engineering" },
  { id: "other", label: "Other" },
];

/** The Lucide icons the team templates name; an unknown name falls back to a neutral one. */
const ICONS: Record<string, LucideIcon> = {
  "badge-check": BadgeCheck,
  binoculars: Binoculars,
  "book-open": BookOpen,
  "chart-line": ChartLine,
  code: Code,
  compass: Compass,
  "git-pull-request": GitPullRequest,
  handshake: Handshake,
  inbox: Inbox,
  "life-buoy": LifeBuoy,
  lightbulb: Lightbulb,
  "list-checks": ListChecks,
  megaphone: Megaphone,
  "pen-line": PenLine,
  plus: Plus,
  search: Search,
  send: Send,
  "settings-2": Settings2,
  "share-2": Share2,
  siren: Siren,
  target: Target,
};
const iconOf = (name: string) => ICONS[name] ?? Sparkles;

const SCRATCH = "scratch";
const FAILED = "Couldn't save. Try again.";

type Props = {
  client: ApiClient;
  /** The first run as the server reads it; the page shows its step, and nothing once it is done. */
  onboarding: OnboardingResponse;
  workspaceName: string;
  /** A step was answered or skipped: the first run as the server reads it now. */
  onAnswered: (onboarding: OnboardingResponse) => void;
  /** #1410: a team was written, so Work reads the agents again. */
  onTeamCreated?: () => void;
  /** The workspace's name changed, so Work reads the session again. */
  onRenamed?: () => void;
  onSignedOut: () => void;
  /** Opens a page of Work by its address. */
  go: (path: string) => void;
  /** Where the browser goes for the payment provider's checkout; the tests keep it in the page. */
  goTo?: (url: string) => void;
  /** What the address said on the way back from the checkout (ADR-0172): `success` or `canceled`. */
  checkoutOutcome?: string | null;
  /** Only the team step, from the checklist's "Create your team": no step count, and Skip leaves. */
  teamOnly?: { onLeave: () => void };
};

type Change = () => Promise<{ ok: true; value?: unknown } | { ok: false; failure: string; message?: string }>;

/**
 * #1412 (ADR-0172, amends ADR-0121): the first run of a new workspace, a page of its own before Work, for its Owner.
 * Five steps: the workspace, the teams, what the agents know, the people, and the plan. Each answer is saved on the
 * server, which decides the step from the workspace's data, so a reload or another device resumes it; every step can be
 * skipped, and the skip is kept.
 */
export function FirstAccess(props: Props) {
  const { client, onboarding, onAnswered, teamOnly } = props;
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const step = onboarding.step;

  /** Runs a step's change, then hands on the first run the server reads, from the answer or read again. */
  async function save(change: Change, readAgain = false) {
    setSubmitting(true);
    setError(null);
    const changed = await change();
    if (!changed.ok) {
      setSubmitting(false);
      if (changed.failure === "unauthenticated") props.onSignedOut();
      else setError(changed.failure === "refused" && changed.message ? changed.message : FAILED);
      return false;
    }
    const answer = readAgain ? await fetchOnboarding(client) : { ok: true as const, value: changed.value };
    setSubmitting(false);
    if (!answer.ok || !isOnboarding(answer.value)) {
      setError(FAILED);
      return false;
    }
    onAnswered(answer.value);
    return true;
  }

  if (step === "done") return null;
  const shared = { client, submitting, error, save };
  return (
    <div className="flex min-h-svh flex-col bg-background text-foreground">
      <header className="flex items-center gap-3 border-b border-border px-4 py-3 sm:px-7">
        <span className="text-base font-semibold">Agora</span>
        <span className="text-13 text-muted-foreground">{props.workspaceName}</span>
        {!teamOnly && (
          <span className="ml-auto text-xs text-muted-foreground" aria-live="polite">
            Step {STEP_NUMBER[step]} of 5
          </span>
        )}
      </header>
      {!teamOnly && (
        <div aria-hidden className="h-1 bg-muted">
          <div className="h-1 bg-primary" style={{ width: `${(STEP_NUMBER[step] / 5) * 100}%` }} />
        </div>
      )}
      <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col px-4 py-8 sm:py-12">
        {step === "company" && (
          <CompanyStep {...shared} workspaceName={props.workspaceName} onRenamed={props.onRenamed} />
        )}
        {step === "team" && (
          <TeamStep
            {...shared}
            area={onboarding.companyArea}
            onTeamCreated={props.onTeamCreated}
            onLeave={teamOnly?.onLeave}
          />
        )}
        {step === "knowledge" && <KnowledgeStep {...shared} teamTemplate={onboarding.teamTemplate} go={props.go} />}
        {step === "invite" && <InviteStep {...shared} />}
        {step === "plan" && (
          <PlanStep
            {...shared}
            onSignedOut={props.onSignedOut}
            goTo={props.goTo ?? ((url) => window.location.assign(url))}
            checkoutOutcome={props.checkoutOutcome ?? null}
          />
        )}
      </main>
    </div>
  );
}

const isOnboarding = (value: unknown): value is OnboardingResponse =>
  typeof value === "object" && value !== null && "step" in value;

type StepProps = {
  client: ApiClient;
  submitting: boolean;
  error: string | null;
  save: (change: Change, readAgain?: boolean) => Promise<boolean>;
};

/** The frame every step shares: the title, the body, and Skip beside the main action. */
function StepFrame({
  title,
  description,
  submitLabel,
  submitDisabled = false,
  onSubmit,
  skipLabel = "Skip",
  onSkip,
  submitting,
  error,
  children,
}: {
  title: string;
  description: string;
  submitLabel: string;
  submitDisabled?: boolean;
  onSubmit: () => void;
  skipLabel?: string;
  onSkip: (() => void) | null;
  submitting: boolean;
  error: string | null;
  children: ReactNode;
}) {
  const titleId = useId();
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!submitting && !submitDisabled) onSubmit();
  }
  return (
    <form aria-labelledby={titleId} onSubmit={submit} noValidate className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <h1 id={titleId} className="text-26 leading-9 font-semibold tracking-tight">
          {title}
        </h1>
        <p className="text-sm leading-normal text-muted-foreground">{description}</p>
      </div>
      <div className="flex flex-col gap-4">{children}</div>
      <div className="flex flex-col gap-4">
        <Separator />
        {error !== null && (
          <p role="alert" className="text-13 leading-5 text-destructive">
            {error}
          </p>
        )}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          {onSkip !== null && (
            <Button type="button" variant="outline" onClick={onSkip} disabled={submitting}>
              {skipLabel}
            </Button>
          )}
          <Button type="submit" disabled={submitting || submitDisabled}>
            {submitting && <Spinner aria-hidden="true" />}
            {submitLabel}
          </Button>
        </div>
      </div>
    </form>
  );
}

function CompanyStep({
  client,
  submitting,
  error,
  save,
  workspaceName,
  onRenamed,
}: StepProps & { workspaceName: string; onRenamed?: (() => void) | undefined }) {
  const [name, setName] = useState(workspaceName);
  const [area, setArea] = useState<CompanyArea | null>(null);
  const [description, setDescription] = useState("");
  const renamed = name.trim() !== "" && name.trim() !== workspaceName;

  function submit() {
    void save(() =>
      answerCompanyStep(client, {
        description: description.trim() === "" ? null : description.trim(),
        area,
        ...(renamed ? { name: name.trim() } : {}),
      }),
    ).then((saved) => {
      if (saved && renamed) onRenamed?.();
    });
  }

  return (
    <StepFrame
      title="Your workspace"
      description="Tell your agents about your company, so they answer with the right context."
      submitLabel="Continue"
      submitDisabled={name.trim() === ""}
      onSubmit={submit}
      onSkip={() => void save(() => answerCompanyStep(client, { description: null }))}
      submitting={submitting}
      error={error}
    >
      <Field className="gap-2">
        <FieldLabel htmlFor="first-access-name" className="text-13 leading-5 font-normal">
          Workspace name
        </FieldLabel>
        <Input
          id="first-access-name"
          value={name}
          onChange={(event) => setName(event.target.value)}
          maxLength={80}
          readOnly={submitting}
        />
      </Field>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 text-13 leading-5">What does your team work on?</legend>
        <div className="flex flex-wrap gap-2">
          {AREAS.map((option) => (
            <label
              key={option.id}
              className={cn(
                "flex cursor-pointer items-center rounded-full border border-border px-3 py-1.5 text-13 has-[:focus-visible]:ring-3 has-[:focus-visible]:ring-ring/50",
                area === option.id ? "border-primary bg-accent text-accent-foreground" : "hover:bg-muted",
              )}
            >
              <input
                type="radio"
                name="company-area"
                value={option.id}
                checked={area === option.id}
                onChange={() => setArea(option.id)}
                disabled={submitting}
                className="sr-only"
              />
              {option.label}
            </label>
          ))}
        </div>
      </fieldset>
      <Field className="gap-2">
        <FieldLabel htmlFor="first-access-description" className="text-13 leading-5 font-normal">
          What does your company do?
        </FieldLabel>
        <Textarea
          id="first-access-description"
          value={description}
          onChange={(event) => setDescription(event.target.value.replace(/[\r\n]+/g, " "))}
          placeholder="e.g. We sell solar panels to farms in Brazil."
          maxLength={300}
          readOnly={submitting}
          aria-describedby="first-access-description-hint"
          className="min-h-20 text-sm"
        />
        <FieldDescription id="first-access-description-hint" className="text-xs leading-normal">
          One sentence is enough. Your team's agents start with it.
        </FieldDescription>
      </Field>
    </StepFrame>
  );
}

type Templates = TeamTemplateListResponse | "loading" | "failed";

/** The team templates of the catalog, read once for a step. */
function useTemplates(client: ApiClient) {
  const [templates, setTemplates] = useState<Templates>("loading");
  useEffect(() => {
    const controller = new AbortController();
    void fetchTeamTemplates(client, controller.signal).then((result) => {
      if (!controller.signal.aborted) setTemplates(result.ok ? result.value : "failed");
    });
    return () => controller.abort();
  }, [client]);
  return templates;
}

function TeamStep({
  client,
  submitting,
  error,
  save,
  area,
  onTeamCreated,
  onLeave,
}: StepProps & {
  area: CompanyArea | null;
  onTeamCreated?: (() => void) | undefined;
  onLeave?: (() => void) | undefined;
}) {
  const templates = useTemplates(client);
  const [chosen, setChosen] = useState<string[] | null>(null);
  const teams = typeof templates === "object" ? templates.templates.filter((team) => team.id !== SCRATCH) : [];
  // The area's team comes chosen; without one, the first of the catalog.
  const initial = (teams.find((team) => team.id === area) ?? teams[0])?.id;
  const picked = chosen ?? (initial === undefined ? [] : [initial]);

  function toggle(id: string) {
    setChosen(picked.includes(id) ? picked.filter((each) => each !== id) : [...picked, id]);
  }

  /** Each team in turn, the first chosen first: it is the team whose Room the first run ends in. */
  function apply(ids: string[]) {
    void save(async () => {
      for (const id of ids) {
        const created = await createTeam(client, id);
        if (!created.ok) return created;
      }
      return { ok: true };
    }, true).then((saved) => {
      if (saved && !ids.includes(SCRATCH)) onTeamCreated?.();
      if (saved) onLeave?.();
    });
  }

  const canCreate = typeof templates === "object" && templates.canCreate;
  return (
    <StepFrame
      title="Your team"
      description="Pick one or more ready teams of agents. Each gets a Room of its own with you, and you can edit them anytime in the Library."
      submitLabel={picked.length > 1 ? `Create ${picked.length} teams` : "Create team"}
      submitDisabled={!canCreate || picked.length === 0}
      onSubmit={() => apply(picked)}
      skipLabel={onLeave ? "Not now" : "Start from scratch"}
      onSkip={onLeave ?? (() => apply([SCRATCH]))}
      submitting={submitting}
      error={error}
    >
      {templates === "loading" && (
        <p role="status" className="text-13 leading-5 text-muted-foreground">
          Loading teams…
        </p>
      )}
      {templates === "failed" && (
        <p role="alert" className="text-13 leading-5 text-destructive">
          Couldn't load the teams. You can start from scratch and create agents later.
        </p>
      )}
      {typeof templates === "object" && (
        <div className="flex flex-col gap-3">
          {!templates.canCreate && (
            <p className="text-13 leading-5 text-muted-foreground">
              Only Owners, and people they allow, can create agents in this workspace.
            </p>
          )}
          <fieldset className="grid gap-2 sm:grid-cols-2">
            <legend className="sr-only">Team templates</legend>
            {teams.map((team) => {
              const Icon = iconOf(team.icon);
              const selected = picked.includes(team.id);
              return (
                <button
                  key={team.id}
                  type="button"
                  aria-pressed={selected}
                  disabled={!templates.canCreate || submitting}
                  onClick={() => toggle(team.id)}
                  className={cn(
                    "flex flex-col items-start gap-1.5 rounded-lg border border-border p-3 text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50",
                    selected ? "border-primary bg-accent" : "hover:bg-muted",
                  )}
                >
                  <span className="flex w-full items-center gap-2 font-medium">
                    <Icon aria-hidden className="size-4" />
                    <span className="flex-1">{team.name}</span>
                    {selected && <Check aria-hidden className="size-4" />}
                  </span>
                  <span className="text-13 leading-5 text-muted-foreground">{team.description}</span>
                  {team.agents.length > 0 && (
                    <span className="text-xs leading-normal text-muted-foreground">
                      {team.agents.map((agent) => agent.name).join(" · ")}
                    </span>
                  )}
                  {team.suggestedTools.length > 0 && (
                    <span className="text-xs leading-normal text-muted-foreground">
                      Works well with {team.suggestedTools.join(", ")}
                    </span>
                  )}
                </button>
              );
            })}
          </fieldset>
        </div>
      )}
    </StepFrame>
  );
}

function KnowledgeStep({
  client,
  submitting,
  error,
  save,
  teamTemplate,
  go,
}: StepProps & { teamTemplate: string | null; go: (path: string) => void }) {
  const templates = useTemplates(client);
  const [companyId, setCompanyId] = useState<string | null>(null);
  const [uploaded, setUploaded] = useState<string[]>([]);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void fetchCollections(client, controller.signal).then((result) => {
      if (controller.signal.aborted || !result.ok) return;
      setCompanyId(result.value.collections.find((collection) => collection.isCompany === true)?.id ?? null);
    });
    return () => controller.abort();
  }, [client]);

  const tools =
    typeof templates === "object"
      ? (templates.templates.find((team) => team.id === teamTemplate)?.suggestedTools ?? [])
      : [];

  async function upload(file: File) {
    if (companyId === null) return;
    setUploading(true);
    setUploadError(null);
    const sent = await uploadCollectionFile(client, companyId, file);
    setUploading(false);
    if (sent.ok) setUploaded((names) => [...names, sent.value.name]);
    else setUploadError(sent.failure === "refused" && sent.message ? sent.message : "Couldn't upload the file.");
  }

  const finish = () => void save(() => finishKnowledgeStep(client));
  return (
    <StepFrame
      title="What your agents know"
      description="Give your agents something to read: a document about your company, or one of the tools your team uses."
      submitLabel="Continue"
      submitDisabled={uploaded.length === 0}
      onSubmit={finish}
      onSkip={finish}
      submitting={submitting || uploading}
      error={error}
    >
      {companyId !== null && (
        <Field className="gap-2 rounded-lg border border-border p-4">
          <FieldLabel htmlFor="first-access-file" className="flex items-center gap-2 text-13 leading-5 font-medium">
            <FileUp aria-hidden className="size-4" />
            Upload a file to Company
          </FieldLabel>
          <FieldDescription className="text-xs leading-normal">
            Every agent of the workspace reads the Company Collection. PDF, Word, PowerPoint, Markdown, text or CSV.
          </FieldDescription>
          <Input
            id="first-access-file"
            type="file"
            accept=".pdf,.docx,.pptx,.md,.txt,.csv"
            disabled={uploading || submitting}
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) void upload(file);
              event.target.value = "";
            }}
          />
          {uploading && (
            <p role="status" className="text-13 text-muted-foreground">
              Uploading…
            </p>
          )}
          {uploadError !== null && (
            <p role="alert" className="text-13 text-destructive">
              {uploadError}
            </p>
          )}
          {uploaded.map((name) => (
            <p key={name} className="flex items-center gap-2 text-13">
              <Check aria-hidden className="size-4" />
              {name} is in Company.
            </p>
          ))}
        </Field>
      )}
      {tools.length > 0 && (
        <section
          aria-labelledby="first-access-tools"
          className="flex flex-col gap-2 rounded-lg border border-border p-4"
        >
          <h2 id="first-access-tools" className="text-13 leading-5 font-medium">
            Tools your team works with
          </h2>
          <ul className="flex flex-col gap-2">
            {tools.map((tool) => (
              <li key={tool} className="flex items-center justify-between gap-3 text-13">
                {tool}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  aria-label={`Connect ${tool}`}
                  onClick={() => go(TOOLS_PATH)}
                >
                  Connect
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </StepFrame>
  );
}

function InviteStep({ client, submitting, error, save }: StepProps) {
  const [email, setEmail] = useState("");
  // `link` is set when the email did not go out (no provider, or the provider refused it): the Owner shares it instead.
  const [sent, setSent] = useState<Array<{ email: string; link: string | null }>>([]);
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [inviting, setInviting] = useState(false);

  async function invite() {
    const address = email.trim();
    if (address === "") return;
    setInviting(true);
    setInviteError(null);
    const result = await inviteEmail(client, address);
    setInviting(false);
    if (result.ok) {
      const { link } = result.value;
      setSent((list) => [...list.filter((entry) => entry.email !== address), { email: address, link }]);
      setEmail("");
    } else setInviteError(result.failure === "refused" ? result.message : "Couldn't send the invite. Try again.");
  }

  const finish = () => void save(() => finishInviteStep(client));
  return (
    <StepFrame
      title="Invite your teammates"
      description="Agora works best with your team. Invite people now or later from People."
      submitLabel="Continue"
      onSubmit={finish}
      onSkip={finish}
      submitting={submitting}
      error={error}
    >
      <Field className="gap-2">
        <FieldLabel htmlFor="invite-email" className="text-13 leading-5 font-normal">
          Email
        </FieldLabel>
        <div className="flex gap-2">
          <Input
            id="invite-email"
            type="email"
            value={email}
            onChange={(event) => {
              setEmail(event.target.value);
              setInviteError(null);
            }}
            onKeyDown={(event) => {
              if (event.key !== "Enter") return;
              event.preventDefault();
              void invite();
            }}
            placeholder="name@company.com"
            autoComplete="off"
            aria-invalid={inviteError !== null}
            aria-describedby="invite-email-hint"
            readOnly={inviting || submitting}
          />
          <Button type="button" variant="outline" onClick={() => void invite()} disabled={inviting || submitting}>
            {inviting && <Spinner aria-hidden="true" />}
            Send invite
          </Button>
        </div>
        <FieldDescription
          id="invite-email-hint"
          role={inviteError === null ? undefined : "alert"}
          className={cn("text-xs leading-normal", inviteError !== null && "text-destructive")}
        >
          {inviteError ?? "They get an email with a link to join this workspace."}
        </FieldDescription>
        {sent.length > 0 && (
          <ul aria-label="Invited" className="flex flex-col gap-1 text-13 leading-5">
            {sent.map(({ email: address, link }) =>
              link === null ? (
                <li key={address} className="flex items-center gap-2">
                  <Check aria-hidden className="size-4" />
                  Invite sent to {address}
                </li>
              ) : (
                // Keyed by the link: sending again makes a new token, and the copy state of the old one must not carry over.
                <InviteLink key={link} email={address} link={link} />
              ),
            )}
          </ul>
        )}
      </Field>
    </StepFrame>
  );
}

type Overview = BillingOverviewResponse;
type PaidPlan = NonNullable<Overview["payments"]>["plans"][number]["plan"];

const dollars = (cents: number) => `$${(cents / 100).toLocaleString("en-US")}`;
const paidPlan = (overview: Overview) => overview.plan !== "trial" && overview.plan !== "internal";

/**
 * The plan step: the Trial first ("Continue on Trial" is the default), then the plans the checkout sells. Back from the
 * checkout, it tells apart a payment still waiting for the provider's webhook, a confirmed one and a canceled checkout;
 * only the webhook changes the plan (ADR-0150, ADR-0172).
 */
function PlanStep({
  client,
  submitting,
  error,
  save,
  onSignedOut,
  goTo,
  checkoutOutcome,
}: StepProps & { onSignedOut: () => void; goTo: (url: string) => void; checkoutOutcome: string | null }) {
  const [overview, setOverview] = useState<Overview | "loading" | "failed">("loading");
  const [reads, setReads] = useState(0);
  const [opening, setOpening] = useState<PaidPlan | null>(null);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);

  useEffect(() => {
    void reads;
    const controller = new AbortController();
    void fetchBillingOverview(client, controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      if (!result.ok && result.failure === "unauthenticated") onSignedOut();
      setOverview(result.ok ? result.value : "failed");
    });
    return () => controller.abort();
  }, [client, onSignedOut, reads]);

  async function choose(plan: PaidPlan) {
    setOpening(plan);
    setCheckoutError(null);
    const started = await startPlanCheckout(client, plan, "onboarding");
    if (started.ok) {
      goTo(started.value.url);
      return;
    }
    setOpening(null);
    setCheckoutError("Couldn't open the checkout. Try again.");
  }

  const returned = checkoutOutcome === "success";
  const confirmed = typeof overview === "object" && paidPlan(overview);
  return (
    <StepFrame
      title="Choose how to continue"
      description="Your workspace starts on a free Trial. Keep it, or choose a plan now; you can change it anytime in Manage → Billing."
      submitLabel={returned || confirmed ? "Continue" : "Continue on Trial"}
      onSubmit={() => void save(() => finishPlanStep(client, returned || confirmed ? "checkout" : "trial"))}
      onSkip={null}
      submitting={submitting || opening !== null}
      error={error ?? checkoutError}
    >
      {checkoutOutcome === "canceled" && (
        <p role="status" className="rounded-lg border border-border px-4 py-3 text-13">
          Checkout canceled. You're still on the Trial.
        </p>
      )}
      {typeof overview === "object" && returned && !confirmed && (
        <div
          role="status"
          className="flex flex-wrap items-center gap-3 rounded-lg border border-border px-4 py-3 text-13"
        >
          <span className="flex-1">
            Payment received. Waiting for the payment provider to confirm it; your plan changes as soon as it does.
          </span>
          <Button type="button" variant="outline" size="sm" onClick={() => setReads((count) => count + 1)}>
            Check again
          </Button>
        </div>
      )}
      {typeof overview === "object" && confirmed && (
        <p role="status" className="rounded-lg border border-border px-4 py-3 text-13">
          Payment confirmed. You're on {PLAN_NAME[overview.plan]}.
        </p>
      )}
      {overview === "loading" && (
        <p role="status" className="text-13 text-muted-foreground">
          Loading plans…
        </p>
      )}
      {overview === "failed" && (
        <p role="alert" className="text-13 text-destructive">
          Couldn't load the plans. You can continue on the Trial and choose a plan later in Manage → Billing.
        </p>
      )}
      {typeof overview === "object" && !confirmed && <TrialCard overview={overview} />}
      {typeof overview === "object" &&
        !confirmed &&
        (overview.payments === null ? (
          <p className="text-13 text-muted-foreground">
            Plans aren't sold in the app here yet. To choose a plan later, contact the Agora team.
          </p>
        ) : (
          <ul aria-label="Plans" className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            {overview.payments.plans.map((offer) => (
              <li key={offer.plan} className="flex flex-col gap-2 rounded-lg border border-border p-3">
                <span className="text-sm font-medium">{PLAN_NAME[offer.plan]}</span>
                <span className="text-13 text-muted-foreground">
                  {dollars(offer.monthlyPriceUsdCents)} a month, {offer.credits.toLocaleString("en-US")} credits
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={opening !== null || submitting}
                  aria-label={`Choose ${PLAN_NAME[offer.plan]}`}
                  onClick={() => void choose(offer.plan)}
                >
                  {opening === offer.plan && <Spinner aria-hidden="true" />}
                  Choose
                </Button>
              </li>
            ))}
          </ul>
        ))}
    </StepFrame>
  );
}

function TrialCard({ overview }: { overview: Overview }) {
  const ends = overview.cycle === null ? null : formatDate(new Date(overview.cycle.endsAt));
  return (
    <section aria-label="Trial" className="flex flex-col gap-1 rounded-lg border border-primary bg-accent p-4">
      <span className="flex items-center gap-2 text-sm font-medium text-accent-foreground">
        Trial
        <Badge variant="secondary">Current</Badge>
      </span>
      <span className="text-13 text-accent-foreground">
        {formatCredits(overview.credits.cycleGrantedMillicredits)} credits, no card needed.
        {ends === null ? "" : ` Trial ends on ${ends}.`}
      </span>
    </section>
  );
}
