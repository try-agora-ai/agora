import type { RoomTurnTakingBody } from "@agora/contracts";
import { useState } from "react";
import { Switch } from "@/components/ui/switch";

type TurnTaking = RoomTurnTakingBody["turnTaking"];

type Props = {
  /** How the Room's agents join the conversation now, as the API read it. */
  turnTaking: TurnTaking;
  /** Whether the person switches it (an admin of the Room, #1328); others only read it. */
  canChange: boolean;
  /** Saves the switch; resolves with the message to show when it was not saved, or `null` when it was. */
  onChange: (next: TurnTaking) => Promise<string | null>;
};

/**
 * #1328 (ADR-0117): Settings → "Agents in the conversation". On, the Room's agents answer what is said to them or to
 * the group, as colleagues do; off, only an @mention or their name calls them. The same in the Room's calls.
 */
export function RoomTurnTaking({ turnTaking, canChange, onChange }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const natural = turnTaking === "natural";

  async function change(on: boolean) {
    setBusy(true);
    setError(null);
    const failed = await onChange(on ? "natural" : "called_only");
    setError(failed);
    setBusy(false);
  }

  return (
    <section aria-label="Agents in the conversation" className="flex flex-col gap-3 border-t border-border pt-5">
      <h3 className="min-w-0 text-sm leading-normal font-semibold">Agents in the conversation</h3>
      <div className="flex items-center justify-between gap-3">
        <p id="turn-taking-state" className="text-muted-foreground">
          {natural
            ? "Agents join in when a message is for them or for everyone, without an @mention."
            : "Agents answer only when someone @mentions them or calls them by name."}
        </p>
        <Switch
          aria-label="Agents join the conversation on their own"
          aria-describedby="turn-taking-state"
          checked={natural}
          disabled={!canChange || busy}
          onCheckedChange={(checked) => void change(checked)}
        />
      </div>
      {error !== null && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </section>
  );
}
