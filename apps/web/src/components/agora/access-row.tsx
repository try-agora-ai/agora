import { Button } from "@/components/ui/button";
import { Avatar } from "./avatar.tsx";
import { Badge } from "./badge.tsx";

type Props = {
  name: string;
  email: string;
} & (
  | {
      /** pen.dev: Kind=Owner. Owners always have access, so the row says so and has no action. */
      kind: "owner";
    }
  | {
      /** pen.dev: Kind=Person, with who gave the access and when, and Remove. */
      kind: "person";
      /** "Given by Ana Lima on Oct 5, 2026". */
      detail: string;
      onRemove: () => void;
      busy: boolean;
    }
);

/** pen.dev: Collections / Access row (Kind=Person|Owner), design/241-library-collections. Who has access. */
export function AccessRow(props: Props) {
  return (
    <li aria-label={props.name} className="flex h-16 items-center gap-4 rounded-md px-3">
      <Avatar kind="person" name={props.name} />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-sm leading-normal font-medium">{props.name}</span>
        <span className="truncate text-13 leading-normal text-muted-foreground">{props.email}</span>
      </span>
      <span className="flex w-80 shrink-0 items-center gap-2 text-13 leading-normal text-muted-foreground">
        {props.kind === "owner" && <Badge variant="secondary">Owner</Badge>}
        {props.kind === "owner" ? "Owners always have access" : props.detail}
      </span>
      <span className="flex w-30 shrink-0 justify-end">
        {props.kind === "person" && (
          <Button variant="outline" onClick={props.onRemove} disabled={props.busy}>
            Remove
          </Button>
        )}
      </span>
    </li>
  );
}
