import { PersonAvatar } from "./person-avatar.tsx";

type Props = {
  /** Figma: Kind=Person|Agent. Only people for now; agents come with #17. */
  kind: "person";
  name: string;
  /** The secondary line: the email for a person, or their role in a Room. */
  detail: string;
};

/** Figma: Agents / Mention option (Kind=Person, State=Default). One row: avatar, name and a secondary line. */
export function MentionOption({ name, detail }: Props) {
  return (
    <span className="flex h-13 min-w-0 flex-1 items-center gap-3 px-3 py-2">
      <PersonAvatar name={name} />
      <span className="flex min-w-0 flex-col">
        <span className="truncate text-sm leading-[21px] font-medium">{name}</span>
        <span className="truncate text-xs leading-[18px] text-muted-foreground">{detail}</span>
      </span>
    </span>
  );
}
