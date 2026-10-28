import { render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { SidebarProvider } from "@/components/ui/sidebar";
import { RoomList } from "./room-list.tsx";

// fails if: a row draws more than its highest mark, drops working data, or hides its meaning from assistive technology.
it.each([
  ["suspended", 1, true, true, "No access"],
  ["member", 1, true, true, "Approval needed"],
  ["member", 1, false, true, "Approval needed"],
  ["member", 0, true, true, "Mentioned"],
  ["member", 0, false, true, "Agent working"],
  ["member", 0, false, false, null],
] as const)(
  "%s, approvals=%s, mentioned=%s, working=%s shows only %s",
  (access, pendingApprovals, mentioned, agentWorking, label) => {
    render(
      <SidebarProvider>
        <RoomList
          rooms={[
            {
              id: "room_01a149ef-6833-7b03-b68c-97fd680ae6d9",
              name: "General",
              access,
              pendingApprovals,
              mentioned,
              agentWorking,
            },
          ]}
          selectedRoomId={null}
          error={null}
          onRetry={vi.fn(async () => undefined)}
          onOpenRoom={vi.fn()}
          onNewRoom={vi.fn()}
        />
      </SidebarProvider>,
    );
    const link = screen.getByRole("link");
    if (label === null) {
      expect(within(link).queryAllByRole("img")).toHaveLength(0);
      expect(link).toHaveAccessibleName("General");
    } else {
      expect(within(link).getAllByRole("img")).toHaveLength(1);
      expect(within(link).getByRole("img", { name: label })).toBeVisible();
      expect(link).toHaveAccessibleName(`General ${label}`);
    }
  },
);
