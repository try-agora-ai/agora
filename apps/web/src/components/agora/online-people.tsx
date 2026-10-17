import { PersonAvatar } from "./person-avatar.tsx";

// #138: past three faces the header would crowd the Room's name; the rest is a count.
const MOST_FACES = 3;

/**
 * Who else has the Room open (#15), in the Room's header before the Members button (pen.dev: the Online group of
 * Room / Members). Never the person themself, who sees their own dot in the Members panel. Nothing while nobody else
 * is there.
 */
export function OnlinePeople({ people }: { people: Array<{ userId: string; name: string }> }) {
  if (people.length === 0) return null;
  const more = people.length - MOST_FACES;
  return (
    <ul aria-label="Online" className="flex items-center gap-1">
      {people.slice(0, MOST_FACES).map(({ userId, name }) => (
        <li key={userId} aria-label={name} title={name}>
          <PersonAvatar name={name} presence="online" />
        </li>
      ))}
      {more > 0 && (
        <li
          aria-label={`${more} more online`}
          className="flex size-8 items-center justify-center rounded-full bg-secondary text-xs leading-normal text-foreground"
        >
          +{more}
        </li>
      )}
    </ul>
  );
}
