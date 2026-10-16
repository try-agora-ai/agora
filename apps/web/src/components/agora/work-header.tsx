import type { ReactNode } from "react";

type Props = {
  /** The Room's name in a Room (Context=Room), "Work" outside one (Context=Work). */
  title: string;
  /** The Room's buttons, after the title (Figma: Room members). */
  children?: ReactNode;
};

/**
 * Figma: Work / Header. Same height and place in and out of a Room. The members button comes with #14; the
 * sources and Metis buttons come with their own issues (#90, epic #5).
 */
export function WorkHeader({ title, children }: Props) {
  return (
    <header className="flex h-13 shrink-0 items-center gap-3">
      <h1 className="flex-1 truncate text-lg leading-[27px] font-semibold">{title}</h1>
      {children}
    </header>
  );
}
