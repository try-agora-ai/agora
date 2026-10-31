import type { ReactNode } from "react";

type Props = {
  title: string;
  description: string;
  /** The page's create button, which shows only to who may use it ("New agent" with `canCreate`). */
  action?: ReactNode;
};

/** Prototype: Library / LibraryHeading (agora-design-system#8, #423), the title of a Library list. */
export function LibraryHeading({ title, description, action }: Props) {
  return (
    <header className="flex flex-wrap items-start justify-between gap-5">
      <div className="flex min-w-0 flex-col gap-2">
        <h1 className="text-26 leading-9 font-semibold tracking-tight break-words">{title}</h1>
        <p className="text-sm leading-5.5 text-muted-foreground">{description}</p>
      </div>
      {action}
    </header>
  );
}
