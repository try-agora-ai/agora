import { screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { NO_ROOMS, renderApp, USER, WORKSPACE } from "@/testing/render-app.tsx";

// #998: the data deletion rule on People, with the support address from the web's configuration (SUPPORT_EMAIL).

const PATH = "/manage/people";
const me = (role: "owner" | "manager") => ({ status: 200, body: { user: USER, workspace: { ...WORKSPACE, role } } });
const PEOPLE = {
  status: 200,
  body: {
    members: [
      {
        userId: USER.id,
        name: USER.name,
        email: USER.email,
        role: "owner",
        canCreateAgents: true,
        allowedToCreateAgents: true,
      },
    ],
    invites: [],
  },
};

// fails if: an Owner or a Manager does not see the rule on People, or its link does not write to the configured address
it.each(["owner", "manager"] as const)(
  "a %s sees the data deletion rule and the support link on People",
  async (role) => {
    vi.stubEnv("VITE_SUPPORT_EMAIL", "privacy@agora.test");
    window.history.replaceState(null, "", PATH);
    renderApp({ "/api/me": me(role), "/api/rooms": NO_ROOMS, "/api/members": PEOPLE }, PATH);

    const rule = await screen.findByRole("region", { name: "Data deletion" });
    expect(rule).toHaveTextContent(
      "When an account is deleted, we erase its data within 30 days on request to privacy@agora.test. Messages already posted stay in the Room's history.",
    );
    expect(within(rule).getByRole("link", { name: "privacy@agora.test" })).toHaveAttribute(
      "href",
      "mailto:privacy@agora.test",
    );
  },
);
