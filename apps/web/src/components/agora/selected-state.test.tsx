import { act, fireEvent, render, screen } from "@testing-library/react";
import { Mic } from "lucide-react";
import { expect, it } from "vitest";
import { Button } from "@/components/ui/button";
import { SidebarProvider } from "@/components/ui/sidebar";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { TooltipProvider } from "@/components/ui/tooltip";
import { applyAppStyles } from "@/testing/styles.ts";
import { AppSidebar } from "./app-sidebar.tsx";
import { ComposerAction } from "./composer-action.tsx";
import { LibraryFilters } from "./library-filters.tsx";

const noop = () => undefined;

// fails if: a selected destination uses the relative OKLCH that Chrome renders red, keeps a colored marker, or a
// selected filter, tab or composer action uses a different palette (including destructive red), or an inactive area
// gets the same font weight as the area open.
it("selected navigation, filters, tabs and actions use the neutral palette of their surface", () => {
  applyAppStyles();
  render(
    <>
      <SidebarProvider>
        <AppSidebar
          area="library"
          user={{ id: "user_01a149ef-6968-776e-8689-a7e5b4999c0d", name: "Ana Lima", email: "ana@acme.test" }}
          workspace={{
            id: "workspace_01a149ef-6984-7b5e-a3e4-118754189273",
            name: "Acme",
            slug: "acme",
            role: "owner",
          }}
          rooms={[]}
          roomsError={null}
          onRetryRooms={async () => undefined}
          selectedRoomId={null}
          onOpenRoom={noop}
          onNewRoom={noop}
          onOpenWork={noop}
          onOpenLibrary={noop}
          onOpenManage={noop}
          onSignOut={noop}
          signingOut={false}
          signOutError={null}
          library={{
            page: "skills",
            onOpenAgents: noop,
            onOpenConnections: noop,
            onOpenCollections: noop,
            onOpenTools: noop,
            onOpenSkills: noop,
            collections: [],
            collectionId: null,
            onOpenCollection: noop,
          }}
        />
      </SidebarProvider>
      <LibraryFilters
        values={["Workspace", "Archived"]}
        value="Workspace"
        onChange={noop}
        tabLabel="Skill catalogs"
        query=""
        onQuery={noop}
        placeholder="Search skills…"
        searchLabel="Search skills"
      />
      <div data-surface="floating">
        <Tabs defaultValue="summary">
          <TabsList>
            <TabsTrigger value="summary">Summary</TabsTrigger>
            <TabsTrigger value="history">History</TabsTrigger>
          </TabsList>
          <TabsContent value="summary">Skill summary</TabsContent>
          <TabsContent value="history">Skill history</TabsContent>
        </Tabs>
      </div>
      <TooltipProvider>
        <ComposerAction label="Dictate" aria-pressed>
          <Mic />
        </ComposerAction>
      </TooltipProvider>
      <Button variant="destructive">Remove skill</Button>
      <p role="alert" className="text-destructive">
        Could not save.
      </p>
    </>,
  );

  const selected = [
    [screen.getByRole("link", { name: "Skills" }), "var(--sidebar-accent)", "var(--sidebar-accent-foreground)"],
    [
      screen.getByRole("button", { name: "Workspace", pressed: true }),
      "var(--secondary)",
      "var(--secondary-foreground)",
    ],
    [screen.getByRole("tab", { name: "Summary", selected: true }), "var(--secondary)", "var(--secondary-foreground)"],
    [screen.getByRole("button", { name: "Dictate", pressed: true }), "var(--secondary)", "var(--secondary-foreground)"],
  ] as const;
  for (const [element, background, foreground] of selected) {
    const style = getComputedStyle(element);
    expect(style.backgroundColor, element.textContent).toBe(background);
    expect(style.color, element.textContent).toBe(foreground);
    expect(style.boxShadow, element.textContent).toBe("none");
    expect(style.fontWeight, element.textContent).toBe("500");
  }
  // #850: area context stays unfilled; only its current destination is a filled selection.
  const area = screen.getByRole("button", { name: "Library" });
  expect(getComputedStyle(area)).toMatchObject({
    backgroundColor: "rgba(0, 0, 0, 0)",
    color: "var(--sidebar-foreground)",
    fontWeight: "600",
  });
  for (const name of ["Work", "Manage"]) {
    const area = screen.getByRole("button", { name });
    expect(area).not.toHaveAttribute("aria-current");
    expect(getComputedStyle(area).fontWeight, name).toBe("var(--font-weight-normal)");
  }
  expect(getComputedStyle(screen.getByRole("group", { name: "Workspace areas" })).backgroundColor).toBe(
    "rgba(0, 0, 0, 0)",
  );
  const areaLabel = area.querySelector("span");
  if (!areaLabel) throw new Error("Missing area label");
  expect(getComputedStyle(areaLabel).textDecorationLine).toBe("underline");
  expect(getComputedStyle(screen.getByRole("button", { name: "Setup" })).color).toBe("var(--sidebar-foreground)");
  expect(getComputedStyle(screen.getByRole("button", { name: "Remove skill" })).color).toBe("var(--destructive)");
  expect(getComputedStyle(screen.getByRole("alert")).color).toBe("var(--destructive)");

  fireEvent.mouseDown(screen.getByRole("tab", { name: "History" }), { button: 0, ctrlKey: false });
  expect(screen.getByRole("tab", { name: "Summary" })).toHaveAttribute("aria-selected", "false");
  expect(getComputedStyle(screen.getByRole("tab", { name: "History", selected: true })).backgroundColor).toBe(
    "var(--secondary)",
  );
  const filter = screen.getByRole("button", { name: "Workspace" });
  fireEvent.keyDown(document, { key: "Tab" });
  act(() => filter.focus());
  expect(filter).toHaveFocus();
  expect(getComputedStyle(filter).outline).toBe("2px solid var(--ring)");
});
