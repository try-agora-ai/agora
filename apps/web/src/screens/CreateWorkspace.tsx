import { CreateWorkspaceBody } from "@agora/contracts";
import { type FormEvent, useState } from "react";
import { AuthHeader, AuthPage } from "@/components/agora/auth-page.tsx";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";

type Props = {
  userName: string;
  /** Resolves with the message to show when the workspace was not created, or `null` when it was. */
  onCreate: (name: string) => Promise<string | null>;
};

/**
 * The first access: the person names their workspace and becomes its Owner (pen.dev: Auth / Create workspace,
 * `design/170-sign-in-brand/first-access.pen`). The workspace is born with General (#115).
 */
export function CreateWorkspace({ userName, onCreate }: Props) {
  const [name, setName] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    // The same rule the API applies, so a blank name is refused without a round trip.
    const checked = CreateWorkspaceBody.safeParse({ name });
    if (!checked.success) {
      setMessage(checked.error.issues[0]?.message ?? "Check the workspace name.");
      return;
    }
    // pen.dev "Creating": the message about the last name goes while the corrected one is on its way.
    setMessage(null);
    setPending(true);
    setMessage(await onCreate(name));
    setPending(false);
  }

  return (
    <AuthPage>
      <AuthHeader title="Create workspace">
        {/* #1080: an account from the email link has no name until it creates or joins a workspace. */}
        {userName.trim() === "" ? "Welcome." : `Welcome, ${userName}.`} Your workspace brings together your team, its
        Rooms and its agents.
      </AuthHeader>
      <form className="flex flex-col gap-3" onSubmit={submit} noValidate>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="workspace-name" className="text-13 font-medium">
            Workspace name
          </label>
          <Input
            id="workspace-name"
            className="h-10"
            placeholder="Acme"
            value={name}
            onChange={(event) => setName(event.target.value)}
            aria-invalid={message !== null}
            aria-describedby={message === null ? undefined : "workspace-name-error"}
            autoFocus
          />
          {message !== null && (
            <p id="workspace-name-error" role="alert" className="text-xs text-destructive">
              {message}
            </p>
          )}
        </div>
        <Button type="submit" className="h-10" disabled={pending} aria-busy={pending}>
          {pending && <Spinner aria-hidden="true" />}
          Create workspace
        </Button>
      </form>
      <p className="text-13 text-muted-foreground">
        Your workspace starts with General, a Room for everyone you invite.
      </p>
    </AuthPage>
  );
}
