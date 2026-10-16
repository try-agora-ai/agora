import { RoomNameDialog } from "./room-name-dialog.tsx";

type Props = {
  open: boolean;
  onClose: () => void;
  /** The Room's name now, which the field opens with. */
  roomName: string;
  /** Resolves with the message to show when the Room was not renamed, or `null` when it was. */
  onRename: (name: string) => Promise<string | null>;
};

/** "Rename room" (#115): the New room dialog with the Room's name to change; only an admin of the Room opens it. */
export function RenameRoomDialog({ open, onClose, roomName, onRename }: Props) {
  return (
    <RoomNameDialog
      // Mounted again at each opening: the field starts with the name the Room has then, which a rename by someone
      // else may have changed, and a rename arriving while it is open does not wipe what is being typed.
      key={open ? "open" : "closed"}
      open={open}
      onClose={onClose}
      title="Rename room"
      description="Everyone in the Room sees the new name, and the conversation records the change."
      submitLabel="Save"
      submittingText="Saving…"
      initialName={roomName}
      onSubmit={onRename}
    />
  );
}
