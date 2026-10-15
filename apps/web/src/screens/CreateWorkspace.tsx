import { CreateWorkspaceBody } from "@agora/contracts";
import { type FormEvent, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

type Props = {
  userName: string;
  /** Resolves with the message to show when the workspace was not created, or `null` when it was. */
  onCreate: (name: string) => Promise<string | null>;
};

/** The first access: the person names their workspace and becomes its Owner. */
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
    setPending(true);
    setMessage(await onCreate(name));
    setPending(false);
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-sm flex-col justify-center gap-6 p-6">
      <header className="flex flex-col gap-2">
        <h1 className="text-2xl font-semibold">Create workspace</h1>
        <p className="text-muted-foreground">
          Welcome, {userName}. Your workspace brings together your team, its Rooms and its agents.
        </p>
      </header>
      <form className="flex flex-col gap-3" onSubmit={submit} noValidate>
        <label htmlFor="workspace-name" className="text-sm font-medium">
          Workspace name
        </label>
        <Input
          id="workspace-name"
          value={name}
          onChange={(event) => setName(event.target.value)}
          aria-invalid={message !== null}
          aria-describedby={message === null ? undefined : "workspace-name-error"}
          autoFocus
        />
        {message !== null && (
          <p id="workspace-name-error" role="alert" className="text-sm text-destructive">
            {message}
          </p>
        )}
        <Button type="submit" disabled={pending}>
          Create workspace
        </Button>
      </form>
    </main>
  );
}
