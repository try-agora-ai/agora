import { useState } from "react";
import { Switch } from "@/components/ui/switch";

type Props = {
  /** Whether the team's lead agent welcomes each person who enters the Room, as the API read it. */
  welcomeNewMembers: boolean;
  /** Saves the switch; resolves with the message to show when it was not saved, or `null` when it was. */
  onChange: (next: boolean) => Promise<string | null>;
};

/**
 * #1411 (ADR-0171): Settings → "Welcome new members", shown to an admin of a team Room. On, the team's lead agent
 * greets each person the first time they enter the Room; off, nobody new is greeted.
 */
export function RoomWelcome({ welcomeNewMembers, onChange }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function change(on: boolean) {
    setBusy(true);
    setError(null);
    setError(await onChange(on));
    setBusy(false);
  }

  return (
    <section aria-label="Welcome new members" className="flex flex-col gap-3 border-t border-border pt-5">
      <h3 className="min-w-0 text-sm leading-normal font-semibold">Welcome new members</h3>
      <div className="flex items-center justify-between gap-3">
        <p id="room-welcome-state" className="text-muted-foreground">
          {welcomeNewMembers
            ? "The team's agent greets each person the first time they join this Room."
            : "Nobody new is greeted when they join this Room."}
        </p>
        <Switch
          aria-label="Welcome new members"
          aria-describedby="room-welcome-state"
          checked={welcomeNewMembers}
          disabled={busy}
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
