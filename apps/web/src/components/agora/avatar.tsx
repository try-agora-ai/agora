import { Mail } from "lucide-react";
import { AvatarBadge, AvatarFallback, Avatar as AvatarRoot } from "@/components/ui/avatar";
import { initialsOf } from "@/lib/initials.ts";
import { cn } from "@/lib/utils.ts";

type Props = (
  | {
      kind: "person";
      name: string;
      /**
       * Presence=None|Online (#138). Online is a person who has the Room open (#15). The dot is the primary color on
       * purpose: #138 kept presence without a token of its own.
       */
      presence?: "none" | "online";
    }
  | { kind: "agent"; name: string }
  | { kind: "invite" }
) & {
  /** An instance override of the library, such as the foreground initials of the agent's message bubble (#176). */
  className?: string;
};

/**
 * pen.dev: People / Avatar (Kind=Person|Invite|Agent, Presence=None|Online), 32 px with the initials while people have
 * no photo. It sits beside a name, so the face is decorative and only the presence has an accessible name.
 */
export function Avatar(props: Props) {
  return (
    <AvatarRoot
      data-kind={props.kind}
      className={cn("after:hidden", props.kind === "agent" ? "text-primary" : "text-foreground", props.className)}
    >
      {props.kind === "invite" ? (
        <AvatarFallback aria-hidden className="border border-border bg-muted">
          <Mail data-icon="invite" className="size-4 text-muted-foreground" />
        </AvatarFallback>
      ) : (
        <AvatarFallback
          aria-hidden
          className={cn("text-xs leading-4.5 text-inherit", props.kind === "agent" ? "bg-agent-tint" : "bg-secondary")}
        >
          {initialsOf(props.name)}
        </AvatarFallback>
      )}
      {props.kind === "person" && props.presence === "online" && <AvatarBadge role="img" aria-label="Online" />}
    </AvatarRoot>
  );
}
