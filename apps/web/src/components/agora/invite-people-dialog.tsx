import { InviteBody } from "@agora/contracts";
import { CircleAlert, Info, RefreshCw } from "lucide-react";
import { type KeyboardEvent, useId, useRef, useState } from "react";
import { FieldDescription } from "@/components/ui/field";
import { cn } from "@/lib/utils.ts";
import { EmailChip } from "./email-chip.tsx";
import { FormDialog } from "./form-dialog.tsx";
import { InviteLinkDialog } from "./invite-link-dialog.tsx";

/** How inviting one email went. `not-emailed`: the invite exists, but its email did not go out. */
export type InviteOutcome =
  | { kind: "sent" }
  | { kind: "not-emailed"; link: string }
  | { kind: "already-a-member" }
  | { kind: "failed" }
  | { kind: "signed-out" };

type Props = {
  open: boolean;
  onClose: () => void;
  workspaceName: string;
  /** The addresses of the people already in the workspace, refused before sending. */
  memberEmails: string[];
  /** The addresses with a pending invite, which a new invite renews. */
  pendingEmails: string[];
  invite: (email: string) => Promise<InviteOutcome>;
  /** At least one invite went out: the list behind the dialog is out of date. */
  onInvited: () => void;
};

/** One typed address: `email` is the address the API would read, or `null` when it is not one. */
type Chip = { typed: string; email: string | null };

const SEPARATORS = /[\s,;]+/;

function chipOf(typed: string): Chip {
  // The same rule the API applies to an invited address.
  const parsed = InviteBody.shape.email.safeParse(typed);
  return { typed, email: parsed.success ? parsed.data : null };
}

const plural = (count: number, one: string, many: string) => (count === 1 ? one : many);

/**
 * pen.dev: Manage / Members / Invite people (`invite-dialog.pen`), on Overlay / Dialog (Kind=Form, Size=Medium).
 * Founder's decision pending (#123, question 1): nothing is sent while an address is refused.
 */
export function InvitePeopleDialog({
  open,
  onClose,
  workspaceName,
  memberEmails,
  pendingEmails,
  invite,
  onInvited,
}: Props) {
  const fieldId = useId();
  const hintId = useId();
  const field = useRef<HTMLInputElement>(null);
  const [emptyError, setEmptyError] = useState(false);
  const [chips, setChips] = useState<Chip[]>([]);
  const [text, setText] = useState("");
  const [refusedAsMembers, setRefusedAsMembers] = useState<string[]>([]);
  const [sendError, setSendError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [links, setLinks] = useState<Array<{ email: string; link: string }>>([]);

  const stateOf = (chip: Chip) => {
    if (chip.email === null) return "incomplete" as const;
    if (memberEmails.includes(chip.email) || refusedAsMembers.includes(chip.email)) return "member" as const;
    return pendingEmails.includes(chip.email) ? ("resend" as const) : ("new" as const);
  };
  const refused = chips.filter((chip) => ["incomplete", "member"].includes(stateOf(chip)));
  const sendable = chips.flatMap((chip) => (chip.email !== null && !refused.includes(chip) ? [chip.email] : []));

  function close() {
    setEmptyError(false);
    setChips([]);
    setText("");
    setRefusedAsMembers([]);
    setSendError(null);
    setLinks([]);
    onClose();
  }

  function add(typed: string[]) {
    setChips((current) => {
      const next = [...current];
      for (const chip of typed.filter(Boolean).map(chipOf)) {
        if (!next.some((other) => (other.email ?? other.typed) === (chip.email ?? chip.typed))) next.push(chip);
      }
      return next;
    });
  }

  function change(value: string) {
    setEmptyError(false);
    const parts = value.split(SEPARATORS);
    // The last part is still being typed, unless a separator follows it.
    const rest = parts.pop() ?? "";
    add(parts);
    setText(rest);
  }

  function commit() {
    add([text.trim()]);
    setText("");
  }

  function keyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Enter" && text.trim() !== "") {
      event.preventDefault();
      commit();
    } else if (event.key === "Backspace" && text === "") {
      setChips((current) => current.slice(0, -1));
    }
  }

  async function send() {
    if (chips.length === 0) {
      setEmptyError(true);
      field.current?.focus();
      return;
    }
    setSubmitting(true);
    setSendError(null);
    const notEmailed: Array<{ email: string; link: string }> = [];
    const done: string[] = [];
    let failed = false;
    for (const email of sendable) {
      const outcome = await invite(email);
      if (outcome.kind === "signed-out") return;
      if (outcome.kind === "sent") done.push(email);
      else if (outcome.kind === "not-emailed") {
        done.push(email);
        notEmailed.push({ email, link: outcome.link });
      } else if (outcome.kind === "already-a-member") setRefusedAsMembers((current) => [...current, email]);
      else failed = true;
    }
    setSubmitting(false);
    setChips((current) => current.filter((chip) => chip.email === null || !done.includes(chip.email)));
    if (done.length > 0) onInvited();
    if (failed) setSendError("The invites weren't sent. Check your connection and try again.");
    // The links of the invites already made come first, even when others failed: they are not shown again.
    if (notEmailed.length > 0) setLinks(notEmailed);
    else if (!failed && done.length === sendable.length) close();
  }

  const count = sendable.length;
  const messages = chips.flatMap((chip) => {
    const state = stateOf(chip);
    if (state === "incomplete") return [{ kind: "error", text: `${chip.typed} isn't a full email address.` }];
    if (state === "member") return [{ kind: "error", text: `${chip.email} is already in ${workspaceName}.` }];
    if (state === "resend") {
      return [
        { kind: "resend", text: `${chip.email} already has a pending invite. It will be sent again with a new link.` },
      ];
    }
    return [];
  });
  // The design lists the refusals first, then the invites that go again.
  messages.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === "error" ? -1 : 1));

  if (links.length > 0) {
    // Done goes back to the emails that were not invited, if any are left, to fix or try them again.
    const done = chips.length === 0 ? close : () => setLinks([]);
    return <InviteLinkDialog open={open} onClose={done} links={links} />;
  }

  return (
    <FormDialog
      open={open}
      onClose={close}
      title="Invite people"
      description={`They get an email with a link to join ${workspaceName}. The link expires in 7 days.`}
      submitLabel={count === 0 ? "Send invites" : `Send ${count} ${plural(count, "invite", "invites")}`}
      submittingLabel="Sending…"
      submittingText={`Sending ${count} ${plural(count, "invite", "invites")}…`}
      onSubmit={() => void send()}
      submitting={submitting}
      dirty={chips.length > 0 || text !== ""}
      submitError={
        refused.length > 0
          ? `Remove ${refused.length} ${plural(refused.length, "email", "emails")} to send the invites.`
          : sendError
      }
      submitDisabled={refused.length > 0}
      size="medium"
    >
      <div className="flex flex-col gap-1.5">
        <label htmlFor={fieldId} className="text-13 leading-5 font-medium">
          Emails
        </label>
        <div
          className={cn(
            "flex min-h-10 flex-wrap items-center gap-1.5 rounded-md border border-input px-2 py-1.5 focus-within:border-ring focus-within:ring-1 focus-within:ring-ring",
            (emptyError || refused.length > 0) &&
              "border-destructive focus-within:border-destructive focus-within:ring-destructive",
          )}
        >
          {chips.length > 0 && (
            <ul aria-label="Emails to invite" className="contents">
              {chips.map((chip) => {
                const state = stateOf(chip);
                return (
                  <EmailChip
                    key={chip.email ?? chip.typed}
                    email={chip.email ?? chip.typed}
                    state={state === "new" ? "default" : state === "resend" ? "resend" : "error"}
                    disabled={submitting}
                    onRemove={() => setChips((current) => current.filter((other) => other !== chip))}
                  />
                );
              })}
            </ul>
          )}
          <input
            ref={field}
            id={fieldId}
            type="text"
            value={text}
            disabled={submitting}
            onChange={(event) => change(event.target.value)}
            onBlur={commit}
            onKeyDown={keyDown}
            placeholder={chips.length === 0 ? "name@company.com, another@company.com" : undefined}
            aria-invalid={emptyError || refused.length > 0}
            aria-describedby={emptyError ? hintId : undefined}
            // Empty, it fits beside the chips, as drawn; while an address is typed, it takes a line if it needs one.
            className={cn(
              "flex-1 bg-transparent px-1 text-sm outline-none placeholder:text-muted-foreground",
              text === "" ? "min-w-4" : "min-w-40",
            )}
          />
        </div>
        {emptyError ? (
          <FieldDescription id={hintId} role="alert" className="text-xs leading-normal text-destructive">
            Enter at least one email.
          </FieldDescription>
        ) : messages.length === 0 ? (
          <p className="flex items-center gap-1.5 text-xs leading-normal text-muted-foreground">
            <Info aria-hidden className="size-3.5" />
            Separate emails with commas or spaces.
          </p>
        ) : (
          <ul className="flex flex-col gap-1">
            {messages.map((message) => (
              <li
                key={message.text}
                className={cn(
                  "flex items-center gap-1.5 text-xs leading-normal",
                  message.kind === "error" ? "text-destructive" : "text-accent-foreground",
                )}
              >
                {message.kind === "error" ? (
                  <CircleAlert aria-hidden className="size-3.5 shrink-0" />
                ) : (
                  <RefreshCw aria-hidden className="size-3.5 shrink-0" />
                )}
                {message.text}
              </li>
            ))}
          </ul>
        )}
      </div>
      <p className="text-13 leading-5 text-muted-foreground">
        Everyone joins as a Member. You can make someone an Owner here later.
      </p>
    </FormDialog>
  );
}
