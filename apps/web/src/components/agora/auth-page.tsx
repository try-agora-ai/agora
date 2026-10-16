import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils.ts";
import { Scene } from "./scene.tsx";

/** The sign-in and first-access pages (pen.dev: `design/170-sign-in-brand`): the brand scene, then a 384 column. */
export function AuthPage({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col md:flex-row">
      <Scene />
      <main className="flex flex-1 flex-col px-6 py-8 md:items-center md:justify-center md:p-12">
        <div className="flex w-full max-w-96 flex-col gap-8">{children}</div>
      </main>
    </div>
  );
}

type HeaderProps = {
  title: string;
  /** The line under the title. */
  children?: ReactNode;
  /** The glyph in a circle above a state that ends a step ("Check your email", an expired link). */
  icon?: { glyph: LucideIcon; tone: "accent" | "muted" };
};

/** The title of an auth page, in the serif of the brand titles, with what to know below it. */
export function AuthHeader({ title, children, icon }: HeaderProps) {
  const Glyph = icon?.glyph;
  return (
    <header className="flex flex-col gap-4">
      {icon && Glyph && (
        <span
          aria-hidden
          className={cn(
            "flex size-12 items-center justify-center rounded-full",
            icon.tone === "accent" ? "bg-accent text-accent-foreground" : "bg-muted text-muted-foreground",
          )}
        >
          <Glyph className="size-6" />
        </span>
      )}
      <div className="flex flex-col gap-2">
        <h2 className="font-serif text-[40px] leading-[1.1]">{title}</h2>
        {children !== undefined && <p className="text-sm leading-normal text-muted-foreground">{children}</p>}
      </div>
    </header>
  );
}
