import { Avatar } from "./avatar.tsx";
import { FormDialog } from "./form-dialog.tsx";

// The design lists the first five and counts the rest (design/299-room-access, decision 4).
const SHOWN = 5;

type Props = {
  /** The Collection refused and the members who lack access to it, in the API's order; `null` while closed. */
  refusal: { name: string; members: { userId: string; name: string }[] } | null;
  roomName: string;
  onClose: () => void;
};

/**
 * pen.dev: Add refused of `collections.pen` (design/299-room-access), on Overlay / Dialog (Kind=Form, Size=Medium,
 * only Close): linking the Collection would leave active members of the Room without access to it (#301, P1), so it
 * names the first five, counts the rest and says what to do. There is nothing to try again from here.
 */
export function CollectionRefusedDialog({ refusal, roomName, onClose }: Props) {
  const members = refusal?.members ?? [];
  const name = refusal?.name ?? "";
  const count = members.length === 1 ? "1 member doesn't" : `${members.length} members don't`;
  const rest = members.length - SHOWN;
  return (
    <FormDialog
      open={refusal !== null}
      onClose={onClose}
      title={`Can't add ${name}`}
      description={`Everyone in ${roomName} needs access to a Collection before agents here can search it. ${count} have access to ${name}.`}
      submitLabel="Close"
      onSubmit={onClose}
      submittingText=""
      submitting={false}
      dirty={false}
      submitError={null}
      size="medium"
      closeOnly
    >
      <div className="flex flex-col gap-3">
        <div className="flex flex-col gap-1">
          <ul className="flex flex-col gap-0.5">
            {members.slice(0, SHOWN).map((member) => (
              <li key={member.userId} className="flex items-center gap-3 px-2 py-1.5">
                <Avatar kind="person" name={member.name} />
                <span className="truncate text-sm leading-normal font-medium">{member.name}</span>
              </li>
            ))}
          </ul>
          {rest > 0 && <p className="px-2 py-1 text-13 leading-normal text-muted-foreground">{`+${rest} more`}</p>}
        </div>
        <p className="text-13 leading-normal text-muted-foreground">
          {`Ask an Owner to give them access in Library → Collections, then add ${name} again.`}
        </p>
      </div>
    </FormDialog>
  );
}
