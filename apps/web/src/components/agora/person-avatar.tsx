import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { initialsOf } from "@/lib/initials.ts";

/** Figma: Conversation / Avatar / Person, 32 px with the initials while people have no photo. */
export function PersonAvatar({ name }: { name: string }) {
  return (
    <Avatar className="after:hidden">
      <AvatarFallback className="bg-secondary text-xs leading-[18px] text-foreground">
        {initialsOf(name)}
      </AvatarFallback>
    </Avatar>
  );
}
