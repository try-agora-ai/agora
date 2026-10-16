import { RoomNameDialog } from "./room-name-dialog.tsx";

type Props = {
  open: boolean;
  onClose: () => void;
  /** Resolves with the message to show when the Room was not created, or `null` when it was. */
  onCreate: (name: string) => Promise<string | null>;
};

/** Figma: Room / New room dialog. Only the name is asked; people and agents come later (#109). */
export function NewRoomDialog({ open, onClose, onCreate }: Props) {
  return (
    <RoomNameDialog
      open={open}
      onClose={onClose}
      title="New room"
      description="A Room is a shared conversation for people and agents. You will be its admin."
      submitLabel="Create room"
      submittingText="Creating…"
      initialName=""
      onSubmit={onCreate}
    />
  );
}
