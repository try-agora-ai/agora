import { listOf } from "@/lib/collections.ts";
import { Avatar } from "./avatar.tsx";

/** ADR-0137: `photoVersion`, of the person's provider photo; absent or `null`, the initials. */
type Person = { userId: string; name: string; photoVersion?: string | null | undefined };
type Agent = { agentId: string; name: string };

type Props =
  | {
      /** pen.dev: Who=Online. Who else has the Room open (#15), never the person themself; empty shows nothing. */
      who: "online";
      people: Person[];
      /** #635: the faces open Room settings at People, as the approved screen does (#419). */
      onOpen?: (trigger: HTMLElement) => void;
    }
  | {
      /** pen.dev: Who=Room. Everyone in the Room, as a button that opens the Members panel (#14). */
      who: "room";
      people: Person[];
      agents: Agent[];
      onOpen: () => void;
    };

// #138: past three faces the header would crowd the Room's name; #95 (proposal): the start of a Room has room for five.
const MOST_FACES = { online: 3, room: 5 } as const;

const MORE_CLASS =
  "flex size-8 items-center justify-center rounded-full bg-secondary text-xs leading-normal text-foreground";

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * pen.dev: Room / People group (Who=Room|Online, More=Yes|No; design/spike-pen/build-lib.mjs, #95). The faces past the
 * limit become "+n" (More=Yes).
 */
export function PeopleGroup(props: Props) {
  if (props.who === "online") {
    const { people, onOpen } = props;
    if (people.length === 0) return null;
    const more = people.length - MOST_FACES.online;
    if (onOpen)
      return (
        <button
          type="button"
          aria-label={`View members: ${listOf(people.map(({ name }) => name))} online`}
          onClick={(event) => onOpen(event.currentTarget)}
          className="flex items-center gap-1 rounded-full p-1 outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          {people.slice(0, MOST_FACES.online).map(({ userId, name, photoVersion }) => (
            <span key={userId} title={name}>
              <Avatar kind="person" name={name} presence="online" photo={{ userId, version: photoVersion ?? null }} />
            </span>
          ))}
          {more > 0 && (
            <span title={`${more} more online`} className={MORE_CLASS}>
              +{more}
            </span>
          )}
        </button>
      );
    return (
      <ul aria-label="Online" className="flex items-center gap-1">
        {people.slice(0, MOST_FACES.online).map(({ userId, name, photoVersion }) => (
          <li key={userId} aria-label={name} title={name}>
            <Avatar kind="person" name={name} presence="online" photo={{ userId, version: photoVersion ?? null }} />
          </li>
        ))}
        {more > 0 && (
          <li aria-label={`${more} more online`} className={MORE_CLASS}>
            +{more}
          </li>
        )}
      </ul>
    );
  }

  const { people, agents, onOpen } = props;
  // Agents first, so a Room crowded with people still shows its agents (#95, proposal).
  const faces = [
    ...agents.map((agent) => ({ key: agent.agentId, kind: "agent" as const, name: agent.name, photo: undefined })),
    ...people.map((person) => ({
      key: person.userId,
      kind: "person" as const,
      name: person.name,
      photo: { userId: person.userId, version: person.photoVersion ?? null },
    })),
  ];
  const more = faces.length - MOST_FACES.room;
  const label = [count(people.length, "person", "people"), agents.length > 0 && count(agents.length, "agent", "agents")]
    .filter(Boolean)
    .join(" and ");
  return (
    <button
      type="button"
      aria-label={`${label} in this Room`}
      onClick={onOpen}
      className="flex items-center gap-1 rounded-full p-1 outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      {faces
        .slice(0, MOST_FACES.room)
        .map(({ key, kind, name, photo }) =>
          kind === "person" ? (
            <Avatar key={key} kind="person" name={name} photo={photo} />
          ) : (
            <Avatar key={key} agentId={key} kind="agent" name={name} />
          ),
        )}
      {more > 0 && <span className={MORE_CLASS}>+{more}</span>}
    </button>
  );
}
