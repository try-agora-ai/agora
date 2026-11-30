import type { OnboardingResponse, TeamTemplateListResponse } from "@agora/contracts";
import {
  BadgeCheck,
  Binoculars,
  BookOpen,
  ChartLine,
  Check,
  Code,
  Compass,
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
import { type FormEvent, type ReactNode, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import {
  type ApiClient,
  answerCompanyStep,
  createTeam,
  fetchOnboarding,
  fetchTeamTemplates,
  finishInviteStep,
  inviteEmail,
} from "@/lib/api.ts";
import { cn } from "@/lib/utils.ts";
import { DialogCloseButton, DialogSurface } from "./dialog-surface.tsx";
import { InviteLink } from "./invite-link-dialog.tsx";

/** The steps the dialog asks, in order; the server says which one the workspace is at. */
type OnboardingDialogStep = "company" | "team" | "invite";

type Props = {
  client: ApiClient;
  step: OnboardingDialogStep;
  /** The step was answered or skipped: the setup as the server reads it now. */
  onAnswered: (onboarding: OnboardingResponse) => void;
  /** #1410: the team was written into a Room of its own; its id, `null` when the person cannot open it. */
  onTeamCreated?: (roomId: string | null) => void;
  /** The X or Esc: the dialog leaves for now, and comes back on the next visit at the same step. */
  onClose: () => void;
};

const STEP_NUMBER: Record<OnboardingDialogStep, number> = { company: 1, team: 2, invite: 3 };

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

const FAILED = "Couldn't save. Try again.";

/**
 * Launch pack (ADR-0121): the first run of a new workspace, on Overlay / Dialog (Medium). Three short steps: what the
 * company does, a ready team, and invites. Each answer is saved on the server, which decides the step: closing the
 * dialog leaves it where it is, and the next visit opens it there again. "Skip" answers the step with nothing.
 */
export function OnboardingDialog({ client, step, onAnswered, onTeamCreated, onClose }: Props) {
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /** Runs a step's change, then reads the setup again, since a team or an invite moves the step by data. */
  async function save(change: () => Promise<{ ok: boolean; failure?: string; message?: string }>) {
    setSubmitting(true);
    setError(null);
    const changed = await change();
    if (!changed.ok) {
      setSubmitting(false);
      setError(changed.failure === "refused" && changed.message ? changed.message : FAILED);
      return false;
    }
    const read = await fetchOnboarding(client);
    setSubmitting(false);
    if (!read.ok) {
      setError(FAILED);
      return false;
    }
    onAnswered(read.value);
    return true;
  }

  return (
    <Dialog open onOpenChange={(next) => !next && !submitting && onClose()}>
      <DialogSurface size="medium" className="max-h-[85dvh] grid-rows-[minmax(0,1fr)] gap-0 overflow-hidden">
        {step === "company" && <CompanyStep submitting={submitting} error={error} save={save} client={client} />}
        {step === "team" && (
          <TeamStep submitting={submitting} error={error} save={save} client={client} onTeamCreated={onTeamCreated} />
        )}
        {step === "invite" && <InviteStep submitting={submitting} error={error} save={save} client={client} />}
        <DialogCloseButton disabled={submitting} />
      </DialogSurface>
    </Dialog>
  );
}

type StepProps = {
  client: ApiClient;
  submitting: boolean;
  error: string | null;
  save: (change: () => Promise<{ ok: boolean; failure?: string; message?: string }>) => Promise<boolean>;
};

/** The frame every step shares: "Step n of 3", the title, the body, and Skip beside the main action. */
function StepFrame({
  step,
  title,
  description,
  submitLabel,
  submitDisabled = false,
  onSubmit,
  onSkip,
  submitting,
  error,
  children,
}: {
  step: OnboardingDialogStep;
  title: string;
  description: string;
  submitLabel: string;
  submitDisabled?: boolean;
  onSubmit: () => void;
  onSkip: () => void;
  submitting: boolean;
  error: string | null;
  children: ReactNode;
}) {
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!submitting && !submitDisabled) onSubmit();
  }
  return (
    <form
      aria-label={title}
      onSubmit={submit}
      noValidate
      className="grid min-h-0 grid-rows-[auto_minmax(0,1fr)_auto] gap-5"
    >
      <DialogHeader className="gap-1.5 pr-8">
        <p className="text-xs leading-normal text-muted-foreground">Step {STEP_NUMBER[step]} of 3</p>
        <DialogTitle className="text-base leading-6 font-semibold">{title}</DialogTitle>
        <DialogDescription className="leading-normal">{description}</DialogDescription>
      </DialogHeader>
      <div className="min-h-0 overflow-y-auto">{children}</div>
      <div className="flex flex-col gap-4">
        <Separator />
        {error !== null && (
          <p role="alert" className="text-13 leading-5 text-destructive">
            {error}
          </p>
        )}
        <DialogFooter className="m-0 flex-row items-center rounded-none border-0 bg-transparent p-0 sm:justify-end">
          <Button type="button" variant="outline" onClick={onSkip} disabled={submitting}>
            Skip
          </Button>
          <Button type="submit" disabled={submitting || submitDisabled}>
            {submitting && <Spinner aria-hidden="true" />}
            {submitLabel}
          </Button>
        </DialogFooter>
      </div>
    </form>
  );
}

function CompanyStep({ client, submitting, error, save }: StepProps) {
  const [description, setDescription] = useState("");
  return (
    <StepFrame
      step="company"
      title="Welcome to Agora"
      description="Tell your agents what your company does, so they answer with the right context."
      submitLabel="Continue"
      submitDisabled={description.trim() === ""}
      onSubmit={() => void save(() => answerCompanyStep(client, description.trim()))}
      onSkip={() => void save(() => answerCompanyStep(client, null))}
      submitting={submitting}
      error={error}
    >
      <Field className="gap-2">
        <FieldLabel htmlFor="company-description" className="text-13 leading-5 font-normal">
          What does your company do?
        </FieldLabel>
        <Textarea
          id="company-description"
          value={description}
          onChange={(event) => setDescription(event.target.value.replace(/[\r\n]+/g, " "))}
          placeholder="e.g. We sell solar panels to farms in Brazil."
          maxLength={300}
          readOnly={submitting}
          aria-describedby="company-description-hint"
          className="min-h-20 text-sm"
        />
        <FieldDescription id="company-description-hint" className="text-xs leading-normal">
          One sentence is enough. Your team's agents start with it.
        </FieldDescription>
      </Field>
    </StepFrame>
  );
}

type Templates = TeamTemplateListResponse | "loading" | "failed";

function TeamStep({
  client,
  submitting,
  error,
  save,
  onTeamCreated,
}: StepProps & { onTeamCreated?: ((roomId: string | null) => void) | undefined }) {
  const [templates, setTemplates] = useState<Templates>("loading");
  const [chosen, setChosen] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void fetchTeamTemplates(client, controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      setTemplates(result.ok ? result.value : "failed");
      if (result.ok) setChosen(result.value.templates[0]?.id ?? null);
    });
    return () => controller.abort();
  }, [client]);

  function apply(templateId: string) {
    let roomId: string | null = null;
    void save(async () => {
      const created = await createTeam(client, templateId);
      if (created.ok) roomId = created.value.roomId;
      return created;
    }).then((saved) => {
      if (saved && templateId !== "scratch") onTeamCreated?.(roomId);
    });
  }

  const canCreate = typeof templates === "object" && templates.canCreate;
  return (
    <StepFrame
      step="team"
      title="Start with a ready team"
      description="Pick a team of agents. They get a Room of their own with you, and you can edit them anytime in the Library."
      submitLabel="Create team"
      submitDisabled={!canCreate || chosen === null}
      onSubmit={() => chosen !== null && apply(chosen)}
      onSkip={() => apply("scratch")}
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
          Couldn't load the teams. You can skip this step and create agents later.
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
            {templates.templates.map((template) => {
              const Icon = iconOf(template.icon);
              const selected = chosen === template.id;
              return (
                <button
                  key={template.id}
                  type="button"
                  aria-pressed={selected}
                  disabled={!templates.canCreate || submitting}
                  onClick={() => setChosen(template.id)}
                  className={cn(
                    "flex flex-col items-start gap-1.5 rounded-lg border border-border p-3 text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50",
                    selected ? "border-primary bg-accent" : "hover:bg-muted",
                  )}
                >
                  <span className="flex w-full items-center gap-2 font-medium">
                    <Icon aria-hidden className="size-4" />
                    <span className="flex-1">{template.name}</span>
                    {selected && <Check aria-hidden className="size-4" />}
                  </span>
                  <span className="text-13 leading-5 text-muted-foreground">{template.description}</span>
                  {template.agents.length > 0 && (
                    <span className="text-xs leading-normal text-muted-foreground">
                      {template.agents.map((agent) => agent.name).join(" · ")}
                    </span>
                  )}
                  {template.suggestedTools.length > 0 && (
                    <span className="text-xs leading-normal text-muted-foreground">
                      Works well with {template.suggestedTools.join(", ")}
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

  return (
    <StepFrame
      step="invite"
      title="Invite your teammates"
      description="Agora works best with your team. Invite people now or later from People."
      submitLabel="Finish"
      onSubmit={() => void save(() => finishInviteStep(client))}
      onSkip={() => void save(() => finishInviteStep(client))}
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
