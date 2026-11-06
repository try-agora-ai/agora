import { Mail } from "lucide-react";
import { useState } from "react";
import { AvatarBadge, AvatarFallback, AvatarImage, Avatar as AvatarRoot } from "@/components/ui/avatar";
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
  agentId?: string | undefined;
  /** An instance override of the library, such as the foreground initials of the agent's message bubble (#176). */
  className?: string;
};

/**
 * pen.dev: People / Avatar (Kind=Person|Invite|Agent, Presence=None|Online), 32 px with the initials while people have
 * no photo. It sits beside a name, so the face is decorative and only the presence has an accessible name.
 */
export function Avatar(props: Props) {
  const [failedPortrait, setFailedPortrait] = useState<string>();
  const portrait = props.kind === "agent" && props.agentId ? portraitOf(props.agentId) : undefined;
  return (
    <AvatarRoot
      data-kind={props.kind}
      className={cn("after:hidden", props.kind === "agent" ? "text-primary" : "text-foreground", props.className)}
    >
      {portrait && failedPortrait !== portrait && (
        <AvatarImage
          src={`${portrait}.webp`}
          srcSet={`${portrait}.webp 1x, ${portrait}@2x.webp 2x`}
          alt=""
          onError={() => setFailedPortrait(portrait)}
        />
      )}
      {props.kind === "invite" ? (
        <AvatarFallback aria-hidden className="border border-border bg-muted">
          <Mail className="size-4 text-muted-foreground" />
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

function portraitOf(agentId: string) {
  let hash = 0;
  for (const character of agentId) hash = (hash * 31 + character.charCodeAt(0)) % 12;
  return `/agent-portraits/${String(hash + 1).padStart(2, "0")}`;
}
