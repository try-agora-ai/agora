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
      role?: "reader" | "maintainer" | undefined;
      onRoleChange?: (role: "reader" | "maintainer") => void;
      onRemove: () => void;
      busy: boolean;
    }
);

/** pen.dev: Collections / Access row (Kind=Person|Owner), design/241-library-collections. Who has access. */
export function AccessRow(props: Props) {
  return (
    <li
      aria-label={props.name}
      className="flex min-h-16 flex-wrap items-center gap-x-4 gap-y-2 rounded-md px-3 py-2 sm:h-16 sm:flex-nowrap sm:py-0"
    >
      <Avatar kind="person" name={props.name} />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-sm leading-normal font-medium max-sm:overflow-visible max-sm:wrap-anywhere max-sm:whitespace-normal">
          {props.name}
        </span>
        <span className="truncate text-13 leading-normal text-muted-foreground max-sm:overflow-visible max-sm:wrap-anywhere max-sm:whitespace-normal">
          {props.email}
        </span>
      </span>
      <span className="flex w-full flex-wrap items-center gap-2 text-13 leading-normal text-muted-foreground sm:w-80 sm:shrink-0 sm:flex-nowrap">
        {props.kind === "owner" && <Badge variant="secondary">Owner</Badge>}
        {props.kind === "owner" ? "Owners always have access" : props.detail}
      </span>
      <span className="flex w-full gap-2 justify-end max-sm:empty:hidden sm:w-auto sm:shrink-0">
        {props.kind === "person" && props.role !== undefined && (
          <select
            aria-label={`Role for ${props.name}`}
            value={props.role}
            onChange={(event) => props.onRoleChange?.(event.target.value === "maintainer" ? "maintainer" : "reader")}
            disabled={props.busy}
            className="h-9 rounded-md border border-input bg-background px-2 text-13"
          >
            <option value="reader">Reader</option>
            <option value="maintainer">Maintainer</option>
          </select>
        )}
        {props.kind === "person" && (
          <Button variant="outline" onClick={props.onRemove} disabled={props.busy}>
            Remove
          </Button>
        )}
      </span>
    </li>
  );
}
