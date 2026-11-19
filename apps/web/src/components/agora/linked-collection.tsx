type Props = {
  name: string;
  /** #285: where its items come from, "Notion, Google Drive and Files"; empty when none says. */
  origin: string;
};

/**
 * agora-design-system, RoomSettings (#419): a Collection of the Room in its Knowledge, its name and where its items come
 * from. #758 (ADR-0082): read only, as the Room's agents bring it; nobody removes it from the Room.
 */
export function LinkedCollection({ name, origin }: Props) {
  return (
    <li aria-label={name} className="flex items-center gap-3 rounded-md py-2">
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-sm leading-normal font-medium">{name}</span>
        {origin && <span className="text-xs leading-normal text-muted-foreground">{origin}</span>}
      </span>
    </li>
  );
}
