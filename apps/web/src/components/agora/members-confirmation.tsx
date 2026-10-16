import { type Confirmation, firstName } from "@/lib/use-members.ts";
import { ConfirmDialog } from "./confirm-dialog.tsx";
import { FormDialog } from "./form-dialog.tsx";

type Props = {
  confirming: Confirmation | null;
  workspaceName: string;
  submitting: boolean;
  submitError: string | null;
  onConfirm: () => void;
  onClose: () => void;
};

/** The words of each change that waits for a confirmation (pen.dev: `members.pen`). */
function alertOf(target: Exclude<Confirmation, { kind: "make-owner" }>, workspaceName: string) {
  if (target.kind === "revoke") {
    return {
      title: `Revoke the invite to ${target.invite.email}?`,
      description: "The link in the email stops working right away. You can invite this email again later.",
      confirmLabel: "Revoke invite",
      submittingLabel: "Revoking…",
      submittingText: `Revoking the invite to ${target.invite.email}…`,
    };
  }
  const first = firstName(target.person.name);
  switch (target.kind) {
    case "change-to-member":
      return {
        title: `Change ${target.person.name} to Member?`,
        description: `${first} will no longer invite or remove people, or see every Room in ${workspaceName}.`,
        confirmLabel: "Change to member",
        submittingLabel: "Changing…",
        submittingText: `Changing ${target.person.name} to Member…`,
      };
    case "remove":
      return {
        title: `Remove ${target.person.name} from ${workspaceName}?`,
        description: `${first} loses access to ${workspaceName} and its Rooms right away and is signed out of it. You can invite ${first} again later.`,
        confirmLabel: "Remove",
        submittingLabel: "Removing…",
        submittingText: `Removing ${target.person.name}…`,
      };
    default:
      // Not drawn in #123 (question 4 to the founder); it follows "Remove from workspace".
      return {
        title: `Leave ${workspaceName}?`,
        description: `You lose access to ${workspaceName} and its Rooms right away. An Owner can invite you again later.`,
        confirmLabel: "Leave workspace",
        submittingLabel: "Leaving…",
        submittingText: `Leaving ${workspaceName}…`,
      };
  }
}

/** The dialog that confirms a change asked from a row's menu of Manage → Members. */
export function MembersConfirmation({ confirming, workspaceName, submitting, submitError, onConfirm, onClose }: Props) {
  const alert = confirming !== null && confirming.kind !== "make-owner" ? alertOf(confirming, workspaceName) : null;
  const promoting = confirming?.kind === "make-owner" ? confirming.person : null;
  return (
    <>
      {/* pen.dev: "Make owner" confirms on Overlay / Dialog (Kind=Form) with the primary button, not as an alert. */}
      <FormDialog
        open={promoting !== null}
        onClose={onClose}
        title={promoting ? `Make ${promoting.name} an Owner?` : ""}
        description={`Owners invite and remove people, decide who can create agents, and will see every Room in ${workspaceName}.`}
        submitLabel="Make owner"
        submittingText={promoting ? `Making ${firstName(promoting.name)} an Owner…` : ""}
        onSubmit={onConfirm}
        submitting={submitting}
        dirty={false}
        submitError={submitError}
      >
        {null}
      </FormDialog>
      <ConfirmDialog
        open={alert !== null}
        onClose={onClose}
        title={alert?.title ?? ""}
        description={alert?.description ?? ""}
        confirmLabel={alert?.confirmLabel ?? ""}
        submittingLabel={alert?.submittingLabel ?? ""}
        submittingText={alert?.submittingText ?? ""}
        onConfirm={onConfirm}
        submitting={submitting}
        submitError={submitError}
      />
    </>
  );
}
