import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { JoinWorkspace } from "./JoinWorkspace.tsx";

const acme = { workspaceId: "workspace_0193a2b4-0000-7000-8000-000000000001", workspaceName: "Acme" };
const globex = { workspaceId: "workspace_0193a2b4-0000-7000-8000-000000000002", workspaceName: "Globex" };

// fails if: a person invited to two workspaces cannot choose which to join, or is offered to create their own (#1413)
it("invited to two workspaces, offers to join each, and no form to create one", () => {
  render(<JoinWorkspace invitedTo={[acme, globex]} onJoin={async () => null} onSignOut={async () => null} />);

  expect(screen.getByText("Teammates invited you to these workspaces on Agora. Choose the one to join.")).toBeVisible();
  expect(screen.getByRole("button", { name: "Join Acme" })).toBeEnabled();
  expect(screen.getByRole("button", { name: "Join Globex" })).toBeEnabled();
  expect(screen.queryByRole("textbox", { name: "Workspace name" })).toBeNull();
});

// fails if: a refused join looks like it worked, or leaves the buttons disabled so the person cannot try again (#1413)
it("when joining is refused, shows why and lets the person try again", async () => {
  const asked: string[] = [];
  render(
    <JoinWorkspace
      invitedTo={[acme]}
      onJoin={async (workspaceId) => {
        asked.push(workspaceId);
        return "Confirm your email address";
      }}
      onSignOut={async () => null}
    />,
  );

  fireEvent.click(screen.getByRole("button", { name: "Join Acme" }));

  expect(await screen.findByRole("alert")).toHaveTextContent("Confirm your email address");
  expect(screen.getByRole("button", { name: "Join Acme" })).toBeEnabled();
  expect(asked).toEqual([acme.workspaceId]);
});
