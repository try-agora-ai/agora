import { Server } from "lucide-react";

/** #623: the logo of a server of the catalog, copied from Dust (public/assets/providers/README.md); decorative. */
export function CatalogMark({ id }: { id: string | null }) {
  if (id === null) {
    return (
      <span
        aria-hidden
        className="flex size-6 shrink-0 items-center justify-center rounded-md border border-border bg-muted text-muted-foreground"
      >
        <Server className="size-4" />
      </span>
    );
  }
  return <img src={`/assets/providers/${id}.svg`} alt="" className="size-6 shrink-0 rounded-md" />;
}
