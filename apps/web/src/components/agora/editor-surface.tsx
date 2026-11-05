import { PanelRightClose, PanelRightOpen, XIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogOverlay, DialogPortal, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ReturningContent } from "./returning-content.tsx";

/**
 * #741: the editor of an agent, as Dust's builder (journeys/dust/06-builder-sidekick.jpg, AgentBuilderLayout), and the
 * one of a Skill (#777). A modal dialog: the page behind is out of reach, and the focus goes back to what opened it. It
 * stays the same dialog while what is in it is read, so it keeps what opened it; X and Esc ask `onClose`, which may ask
 * Discard changes? first. What goes in it is an `EditorLayout`. #812: about 80% of the screen over the darkened page,
 * in the warm palette of what floats over a page (#716); below 768 px it keeps the whole screen.
 */
export function EditorSurface({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogPortal>
        <DialogOverlay className="bg-scrim/50" />
        <ReturningContent
          aria-describedby={undefined}
          data-surface="floating"
          className="fixed inset-0 z-50 grid auto-cols-[minmax(0,1fr)] grid-flow-col grid-rows-[minmax(0,1fr)] bg-background text-sm text-foreground outline-none md:inset-[10%] md:overflow-hidden md:rounded-xl md:shadow-xl md:ring-1 md:ring-foreground/10"
        >
          {children}
        </ReturningContent>
      </DialogPortal>
    </Dialog>
  );
}

/** A tab of the side panel, named and told apart by its label. */
type Tab = { label: string; content: ReactNode };

/**
 * The title takes the focus as it is drawn, so the keyboard and a screen reader start there; Radix then leaves it, since
 * the focus is already in the dialog. A function of the module, so React calls it once, when the title appears.
 */
const focusOnMount = (title: HTMLHeadingElement | null) => title?.focus();

/**
 * What the editor shows: its title with the X, what is edited below them, and the side panel of tabs, which folds away
 * and gives its width to the form. #762 (ADR-0083): the agent's editor has Metis's tab first, then Summary.
 */
export function EditorLayout({
  title,
  tabs,
  openTab,
  banner,
  children,
}: {
  /** "Create new agent", "Edit Atlas". */
  title: string;
  /** The side panel's tabs, the first one open; without them there is no panel. */
  tabs?: [Tab, ...Tab[]] | undefined;
  /** The label of the tab open first; the first tab without it. */
  openTab?: string | undefined;
  /** The connection band, under the title (#121). */
  banner?: ReactNode;
  /** Under the title: the form, with its own scrolling body and fixed footer. */
  children: ReactNode;
}) {
  const [panelOpen, setPanelOpen] = useState(true);
  return (
    <>
      <div className="flex h-full min-h-0 min-w-0 flex-col">
        <header className="flex items-center gap-2 border-b border-border px-5 py-3">
          <DialogTitle asChild>
            <h1
              ref={focusOnMount}
              tabIndex={-1}
              className="min-w-0 flex-1 truncate text-base leading-6 font-semibold outline-none"
            >
              {title}
            </h1>
          </DialogTitle>
          {tabs && !panelOpen && (
            <Button variant="ghost" size="icon" aria-expanded={false} onClick={() => setPanelOpen(true)}>
              <PanelRightOpen aria-hidden />
              <span className="sr-only">Show panel</span>
            </Button>
          )}
          <DialogClose asChild>
            <Button variant="ghost" size="icon">
              <XIcon aria-hidden />
              <span className="sr-only">Close</span>
            </Button>
          </DialogClose>
        </header>
        <div className="px-7 pt-4 empty:hidden">{banner}</div>
        {children}
      </div>
      {tabs && panelOpen && (
        // Below the width of two columns the form keeps the screen; the panel is for wide screens, as Dust's.
        <Tabs
          defaultValue={openTab ?? tabs[0].label}
          className="hidden h-full min-h-0 min-w-0 gap-0 border-l border-border lg:flex"
        >
          <div className="flex items-center gap-2 border-b border-border px-3 py-2">
            <Button variant="ghost" size="icon" aria-expanded onClick={() => setPanelOpen(false)}>
              <PanelRightClose aria-hidden />
              <span className="sr-only">Hide panel</span>
            </Button>
            <TabsList variant="line">
              {tabs.map((tab) => (
                <TabsTrigger key={tab.label} value={tab.label}>
                  {tab.label}
                </TabsTrigger>
              ))}
            </TabsList>
          </div>
          {tabs.map((tab) => (
            <TabsContent key={tab.label} value={tab.label} className="min-h-0 flex-1 overflow-y-auto">
              {tab.content}
            </TabsContent>
          ))}
        </Tabs>
      )}
    </>
  );
}
