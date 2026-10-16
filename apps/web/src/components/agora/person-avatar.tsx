import { Avatar, AvatarBadge, AvatarFallback } from "@/components/ui/avatar";
import { initialsOf } from "@/lib/initials.ts";

type Props = {
  name: string;
  /**
   * pen.dev: Presence=None|Online (#138). Online is a person who has the Room open (#15). The dot is the primary
   * color on purpose: #138 kept presence without a token of its own.
   */
  presence?: "none" | "online";
};

/** pen.dev: People / Avatar (Kind=Person), 32 px with the initials while people have no photo. */
export function PersonAvatar({ name, presence = "none" }: Props) {
  return (
    <Avatar className="after:hidden">
      <AvatarFallback className="bg-secondary text-xs leading-[18px] text-foreground">
        {initialsOf(name)}
      </AvatarFallback>
      {presence === "online" && <AvatarBadge role="img" aria-label="Online" />}
    </Avatar>
  );
}
