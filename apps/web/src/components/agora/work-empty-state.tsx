import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";

type Props = {
  icon: LucideIcon;
  title: string;
  description: string;
  /** The buttons under the text, if any. */
  children?: ReactNode;
};

/** Figma: Work / Empty state. Centered in the area it is given. */
export function WorkEmptyState({ icon: Icon, title, description, children }: Props) {
  return (
    <Empty className="gap-4 p-0 text-wrap">
      <EmptyHeader className="max-w-100 gap-3">
        <EmptyMedia variant="icon" className="mb-0 size-12 rounded-xl text-muted-foreground">
          <Icon aria-hidden className="size-6" />
        </EmptyMedia>
        <EmptyTitle role="heading" aria-level={2} className="text-base leading-6 font-semibold">
          {title}
        </EmptyTitle>
        <EmptyDescription className="text-sm leading-[21px]">{description}</EmptyDescription>
      </EmptyHeader>
      {children && <EmptyContent className="flex-row justify-center gap-2">{children}</EmptyContent>}
    </Empty>
  );
}
