import type { ReactNode } from "react";

type Props = { title: string; description: string; children?: ReactNode };

/** Prototype: Library / LibraryEmpty (agora-design-system#8, #423), why a Library list has nothing to show. */
export function LibraryEmpty({ title, description, children }: Props) {
  return (
    <div className="flex flex-col items-center gap-2.5 border-b border-border px-6 py-13 text-center">
      <h2 className="text-base font-medium">{title}</h2>
      <p className="max-w-105 text-13 leading-relaxed text-muted-foreground">{description}</p>
      {children}
    </div>
  );
}
