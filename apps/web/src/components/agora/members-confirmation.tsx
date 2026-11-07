import { type Confirmation, firstName, type Person } from "@/lib/use-members.ts";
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
function alertOf(target: Exclude<Confirmation, { kind: "make-owner" | "make-manager" }>, workspaceName: string) {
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
    case "change-to-manager":
      return {
        title: `Change ${target.person.name} to Manager?`,
        description: `${first} will no longer change roles, or see every Room in ${workspaceName}.`,
        confirmLabel: "Change to manager",
        submittingLabel: "Changing…",
        submittingText: `Changing ${target.person.name} to Manager…`,
      };
    case "change-to-member":
      return {
        title: `Change ${target.person.name} to Member?`,
        // ADR-0107: a Manager never saw the Rooms; an Owner did.
        description:
          target.person.role === "manager"
            ? `${first} will no longer invite or remove people in ${workspaceName}.`
            : `${first} will no longer invite or remove people, or see every Room in ${workspaceName}.`,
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

/** "Make owner" and "Make manager" (ADR-0107): what the role the person is given lets them do. */
function NamingDialog({
  naming,
  workspaceName,
  submitting,
  submitError,
  onConfirm,
  onClose,
}: Omit<Props, "confirming"> & { naming: { kind: "make-owner" | "make-manager"; person: Person } }) {
  const owner = naming.kind === "make-owner";
  const role = owner ? "an Owner" : "a Manager";
  return (
    <FormDialog
      open
      onClose={onClose}
      title={`Make ${naming.person.name} ${role}?`}
      description={
        owner
          ? `Owners invite and remove people, decide who can create agents, and will see every Room in ${workspaceName}.`
          : `Managers invite and remove members. They don't see the Rooms of ${workspaceName} or change anyone's role.`
      }
      submitLabel={owner ? "Make owner" : "Make manager"}
      submittingText={`Making ${firstName(naming.person.name)} ${role}…`}
      onSubmit={onConfirm}
      submitting={submitting}
      dirty={false}
      submitError={submitError}
    >
      {null}
    </FormDialog>
  );
}

/** The dialog that confirms a change asked from a row's menu of Manage → Members. */
export function MembersConfirmation({ confirming, workspaceName, submitting, submitError, onConfirm, onClose }: Props) {
  const naming =
    confirming !== null && (confirming.kind === "make-owner" || confirming.kind === "make-manager")
      ? { kind: confirming.kind, person: confirming.person }
      : null;
  const alert = confirming !== null && naming === null ? alertOf(confirming, workspaceName) : null;
  return (
    <>
      {/* pen.dev: "Make owner" confirms on Overlay / Dialog (Kind=Form) with the primary button, not as an alert. */}
      {naming !== null && (
        <NamingDialog
          naming={naming}
          workspaceName={workspaceName}
          submitting={submitting}
          submitError={submitError}
          onConfirm={onConfirm}
          onClose={onClose}
        />
      )}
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
