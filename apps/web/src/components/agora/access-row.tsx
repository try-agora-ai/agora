import { Button } from "@/components/ui/button";
import { Avatar } from "./avatar.tsx";
import { Badge } from "./badge.tsx";
import { collectionRole } from "./collection-presentation.ts";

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
      accessRole?: "reader" | "maintainer" | undefined;
      onRoleChange: (role: "reader" | "maintainer") => void;
      onRemove: () => void;
      busy: boolean;
    }
);

/** pen.dev: Collections / Access row (Kind=Person|Owner), design/241-library-collections. Who has access. */
export function AccessRow(props: Props) {
  return (
    <li
      aria-label={props.name}
      className="flex min-h-16 flex-wrap items-center gap-x-4 gap-y-2 rounded-md px-3 py-2 @min-[720px]:h-16 @min-[720px]:flex-nowrap @min-[720px]:py-0"
    >
      <Avatar kind="person" name={props.name} />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-sm leading-normal font-medium @max-[720px]:overflow-visible @max-[720px]:wrap-anywhere @max-[720px]:whitespace-normal">
          {props.name}
        </span>
        <span className="truncate text-13 leading-normal text-muted-foreground @max-[720px]:overflow-visible @max-[720px]:wrap-anywhere @max-[720px]:whitespace-normal">
          {props.email}
        </span>
      </span>
      <span className="flex w-full flex-wrap items-center gap-2 text-13 leading-normal text-muted-foreground @min-[720px]:w-80 @min-[720px]:shrink-0 @min-[720px]:flex-nowrap">
        {props.kind === "owner" && <Badge variant="secondary">Owner</Badge>}
        {props.kind === "owner" ? "Owners always have access" : props.detail}
      </span>
      <span className="flex w-full gap-2 justify-end @max-[720px]:empty:hidden @min-[720px]:w-auto @min-[720px]:shrink-0">
        {props.kind === "person" && (
          <>
            {props.accessRole !== undefined && (
              <select
                aria-label={`Role for ${props.name}`}
                value={props.accessRole}
                onChange={(event) => props.onRoleChange(collectionRole(event.target.value))}
                disabled={props.busy}
                className="h-9 rounded-md border border-input bg-background px-2 text-13"
              >
                <option value="reader">Reader</option>
                <option value="maintainer">Maintainer</option>
              </select>
            )}
            <Button variant="outline" onClick={props.onRemove} disabled={props.busy}>
              Remove
            </Button>
          </>
        )}
      </span>
    </li>
  );
}
