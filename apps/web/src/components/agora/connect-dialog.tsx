import { ExternalLink } from "lucide-react";
import { useEffect, useState } from "react";
import { type Connection, PROVIDER_NAMES } from "@/lib/connections.ts";
import { FormDialog } from "./form-dialog.tsx";
import { Notice } from "./notice.tsx";

// #738 (C3): an example that names no company's domain.
const DEDICATED =
  "Use a shared account, like an admin mailbox, not your own. Agora reads only what that account can see, and the Connection keeps working when people leave.";

type Props = {
  /** What the dialog is for, `null` while closed: connecting a provider, or reconnecting a Connection (#255). */
  target: { kind: "connect"; provider: Connection["kind"] } | { kind: "reconnect"; connection: Connection } | null;
  onClose: () => void;
  /** Asks the API where to authorize and takes the browser there; resolves with the message of why not. */
  onContinue: () => Promise<string | null>;
  /** #738: what its other button says, "Back" over Add connections, which it goes back to. */
  cancelLabel?: string | undefined;
};

function textsOf(target: NonNullable<Props["target"]>) {
  if (target.kind === "connect") {
    return target.provider === "notion"
      ? {
          title: "Connect Notion",
          description: "Agora reads Notion with the access of the account you sign in with, for the whole workspace.",
          notice: DEDICATED,
          next: "Notion asks which pages Agora may read. Back here, you choose what to sync.",
        }
      : {
          title: "Connect Google Drive",
          description:
            "Agora reads Google Drive, read-only, with the access of the account you sign in with, for the whole workspace.",
          notice: DEDICATED,
          next: "Google asks you to allow read-only access to Google Drive. Back here, you choose the folders and shared drives to sync.",
        };
  }
  const { account, kind } = target.connection;
  const who = account.email ?? account.name ?? "The account";
  if (kind === "notion") {
    const workspace = account.name ?? "the Notion workspace";
    return {
      title: "Reconnect Notion",
      description: `Sign in with an account of ${workspace}, the Notion workspace this Connection syncs.`,
      notice: `${who} connected it. Signing in with the same account keeps what Notion shares with Agora.`,
      next: "An account of another Notion workspace is refused, and the Connection stays as it is.",
    };
  }
  // Not drawn (design/240-library-connections draws Notion's): the same dialog, with the Google account.
  return {
    title: "Reconnect Google Drive",
    description: "Sign in with the Google account this Connection reads with, for the whole workspace.",
    notice: `${who} connected it. Signing in with the same account keeps what it can see in Google Drive.`,
    next: "Back here, the Connection syncs again from where it stopped.",
  };
}

/**
 * pen.dev: Overlay / Dialog (Kind=Form, Size=Small), "Connect Notion", "Connect Google Drive" and "Reconnect Notion"
 * (design/240-library-connections): the access Agora reads with, the dedicated account, and what comes next. The
 * main action names where the browser goes.
 */
export function ConnectDialog({ target, onClose, onContinue, cancelLabel }: Props) {
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const open = target !== null;

  // Each opening starts clean: an error of the last attempt is not this one's.
  useEffect(() => {
    if (!open) return;
    setSubmitting(false);
    setError(null);
  }, [open]);

  if (target === null) return null;
  const provider = PROVIDER_NAMES[target.kind === "connect" ? target.provider : target.connection.kind];
  const destination = provider === "Notion" ? "Notion" : "Google";
  const texts = textsOf(target);

  async function submit() {
    setSubmitting(true);
    setError(null);
    const failure = await onContinue();
    // On its way to the provider, the dialog stays as it is until the page leaves.
    if (failure === null) return;
    setError(failure);
    setSubmitting(false);
  }

  return (
    <FormDialog
      open
      onClose={onClose}
      title={texts.title}
      description={texts.description}
      submitLabel={`Continue to ${destination}`}
      submitIcon={ExternalLink}
      onSubmit={submit}
      submittingText={`Opening ${destination}…`}
      submitting={submitting}
      dirty={false}
      submitError={error}
      cancelLabel={cancelLabel}
    >
      <div className="flex flex-col gap-4">
        <Notice variant="info" label="Which account">
          {texts.notice}
        </Notice>
        <p className="text-13 leading-normal text-muted-foreground">{texts.next}</p>
      </div>
    </FormDialog>
  );
}
